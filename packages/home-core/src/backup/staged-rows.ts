/**
 * R5 and R6 of a restore (ADR-0012 §4, as amended by ADR-0014): migrates a restore's staged copy,
 * `restore-staging/home.db`, to the app's latest schema and checks its rows and file references
 * (#156, part 57-B of #57). Internal: the restore's sequence (#157) runs it after R4
 * (`checkStagedCopy`) passed on the same connection, and before R7.
 *
 * Every failure is a `BackupError`, mapped by the call that failed (ADR-0014 §1–§3):
 * - `SQLITE_FULL` anywhere, also classified by home-core as `storage-full`: `insufficient-storage`
 *   with the caller's `bytesNeeded` and `bytesAvailable` null;
 * - R5, the runner's `migration-failed`: `backup-migration-failed` (ADR-0012 R5, unchanged);
 * - R6, a check's finding or a result code off the list of ADR-0013 §3 while it ran:
 *   `backup-corrupted` with that check as reason;
 * - everything else, the reference schema's scratch database included: `restore-check-failed`
 *   with step `R5` or `R6`.
 *
 * None of these is a `DatabaseError`, so no failure of a staged copy can lead the app into safe
 * mode (ADR-0012 R5). The original error is the hidden `cause`; its `message` can hold text of the
 * file, so it never goes into error data, logs, the UI or support data (ADR-0012 §11). The live
 * database is never passed in and never touched.
 */
import { DatabaseError } from '../database/errors';
import type { SyncDatabase } from '../database/types';
import type { Result } from '../entities/validation';
import { APP_SCHEMA_VERSION } from '../migrations/bundle-version';
import { runMigrations, type MigrationRun } from '../migrations/runner';
import type { Clock } from '../sync';
import { checkFailure, type CheckFailure, type CheckRunner } from './checks/check-failure';
import {
  buildReferenceSchema,
  type OpenScratchDatabase,
  type ReferenceSchema,
} from './checks/reference-schema';
import { checkStoredValues } from './checks/stored-values';
import { BackupError } from './errors';
import { checkFileReferences, type ColumnFileReferences } from './file-references';
import { filePathColumnsIn, readReferencedFilePaths } from './file-paths';
import type { BackupManifest } from './manifest-types';
import {
  fileFailure,
  insufficientStorage,
  restoreCheckFailed,
  toolingFailure,
} from './restore-failure';
import { reportsStorageFull } from './snapshot-failure';
import { backupCorrupted } from './staged-copy';

/** What `migrateAndCheckStagedCopy` needs besides the staged copy. */
export interface MigrateStagedCopyOptions {
  /**
   * The checked manifest of the backup: its `schema_version` for `backup-migration-failed`, its
   * file entries and `missing_files` for the file references.
   */
  readonly manifest: Pick<BackupManifest, 'schemaVersion' | 'entries' | 'missingFiles'>;
  /** Opens the scratch database the reference schema at the latest version is built on. */
  readonly openScratchDatabase: OpenScratchDatabase;
  /** Stamps `applied_at` of the history rows R5 writes (ms UTC, ADR-0007). */
  readonly clock: Clock;
  /** The free storage the whole restore needs (R1's estimate), for `insufficient-storage`. */
  readonly bytesNeeded: number;
}

/** What R5 and R6 did to a staged copy that passed them. */
export interface MigratedStagedCopy {
  /** The versions R5 applied, in order; empty when the backup was at the latest schema. */
  readonly appliedVersions: readonly number[];
  /**
   * The staged stored paths (relative to `files/`) that no row references, sorted. The app deletes
   * them from `restore-staging/files/` (ADR-0012 R6).
   */
  readonly unreferencedPaths: readonly string[];
}

/** R5 takes no copy before migrating: the backup file is the copy (ADR-0012 R5). */
const NO_COPY = Object.freeze({ kind: 'none' } as const);

/**
 * Template Method: R5 and R6 on `db`, the staged copy's connection after R4 passed on it, in this
 * fixed order; the first failure ends it:
 * 1. R5: the runner migrates the copy to the latest bundled version, without a copy before it;
 * 2. the reference schema at the latest version (`APP_SCHEMA_VERSION`), built, read and its
 *    scratch database closed before the first check of R6;
 * 3. R6's row checks over every row, trashed ones included (`checkStoredValues`): storage types
 *    and ranges (booleans exactly 0 or 1), foreign keys, enum values, JSON columns, the path rule;
 * 4. the stored paths of every file path column of the reference, then the file reference rules
 *    against the manifest (`checkFileReferences`).
 *
 * It does not close the copy and deletes no file.
 *
 * @throws {BackupError} as the module comment says; nothing else.
 */
export function migrateAndCheckStagedCopy(
  db: SyncDatabase,
  options: MigrateStagedCopyOptions,
): MigratedStagedCopy {
  const run = migrateStagedCopy(db, options);
  const reference = buildLatestReference(options);
  const runCheck = mappedCheckRunner(options.bytesNeeded);
  const failure = checkStoredValues(db, reference, { runCheck });
  if (failure !== null) throw new BackupError(backupCorrupted(failure));
  const references = runCheck('path', () => readColumnReferences(db, reference));
  if (!references.ok) throw new BackupError(backupCorrupted(references.error));
  const verdict = checkFileReferences(references.value, options.manifest);
  if (!verdict.ok) throw new BackupError(verdict.error);
  return Object.freeze({
    appliedVersions: Object.freeze([...run.appliedVersions]),
    unreferencedPaths: verdict.value,
  });
}

/** Step 1, R5: `runMigrations` without a copy, its failures mapped. */
function migrateStagedCopy(db: SyncDatabase, options: MigrateStagedCopyOptions): MigrationRun {
  try {
    return runMigrations(db, { clock: options.clock, copyBeforeMigrating: NO_COPY });
  } catch (error) {
    if (reportsStorageFull(error)) throw insufficientStorage(error, options.bytesNeeded);
    if (error instanceof DatabaseError && error.detail.code === 'migration-failed') {
      throw new BackupError(
        {
          code: 'backup-migration-failed',
          schemaVersion: options.manifest.schemaVersion,
          failedVersion: error.detail.version,
        },
        { cause: error },
      );
    }
    throw restoreCheckFailed('R5', error);
  }
}

/** Step 2: the reference at the latest version, on a scratch database, never the file's. */
function buildLatestReference(options: MigrateStagedCopyOptions): ReferenceSchema {
  try {
    return buildReferenceSchema(options.openScratchDatabase, APP_SCHEMA_VERSION);
  } catch (error) {
    throw toolingFailure(error, { step: 'R6', bytesNeeded: options.bytesNeeded });
  }
}

/**
 * The `CheckRunner` of R6 on the staged copy: a throw of `check` is `insufficient-storage` for
 * `SQLITE_FULL`, `backup-corrupted` with `check` as reason for a result code off the list of
 * ADR-0013 §3, and `restore-check-failed` otherwise (a listed code, or no code: a `TypeError`, an
 * internal error class).
 */
function mappedCheckRunner(bytesNeeded: number): CheckRunner {
  return (check, run) => {
    try {
      return run();
    } catch (error) {
      throw fileFailure(error, { step: 'R6', bytesNeeded }, check);
    }
  };
}

/**
 * Step 4: the distinct valid stored paths of each file path column of the reference, by column;
 * or a `path` finding if a value breaks the path rule. R6's path check already passed, so that
 * finding only guards a change between the two reads.
 */
function readColumnReferences(
  db: SyncDatabase,
  reference: ReferenceSchema,
): Result<readonly ColumnFileReferences[], CheckFailure> {
  const references: ColumnFileReferences[] = [];
  for (const column of filePathColumnsIn(reference.tables)) {
    const { paths, invalid } = readReferencedFilePaths(db, [column]);
    if (invalid !== null) return { ok: false, error: checkFailure('path', invalid) };
    references.push({ ...column, paths });
  }
  return { ok: true, value: references };
}
