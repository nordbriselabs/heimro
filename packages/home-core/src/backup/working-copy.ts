/**
 * B2 and B4 of a backup snapshot (ADR-0012 §3), with the failure mapping of ADR-0013 §1–4: write
 * the working copy of the live database, then find which of the files the copy references are
 * present. B3, which opens and checks the copy in between, is `check-copy.ts`;
 * `createBackupSnapshot` (`snapshot.ts`) runs the three steps. Internal: only
 * `STORAGE_RESERVE_BYTES`, `BackupSnapshotFiles` and `BackupSnapshotFile` are exported from
 * `src/index.ts`.
 *
 * Every failure is a `DatabaseError`: `snapshot-failed` with its step, or in B2 `snapshot-damaged`.
 * Which one depends on the call that failed (ADR-0013 §2), each mapped at its own call site:
 * - Only a read or the copy of the live database speaks for the data, and only with
 *   `SQLITE_CORRUPT` or `SQLITE_NOTADB`: `snapshot-damaged` with check `snapshot`.
 * - A port (the file and storage ports, the clock) never does, whatever it throws, and neither does
 *   home-core's own check of what a port returned.
 * - `SQLITE_FULL` from any of them is `storage-full`; every other failure, with any other result
 *   code or none, is `error` with that code.
 *
 * Nothing here writes to the live database or opens a transaction on it, so its connection stays
 * usable after every failure, and a failure never causes safe mode.
 */
import { sql, type SQL } from 'drizzle-orm';
import {
  DatabaseError,
  type BackupSnapshotStep,
  type DatabaseErrorOptions,
} from '../database/errors';
import type { SyncDatabase } from '../database/types';
import { writeSnapshot, type SnapshotFiles } from '../migrations/snapshot';
import { TIMESTAMP_LIMIT } from '../schema/timestamp-columns';
import type { Clock } from '../sync';
import { findFilePathColumns, readReferencedFilePaths } from './file-paths';
import { isStoredFilePath } from './path-rule';
import {
  causeAndCleanupOf,
  LIVE_DATABASE_DAMAGE,
  snapshotFailed,
  mapSnapshotFailure,
} from './snapshot-failure';

/**
 * The free storage a backup leaves at least (ADR-0012 §7; spec, "Device storage almost full
 * (< 200 MB)"): 200 MB in decimal units, as the storage settings of iOS and Android count them.
 * Not a value of the backup format.
 */
export const STORAGE_RESERVE_BYTES = 200_000_000;

/**
 * Adapter: the file ports of a backup snapshot, implemented by the app over expo-file-system and
 * over `node:fs` in tests. The `SnapshotFiles` of the copy (exists, rename, remove), plus the
 * storage the snapshot needs. Each call throws if it fails.
 */
export interface BackupSnapshotFiles extends SnapshotFiles {
  /**
   * Free bytes on the volume of the app's document directory (`Paths.availableDiskSpace`), a safe
   * integer ≥ 0.
   */
  availableBytes(): number;
  /**
   * The size in bytes of the regular file at `data/files/<storedPath>`, a safe integer ≥ 0; null if
   * there is none: nothing there, or not a regular file (a directory, a symbolic link). Throws on
   * any other I/O error.
   *
   * home-core passes only paths that pass `isStoredFilePath`. The app still keeps each inside
   * `data/files/`: no folder on the way below `data/files/` is a symbolic link (or its canonical
   * real path stays inside the canonical real path of `data/files/`; on iOS, `/var` is
   * `/private/var`). The last component is never followed: a link there gives null.
   */
  storedFileSize(storedPath: string): number | null;
}

/** What `writeWorkingCopy` needs. */
export interface WorkingCopyOptions {
  /**
   * The working copy's plain absolute path (`<document>/backup-work/database.sqlite`), not a
   * `file://` URI, in a folder that exists. Never inside `data/`: the app's adapter scopes `rename`
   * and `remove` to `backup-work/`.
   */
  readonly path: string;
  /** Read once, right before `VACUUM INTO`, for the manifest's `created_at`. */
  readonly clock: Clock;
  readonly files: BackupSnapshotFiles;
}

/** The working copy B2 wrote. */
export interface WorkingCopy {
  /** The copy's path, as given. */
  readonly path: string;
  /** ms UTC, read right before `VACUUM INTO`: the manifest's `created_at`. */
  readonly createdAt: number;
  /**
   * B2's storage estimate, which a later step reports with its own `storage-full` (ADR-0013 §1).
   */
  readonly bytesNeeded: number;
}

/** A referenced stored file that is present, with its size. */
export interface BackupSnapshotFile {
  readonly storedPath: string;
  readonly size: number;
}

/** What `collectSnapshotFiles` found. */
export interface CollectedSnapshotFiles {
  /** The referenced files that are present, sorted by path. */
  readonly files: readonly BackupSnapshotFile[];
  /** The referenced stored paths without a file (the manifest's `missing_files`), sorted. */
  readonly missingFiles: readonly string[];
}

/**
 * A port whose result home-core checks before it uses it: those of `BackupSnapshotFiles`, the
 * clock, the result of `OpenCheckCopy` (B3 and a restore's R4) and of `ReadStagedHeader` (a
 * restore's R4).
 */
export type CheckedPort =
  'exists' | 'availableBytes' | 'storedFileSize' | 'clock' | 'openCheckCopy' | 'readStagedHeader';

/**
 * A port of the backup snapshot returned a value outside its contract: an answer of `exists` that
 * is no boolean, a size or free storage that is no safe integer ≥ 0, or a time that is no safe
 * integer within ±`TIMESTAMP_LIMIT`. A wiring error of the app's adapter, never the data's: mapped
 * to `snapshot-failed` with `error` (ADR-0013 §2), in a restore to `restore-check-failed`
 * (ADR-0014 §2). Kept out of the public API; it names the port, never the value.
 */
export class InvalidPortResultError extends Error {
  override readonly name = 'InvalidPortResultError';
  readonly code = 'invalidPortResult';
  readonly port: CheckedPort;

  constructor(port: CheckedPort) {
    super(`the port ${port} returned a value outside its contract`);
    this.port = port;
  }
}

/**
 * The files SQLite keeps beside a database while a connection to it is open or a write is
 * unfinished. A stale one beside a new copy would be replayed into it.
 */
const SIDECAR_SUFFIXES = ['-wal', '-shm', '-journal'] as const;

/**
 * B2: writes the working copy of `live` to `options.path`, after checking that the storage it
 * needs is free. Only reads `live`, outside a transaction, so its file stays byte for byte as it
 * was, and its WAL too.
 *
 * 1. A `-wal`, `-shm` or `-journal` file beside `path` is refused (`target-exists`).
 * 2. The estimate (ADR-0012 §7): `page_count × page_size` of `live`, plus the size of every stored
 *    file `live` references (`findFilePathColumns`, `readReferencedFilePaths`), plus
 *    `STORAGE_RESERVE_BYTES`. A missing file counts 0; a value that breaks the path rule is skipped
 *    and never reaches the port (B3 reports it). A total that is no safe integer is `storage-full`
 *    with `Number.MAX_SAFE_INTEGER`.
 * 3. Less free storage than the estimate: `storage-full`. Nothing has been written.
 * 4. `createdAt` from the clock: a safe integer within ±`TIMESTAMP_LIMIT`.
 * 5. `writeSnapshot`: `VACUUM INTO path.partial`, then the rename to `path`. It never overwrites a
 *    file at `path` (`target-exists`) and removes its partial file on failure.
 *
 * @throws {DatabaseError} `snapshot-failed` with step `B2`, or `snapshot-damaged` with check
 *   `snapshot` (see the module comment). The error a call threw is the hidden `cause`.
 */
export function writeWorkingCopy(live: SyncDatabase, options: WorkingCopyOptions): WorkingCopy {
  const { path, clock, files } = options;
  refuseStaleSidecars(path, files);
  const bytesNeeded = estimateBytesNeeded(live, files);
  requireFreeStorage(files, bytesNeeded);
  const createdAt = runOutsideTheData('B2', bytesNeeded, () => readCreatedAt(clock));
  copyLiveDatabase(live, { path, files, bytesNeeded });
  return Object.freeze({ path, createdAt, bytesNeeded });
}

/**
 * B4: which of `storedPaths` are present, with their size, and which are missing. A missing file
 * goes to `missingFiles`, so one lost photo does not block the backup (ADR-0012 B4). The caller
 * passes the paths the working copy references, read from the copy in B3, never from the live
 * database, so the file list always matches the database in the backup.
 *
 * First checks that no `-wal`, `-shm` or `-journal` file sits beside `copy.path`. That shows the
 * connection to the copy closed, so the copy is complete on its own before it is hashed. It shows
 * that only for a connection in WAL mode, which keeps its `-wal` file until it closes: the caller
 * (`createBackupSnapshot`) opens the copy through `setUpConnection`, which switches it to WAL, and awaits its
 * `close()` before B4. A path that breaks the path rule never reaches the port. B4 only reads, but
 * a port's `SQLITE_FULL` still reports B2's estimate (ADR-0013 §1, §2).
 *
 * @throws {DatabaseError} `snapshot-failed` with step `B4`: `not-closed`; `storage-full` with
 *   `copy.bytesNeeded`; or `error` when a port throws, returns a size that is no safe integer ≥ 0,
 *   or a path breaks the path rule.
 */
export function collectSnapshotFiles(
  copy: Pick<WorkingCopy, 'path' | 'bytesNeeded'>,
  storedPaths: readonly string[],
  files: BackupSnapshotFiles,
): CollectedSnapshotFiles {
  const { path, bytesNeeded } = copy;
  if (runOutsideTheData('B4', bytesNeeded, () => hasSidecar(files, path))) {
    throw snapshotFailed('B4', { reason: 'not-closed' });
  }
  const present: BackupSnapshotFile[] = [];
  const missingFiles: string[] = [];
  for (const storedPath of [...new Set(storedPaths)].sort()) {
    const size = runOutsideTheData('B4', bytesNeeded, () => storedFileSizeOf(files, storedPath));
    if (size === null) missingFiles.push(storedPath);
    else present.push(Object.freeze({ storedPath, size }));
  }
  return Object.freeze({
    files: Object.freeze(present),
    missingFiles: Object.freeze(missingFiles),
  });
}

/** B2, step 1: a stale `-wal`, `-shm` or `-journal` file beside `path` is `target-exists`. */
function refuseStaleSidecars(path: string, files: BackupSnapshotFiles): void {
  if (runOutsideTheData('B2', STORAGE_RESERVE_BYTES, () => hasSidecar(files, path))) {
    throw snapshotFailed('B2', { reason: 'target-exists' });
  }
}

const hasSidecar = (files: SnapshotFiles, path: string): boolean =>
  SIDECAR_SUFFIXES.some((suffix) => checkedExists(files, `${path}${suffix}`));

/**
 * `files.exists(path)`, checked: an answer that is no boolean (`undefined`, `0`, `'false'`, a
 * promise) would read as "nothing there" or "something there", and so pass or trip the sidecar and
 * target checks by accident.
 *
 * @throws {InvalidPortResultError} if the answer is no boolean.
 */
function checkedExists(files: SnapshotFiles, path: string): boolean {
  const exists: unknown = files.exists(path);
  if (typeof exists !== 'boolean') throw new InvalidPortResultError('exists');
  return exists;
}

/**
 * B2, step 2: `bytesNeeded`. A `storage-full` before the estimate is complete reports the part
 * known by then: the reserve, plus the database size once it was read.
 */
function estimateBytesNeeded(live: SyncDatabase, files: BackupSnapshotFiles): number {
  const databaseBytes = runOnTheLiveDatabase(STORAGE_RESERVE_BYTES, () => readDatabaseBytes(live));
  const knownBytes = Math.min(databaseBytes + STORAGE_RESERVE_BYTES, Number.MAX_SAFE_INTEGER);
  const { paths } = runOnTheLiveDatabase(knownBytes, () =>
    readReferencedFilePaths(live, findFilePathColumns(live)),
  );
  const fileBytes = runOutsideTheData('B2', knownBytes, () => sumOfFileSizes(files, paths));
  // Every part is ≥ 0, so a sum past the safe range ends past it, however it was rounded.
  const bytesNeeded = databaseBytes + fileBytes + STORAGE_RESERVE_BYTES;
  if (!Number.isSafeInteger(bytesNeeded)) throw storageFull(Number.MAX_SAFE_INTEGER);
  return bytesNeeded;
}

/** B2, step 3: less free storage than `bytesNeeded` is `storage-full`. */
function requireFreeStorage(files: BackupSnapshotFiles, bytesNeeded: number): void {
  const availableBytes = runOutsideTheData('B2', bytesNeeded, () => readAvailableBytes(files));
  if (availableBytes < bytesNeeded) throw storageFull(bytesNeeded);
}

/**
 * B2, step 5. `writeSnapshot` reports a port's error and one of `VACUUM INTO` alike, as
 * `snapshot-failed` with `error`. So the ports it gets remember what they threw, and the error is
 * told apart by identity. After a port's `DatabaseError`, which `writeSnapshot` passes on without
 * cleaning up, `path.partial` can stay behind; the app's B9 deletes `backup-work/` with it.
 */
function copyLiveDatabase(
  live: SyncDatabase,
  target: { readonly path: string; readonly files: SnapshotFiles; readonly bytesNeeded: number },
): void {
  const ports = rememberingThrows(target.files);
  try {
    writeSnapshot(live, { ...target, files: ports.files });
  } catch (error) {
    throw copyFailure(error, ports.threw, target.bytesNeeded);
  }
}

/**
 * Maps what `writeSnapshot` threw. Its `storage-full` stands (ADR-0013 §4); its `error` is a
 * port's, or else the copy's.
 */
function copyFailure(
  error: unknown,
  threwByPort: (thrown: unknown) => boolean,
  bytesNeeded: number,
): DatabaseError {
  if (threwByPort(error)) return outsideTheData('B2', error, bytesNeeded);
  // `writeSnapshot` wraps every error in a `snapshot-failed` of its own, except a `DatabaseError`,
  // which it passes on as it is: a port's (above), or one the driver call of `VACUUM INTO` threw.
  if (
    !(error instanceof DatabaseError) ||
    error.detail.code !== 'snapshot-failed' ||
    error.detail.step !== undefined
  ) {
    return liveDatabaseFailure(error, bytesNeeded);
  }
  switch (error.detail.reason) {
    case 'target-exists':
      return snapshotFailed('B2', { reason: 'target-exists' });
    case 'storage-full':
      return snapshotFailed(
        'B2',
        { reason: 'storage-full', bytesNeeded },
        causeAndCleanupOf(error),
      );
    case 'error':
      return wrappedFailure(error, threwByPort, bytesNeeded);
    default:
      error.detail satisfies never;
      // A reason a later `writeSnapshot` may add: mapped like `error`, by what it wraps.
      return wrappedFailure(error, threwByPort, bytesNeeded);
  }
}

/**
 * The failure a `snapshot-failed` of `writeSnapshot` wraps as its `cause`: a port's, never the
 * data's, or else the copy's (ADR-0013 §2). Keeps the wrapper's cause and cleanup error.
 */
function wrappedFailure(
  wrapper: DatabaseError,
  threwByPort: (thrown: unknown) => boolean,
  bytesNeeded: number,
): DatabaseError {
  const options = causeAndCleanupOf(wrapper);
  return threwByPort(wrapper.cause)
    ? outsideTheData('B2', wrapper.cause, bytesNeeded, options)
    : liveDatabaseFailure(wrapper.cause, bytesNeeded, options);
}

/**
 * Decorator: the copy ports of `files`, each remembering every value it threw, so the caller can
 * tell a port's error from SQLite's by identity. Rethrows each unchanged.
 */
function rememberingThrows(files: SnapshotFiles): {
  readonly files: SnapshotFiles;
  threw(value: unknown): boolean;
} {
  const thrown = new Set<unknown>();
  const remembering =
    <A extends unknown[], R>(call: (...args: A) => R) =>
    (...args: A): R => {
      try {
        return call(...args);
      } catch (error) {
        thrown.add(error);
        throw error;
      }
    };
  return {
    files: {
      exists: remembering((path: string) => checkedExists(files, path)),
      rename: remembering((from: string, to: string) => files.rename(from, to)),
      remove: remembering((path: string) => files.remove(path)),
    },
    threw: (value) => thrown.has(value),
  };
}

/** `page_count × page_size` of `db`: the most `VACUUM INTO` writes. */
function readDatabaseBytes(db: SyncDatabase): number {
  return (
    readPragmaCount(db, sql`PRAGMA page_count`, 'page_count') *
    readPragmaCount(db, sql`PRAGMA page_size`, 'page_size')
  );
}

/**
 * The value `pragma` returns in `column`, a safe integer ≥ 0. Read with `all`, which leaves no
 * statement active on expo-sqlite (#127), so `VACUUM INTO` runs after it.
 *
 * @throws {TypeError} if there is no row or the value is no such integer.
 */
function readPragmaCount(db: SyncDatabase, pragma: SQL, column: string): number {
  const [row] = db.all<Readonly<Record<string, unknown>>>(pragma);
  const value = row?.[column];
  if (!isCount(value)) throw new TypeError(`PRAGMA ${column} returned no count`);
  return value;
}

/** The size of every present file of `paths`; a missing one counts 0. */
function sumOfFileSizes(files: BackupSnapshotFiles, paths: readonly string[]): number {
  return paths.reduce((sum, storedPath) => sum + (storedFileSizeOf(files, storedPath) ?? 0), 0);
}

/**
 * `files.storedFileSize(storedPath)`, checked on both sides of the port.
 *
 * @throws {RangeError} before the port is called, if `storedPath` breaks the path rule.
 * @throws {InvalidPortResultError} if the size is neither null nor a safe integer ≥ 0.
 */
function storedFileSizeOf(files: BackupSnapshotFiles, storedPath: string): number | null {
  if (!isStoredFilePath(storedPath)) {
    throw new RangeError('a stored path breaks the path rule of ADR-0012 §1');
  }
  const size = files.storedFileSize(storedPath);
  if (size !== null && !isCount(size)) throw new InvalidPortResultError('storedFileSize');
  return size;
}

/** @throws {InvalidPortResultError} if the free storage is no safe integer ≥ 0. */
function readAvailableBytes(files: BackupSnapshotFiles): number {
  const availableBytes = files.availableBytes();
  if (!isCount(availableBytes)) throw new InvalidPortResultError('availableBytes');
  return availableBytes;
}

/**
 * The clock's time, as the manifest's `created_at` takes it.
 *
 * @throws {InvalidPortResultError} if it is no safe integer within ±`TIMESTAMP_LIMIT`.
 */
function readCreatedAt(clock: Clock): number {
  const createdAt = clock.now().getTime();
  if (!Number.isSafeInteger(createdAt) || Math.abs(createdAt) > TIMESTAMP_LIMIT) {
    throw new InvalidPortResultError('clock');
  }
  return createdAt;
}

const isCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

/**
 * `run()`, a call that is not on the data: a port, or home-core's check of what one returned
 * (ADR-0013 §2). Whatever it throws becomes `storage-full` or `error`, never damage.
 */
function runOutsideTheData<T>(step: BackupSnapshotStep, bytesNeeded: number, run: () => T): T {
  try {
    return run();
  } catch (error) {
    throw outsideTheData(step, error, bytesNeeded);
  }
}

/** `run()`, a read of the live database in B2: `SQLITE_CORRUPT` or `SQLITE_NOTADB` is damage. */
function runOnTheLiveDatabase<T>(bytesNeeded: number, run: () => T): T {
  try {
    return run();
  } catch (error) {
    throw liveDatabaseFailure(error, bytesNeeded);
  }
}

/**
 * A failure that is not the data's (ADR-0013 §2): `SQLITE_FULL` is `storage-full`, anything else
 * `error` with its primary result code, or null.
 */
const outsideTheData = (
  step: BackupSnapshotStep,
  error: unknown,
  bytesNeeded: number,
  options?: DatabaseErrorOptions,
): DatabaseError => mapSnapshotFailure(error, { step, bytesNeeded }, options);

/**
 * A failure while B2 read or copied the live database: damage for `SQLITE_CORRUPT` and
 * `SQLITE_NOTADB` only, every other one as `outsideTheData` (ADR-0013 §1).
 */
const liveDatabaseFailure = (
  error: unknown,
  bytesNeeded: number,
  options?: DatabaseErrorOptions,
): DatabaseError =>
  mapSnapshotFailure(error, { step: 'B2', bytesNeeded, damage: LIVE_DATABASE_DAMAGE }, options);

const storageFull = (bytesNeeded: number): DatabaseError =>
  snapshotFailed('B2', { reason: 'storage-full', bytesNeeded });
