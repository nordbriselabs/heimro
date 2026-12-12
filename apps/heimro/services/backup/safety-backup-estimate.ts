/**
 * The R8 part of a restore's space check (ADR-0012 §7): the "safety backup estimate" that
 * `restoreBytesNeeded` (`restore-staging.ts`) takes as `safetyBackupBytes` at R1.
 *
 * The safety backup writes the working copy into `backup-work/` (B2) and then an archive holding
 * that copy once more plus every referenced stored file (B7). So the estimate is the database
 * twice plus the stored files, without `STORAGE_RESERVE_BYTES`, which `restoreBytesNeeded` adds
 * exactly once.
 *
 * It is taken from the `lstat` sizes of `data/` alone, with or without a live handle, and never
 * opens `data/home.db` (the comment on `StageBackupOptions.safetyBackupBytes`). Each part is an
 * upper bound of B2's own estimate:
 * - the database is `home.db` plus `home.db-wal`: pages not yet checkpointed sit in the WAL, so
 *   `page_count × page_size`, which bounds what `VACUUM INTO` writes, is never larger than both
 *   files together;
 * - the stored files are every regular file below `data/files/` whose path passes the path rule,
 *   which includes every referenced file that is present (and any orphan, which only adds).
 *
 * It is an estimate, not a promise: the ZIP's headers and manifest are not counted, and the data
 * can change until R8. R8 checks the space again, exactly, in B2 and B5 (ADR-0012 §7).
 */
import { DATA_FOLDER, DATABASE_FILE, joinPath } from '../database/paths';
import {
  findDataFolderSources,
  type SupportDataSource,
  type SupportDataSourceFiles,
  WAL_FILE,
} from './support-data-sources';

/** The source names of the database files in `data/`. */
const DATABASE_SOURCE_NAMES: ReadonlySet<string> = new Set([
  `${DATA_FOLDER}/${DATABASE_FILE}`,
  `${DATA_FOLDER}/${WAL_FILE}`,
]);

/** How often the archive and the working copy hold the database: once each. */
const DATABASE_COPIES = 2;

/**
 * The bytes the safety backup of `data/` is expected to take, for `restoreBytesNeeded`: the
 * database files twice plus the stored files (see the module comment). Capped at
 * `Number.MAX_SAFE_INTEGER`, so it is always a safe integer ≥ 0. A `data/` that is no folder
 * gives 0: R8 then fails or falls back on its own, and nothing here can tell more.
 *
 * Only reads: `lstat`, `realpath` and listing folders, never following a link.
 *
 * @param documentDirectory the app's document directory, a plain absolute path.
 * @throws whatever `findDataFolderSources` throws (an unreadable entry, a file outside `data/`):
 *   the caller cannot check the space then and does not start R2.
 */
export function estimateSafetyBackupBytes(
  documentDirectory: string,
  files: SupportDataSourceFiles,
): number {
  const sources = findDataFolderSources(
    joinPath(documentDirectory, DATA_FOLDER),
    DATA_FOLDER,
    files,
  );
  const databaseBytes = sumOfSizes(sources.filter(isDatabaseFile));
  const storedFileBytes = sumOfSizes(sources.filter((source) => !isDatabaseFile(source)));
  return Math.min(DATABASE_COPIES * databaseBytes + storedFileBytes, Number.MAX_SAFE_INTEGER);
}

function isDatabaseFile(source: SupportDataSource): boolean {
  return DATABASE_SOURCE_NAMES.has(source.name);
}

function sumOfSizes(sources: readonly SupportDataSource[]): number {
  return sources.reduce((total, source) => total + source.size, 0);
}
