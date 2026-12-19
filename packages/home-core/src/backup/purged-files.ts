/**
 * The purge's file step, its decision part (ADR-0026 §4, with D1 of §5): which of a purge's
 * candidate paths may be deleted from `files/`. The one place that applies D1's conditions, so the
 * app's file service only deletes what this returns and never rebuilds the rules (#184).
 *
 * Runs on the live database after the purge's last `COMMIT`, still under the data lock, in normal
 * mode only; the caller ensures both, as for the purge itself (`src/store/trash-purge.ts`). It
 * only reads the live database: no write, no transaction. The reference schema is built on a
 * scratch database the app opens through `OpenScratchDatabase`, never on the live one.
 *
 * The result carries paths only in `deletable`, which the file service needs; a held condition is
 * a code and a count, never a path, a table or an ID, so it can go into logs and support data.
 */
import type { SyncDatabase } from '../database/types';
import { bundledMigrations } from '../migrations/bundle.generated';
import { readSchemaVersion } from './check-copy';
import { buildReferenceSchema, type OpenScratchDatabase } from './checks/reference-schema';
import { checkSchemaObjects } from './checks/structure';
import {
  filePathColumnsIn,
  findFilePathColumns,
  readReferencedFilePaths,
  type FilePathColumn,
} from './file-paths';
import { asciiLowerCase, isStoredFilePath } from './path-rule';

/**
 * Which condition of D1 holds, so no candidate is deleted:
 * - `schema-check-failed`: the live database's `sqlite_schema` differs from the reference schema at
 *   its version (`checkSchemaObjects`), or its version is unreadable or not one this app bundles;
 * - `column-missing`: a file path column of that reference schema is not among the columns found
 *   in the live database;
 * - `invalid-path`: a stored value of a file path column breaks the path rule (`invalid` of
 *   `readReferencedFilePaths`), so it may still name a candidate's file.
 */
export type PurgedFilesHold = 'schema-check-failed' | 'column-missing' | 'invalid-path';

/** What `selectPurgedFilesToDelete` decided. Frozen. */
export interface PurgedFilesSelection {
  /**
   * The candidates the file service may delete, each once, sorted by UTF-16 code unit (byte order,
   * since valid paths are ASCII). Empty while `heldBy` is not null. Never logged.
   */
  readonly deletable: readonly string[];
  /** How many distinct candidates stay on the device: shared, breaking the path rule, or held. */
  readonly kept: number;
  /** The D1 condition that kept every candidate, or null if none holds. */
  readonly heldBy: PurgedFilesHold | null;
}

/** What `selectPurgedFilesToDelete` needs besides the database and the candidates. */
export interface SelectPurgedFilesOptions {
  /** Opens the scratch database for the reference schema (the app's adapter, as for B3). */
  readonly openScratchDatabase: OpenScratchDatabase;
}

/**
 * Which of `candidates` – the `filePaths` of a `TrashPurgeResult` or `TrashGroupPurgeResult` – the
 * file service may delete. A path p is deletable only if every condition holds:
 *
 * 1. the live database's version is a bundled one, and every file path column of the reference
 *    schema at that version is among the columns `findFilePathColumns` finds in it (table and
 *    column compared with `asciiLowerCase`);
 * 2. `checkSchemaObjects` passes on it against that reference;
 * 3. `invalid` of `readReferencedFilePaths`, read once over the found columns, is null;
 * 4. p passes `isStoredFilePath`;
 * 5. p is exactly not in `paths` – no case folding, no normalisation – so a path any row still
 *    names, active or trashed, stays (a shared file).
 *
 * If 1–3 fail, nothing is deletable, and `heldBy` names the first that failed in this order. The
 * column check runs before the schema check so that a missing column is reported as such; the
 * paths are read only once both have passed.
 *
 * Every database step reads to its end, so no statement stays active on expo-sqlite (#127).
 *
 * @throws whatever the driver throws while reading the live database, as it is, and whatever
 *   `buildReferenceSchema` throws (the scratch database, `NotAScratchDatabaseError`). The caller
 *   then deletes no file: a throw is never a permission.
 * @throws {UnresolvedTableNameError} (internal) from `findFilePathColumns`, only after a write
 *   through `writable_schema`.
 */
export function selectPurgedFilesToDelete(
  db: SyncDatabase,
  candidates: readonly string[],
  options: SelectPurgedFilesOptions,
): PurgedFilesSelection {
  const distinct = [...new Set(candidates)].sort();
  const hold = (heldBy: PurgedFilesHold): PurgedFilesSelection =>
    selection([], distinct.length, heldBy);

  const version = readSchemaVersion(db);
  if (version === null || !bundledMigrations.some((migration) => migration.version === version)) {
    return hold('schema-check-failed');
  }
  const reference = buildReferenceSchema(options.openScratchDatabase, version);
  const found = findFilePathColumns(db);
  if (missingReferenceColumns(found, filePathColumnsIn(reference.tables)) > 0) {
    return hold('column-missing');
  }
  if (checkSchemaObjects(db, reference) !== null) return hold('schema-check-failed');

  const { paths, invalid } = readReferencedFilePaths(db, found);
  if (invalid !== null) return hold('invalid-path');

  const referenced = new Set(paths);
  const deletable = distinct.filter((path) => isStoredFilePath(path) && !referenced.has(path));
  return selection(deletable, distinct.length - deletable.length, null);
}

/**
 * How many of `reference`'s file path columns are not among `found`, table and column names
 * compared as SQLite compares them (`asciiLowerCase`).
 */
export function missingReferenceColumns(
  found: readonly FilePathColumn[],
  reference: readonly FilePathColumn[],
): number {
  const key = ({ table, column }: FilePathColumn): string =>
    JSON.stringify([asciiLowerCase(table), asciiLowerCase(column)]);
  const foundKeys = new Set(found.map(key));
  return reference.filter((column) => !foundKeys.has(key(column))).length;
}

function selection(
  deletable: readonly string[],
  kept: number,
  heldBy: PurgedFilesHold | null,
): PurgedFilesSelection {
  return Object.freeze({ deletable: Object.freeze([...deletable]), kept, heldBy });
}
