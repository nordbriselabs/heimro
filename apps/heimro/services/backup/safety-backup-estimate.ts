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
 * opens `data/home.db` (the comment on `StageBackupOptions.safetyBackupBytes`). If everything in
 * `data/` can be measured, each part is an upper bound of B2's own estimate:
 * - the database is `home.db` plus `home.db-wal`: pages not yet checkpointed sit in the WAL, so
 *   `page_count × page_size`, which bounds what `VACUUM INTO` writes, is never larger than both
 *   files together;
 * - the stored files are every regular file below `data/files/` whose path passes the path rule,
 *   which includes every referenced file that is present (and any orphan, which only adds).
 *
 * **A lower bound (ADR-0030, addendum of #383).** One unreadable entry must not stop a restore,
 * which may be the way out of just that. So an entry whose facts or list cannot be read, that leads
 * outside `data/`, or whose size is no safe integer ≥ 0 counts 0, and the walk goes on. Only `data/`
 * itself must be missing or a folder at its own path.
 *
 * It is an estimate, not a promise: the ZIP's headers and manifest are not counted, and the data
 * can change until R8. R8 checks the space again, exactly, in B2 and B5 (ADR-0012 §7).
 */
import { DATA_FOLDER, DATABASE_FILE, joinPath } from '../database/paths';
import { EntryMissingError, EntryTypeRefusedError } from './entry-errors';
import { confirmNamedEntry, namedRealPath } from './named-entry';
import {
  CountedGaps,
  isIncomplete,
  type GapKind,
  type GapTolerantFiles,
} from './support-data-gaps';
import {
  findSourcesIn,
  WAL_FILE,
  type DataFolder,
  type SupportDataSource,
} from './support-data-sources';

/** What `estimateSafetyBackup` found. */
export interface SafetyBackupEstimate {
  /** The bytes for `restoreBytesNeeded`, always a safe integer ≥ 0. */
  readonly bytes: number;
  /** Whether something in `data/` was left out, so the safety backup may need more than `bytes`. */
  readonly isLowerBound: boolean;
}

/** The source names of the database files in `data/`. */
const DATABASE_SOURCE_NAMES: ReadonlySet<string> = new Set([
  `${DATA_FOLDER}/${DATABASE_FILE}`,
  `${DATA_FOLDER}/${WAL_FILE}`,
]);

/** How often the archive and the working copy hold the database: once each. */
const DATABASE_COPIES = 2;

/** Counts every gap and always goes on: the estimate opens no file, so none can leak in. */
class LowerBoundGaps extends CountedGaps {
  override leadsOutside(kind: GapKind): void {
    this.leftOut(kind);
  }
}

/**
 * The bytes the safety backup of `data/` is expected to take, for `restoreBytesNeeded`: the
 * database files twice plus the stored files (see the module comment). Capped at
 * `Number.MAX_SAFE_INTEGER`. A missing `data/` gives 0.
 *
 * Only reads: `lstat`, `realpath` and listing folders, never following a link.
 *
 * @param documentDirectory the app's document directory, a plain absolute path.
 * @throws {EntryTypeRefusedError} if `data/` is a link, a file or another entry.
 * @throws {PathRedirectedError} if `data/` does not lead where it names.
 * @throws whatever `FileStat` throws for `data/` itself.
 */
export function estimateSafetyBackup(
  documentDirectory: string,
  files: GapTolerantFiles,
): SafetyBackupEstimate {
  const folder = confirmedDataFolder(documentDirectory, files);
  if (folder === null) return { bytes: 0, isLowerBound: false };
  const gaps = new LowerBoundGaps(files);
  const sources = findSourcesIn(folder, files, gaps);
  const databaseBytes = sumOfSizes(sources.filter(isDatabaseFile));
  const storedFileBytes = sumOfSizes(sources.filter((source) => !isDatabaseFile(source)));
  return {
    bytes: Math.min(DATABASE_COPIES * databaseBytes + storedFileBytes, Number.MAX_SAFE_INTEGER),
    isLowerBound: isIncomplete(gaps.read()),
  };
}

/** `data/`, confirmed as a folder at its own path; null if it is missing. Throws otherwise. */
function confirmedDataFolder(
  documentDirectory: string,
  { fileStat }: GapTolerantFiles,
): DataFolder | null {
  const check = { fileStat, documentDirectory, path: joinPath(documentDirectory, DATA_FOLDER) };
  try {
    if (confirmNamedEntry(check).type !== 'directory') throw new EntryTypeRefusedError();
  } catch (error) {
    if (error instanceof EntryMissingError) return null;
    throw error;
  }
  return { name: DATA_FOLDER, path: check.path, canonicalPath: namedRealPath(check) };
}

function isDatabaseFile(source: SupportDataSource): boolean {
  return DATABASE_SOURCE_NAMES.has(source.name);
}

function sumOfSizes(sources: readonly SupportDataSource[]): number {
  return sources.reduce((total, source) => total + source.size, 0);
}
