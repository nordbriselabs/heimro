/**
 * B5–B7 of a backup (ADR-0012 §3), from a checked snapshot of `createBackupSnapshot`:
 *
 * - **B5** the caps of format v1 and the exact space check, before anything is hashed or written;
 * - **B6** the hash pass: size, SHA-256 and CRC-32 of the working copy and of every present file,
 *   each size compared with the one B4 found (ADR-0015 §3 as amended by ADR-0017);
 * - **B7** `<name>.zip.partial`: the manifest bytes as the first entry, then `database.sqlite`,
 *   then `files/<storedPath>` in the order of `snapshot.files`, each read again and its size and
 *   CRC-32 checked against B6. That catches a file that changed in between, except for a CRC-32
 *   collision; B8's SHA-256 read-back of the partial file closes that gap, so only both together
 *   keep a changed file out of a backup under a stale digest.
 *
 * Template Method: `writeBackupArchive` runs the steps in this fixed order. The caller holds the
 * data lock (B1); B8 reads the partial file back (`readBackBackupArchive` in
 * `backup-read-back.ts`) and renames it; B9 deletes `backup-work/` and, after any failure, the
 * partial file. Nothing here writes outside the partial file, and the data folder is only read.
 *
 * Every failure other than the space check and the caps is `archive-failed` with its step and
 * reason (ADR-0017, for B8 ADR-0020), the app's own code: home-core's `snapshot-failed` stays the
 * code of B2–B4.
 */
import {
  crc32,
  encodeBackupManifest,
  measureBackupManifest,
  planBackupZip,
  STORAGE_RESERVE_BYTES,
  storedZipCentralHeader,
  storedZipEndRecords,
  storedZipLocalHeader,
  type BackupErrorDetail,
  type BackupManifestEntry,
  type BackupSnapshot,
  type BackupTooLargeDetail,
  type PlannedZipEntry,
  type StoredZipEntry,
  type StoredZipPlan,
} from '@nordbrise/home-core';

import { DATA_FOLDER, joinPath, parentOf } from '../database/paths';
import type { FileStat } from '../files/file-stat';
import { BACKUP_APP } from './backup-app';
import { BACKUP_WORK_FOLDER, PARTIAL_SUFFIX, ZIP_SUFFIX } from './backup-layout';
import {
  digestFile,
  FileTruncatedError,
  InvalidFileHandleError,
  readFileChunks,
  type FileDigest,
  type ReadableFileHandle,
} from './file-digest';
import type { CreateSha256 } from './sha256';
import { checkedFreeStorage, STORED_FILES_FOLDER } from './snapshot-files';

/**
 * The entry names of format v1 (ADR-0012 §1). home-core's `planBackupZip` and
 * `encodeBackupManifest` refuse any other name or order, so a typo here fails every test.
 */
const MANIFEST_ENTRY = 'manifest.json';
const DATABASE_ENTRY = 'database.sqlite';
export const FILES_PREFIX = 'files/';

/** The CRC-32 B5 plans with: the archive's size does not depend on it. */
const UNKNOWN_CRC32 = 0;

/** A file opened for reading; closed by `writeBackupArchive` on every path. */
export type ReadableFile = ReadableFileHandle & { close(): void };

/** The partial file, created new and opened for writing; closed on every path. */
export interface WritableFile {
  /** Writes `bytes` at the current offset and moves it on. */
  writeBytes(bytes: Uint8Array): Promise<void>;
  close(): void;
}

/** Adapter: the file access B5–B7 need, over expo-file-system on the device (wiring). */
export interface BackupArchiveFiles {
  /** File facts without following links (ADR-0015). */
  readonly fileStat: FileStat;
  /** The free bytes on the volume (`Paths.availableDiskSpace`); null if unknown. */
  availableDiskSpace(): number | null;
  /** Opens the regular file at `path`, a plain absolute path, read-only. */
  openForReading(path: string): ReadableFile;
  /** Creates the file at `path` new – never over an existing entry – and opens it for writing. */
  createNew(path: string): WritableFile;
}

/** What `writeBackupArchive` needs besides the snapshot. */
export interface WriteBackupArchiveOptions {
  /** The app's document directory, a plain absolute path without trailing `/`. */
  readonly documentDirectory: string;
  /**
   * Where the archive goes, ending in `.zip.partial`, in a folder that exists, with no entry at
   * the path yet (`backups/manual/<ms>/<name>.zip.partial`, or `pending.zip.partial` in R8).
   */
  readonly partialPath: string;
  readonly files: BackupArchiveFiles;
  readonly createSha256: CreateSha256;
}

/** An entry of the written archive: its manifest entry and the CRC-32 its ZIP headers hold. */
export interface WrittenBackupEntry extends BackupManifestEntry {
  /** CRC-32 of the entry's data, an unsigned 32-bit integer, as B6 found and B7 wrote it. */
  readonly crc32: number;
}

/** A written partial archive, for B8 to read back. */
export interface WrittenBackupArchive {
  readonly partialPath: string;
  /**
   * The manifest's entries in archive order, each with its CRC-32: B8 compares every name, size,
   * CRC-32 and SHA-256 with them.
   */
  readonly entries: readonly WrittenBackupEntry[];
  /** The size of the partial file in bytes. */
  readonly archiveSize: number;
}

/** The step of a failure, for the details of the message and the support email draft. */
export type BackupArchiveStep = 'B5' | 'B6' | 'B7' | 'B8';

/** Why B5–B8 ended without a verified archive, discriminated by `code`. */
export type BackupArchiveFailure =
  /** B5: too little free storage for snapshot + archive + reserve (ADR-0012 §7). */
  | Extract<BackupErrorDetail, { readonly code: 'insufficient-storage' }>
  /** B5 (or, unreachable after it, the manifest): a cap of format v1 (ADR-0012 §1). */
  | BackupTooLargeDetail
  | {
      readonly code: 'archive-failed';
      readonly step: BackupArchiveStep;
      /**
       * `file-changed`: a file's size or content differed between B4, B6 and B7. `error`: any
       * other failure – a read or write error, an unsafe path, unknown free storage, an
       * `ERR_FILE_STAT`, a broken port, a bug. Both end the backup with a retry and the ways out
       * of ADR-0012 §9 (ADR-0017 §2). In `B8` always `error` (ADR-0020 §1).
       */
      readonly reason: 'file-changed' | 'error';
    };

/**
 * The only error `writeBackupArchive` rejects with. `detail` holds codes only and is what the
 * message and the support email draft use (ADR-0017 §2). The error that caused it is the hidden
 * `cause`: never serialized, never in a message, a report or the support email draft, since it
 * can name a path. A caller may log it only when `__DEV__` is true, never in a release build
 * (ADR-0017 §1); this module logs nothing.
 */
export class BackupArchiveError extends Error {
  override readonly name = 'BackupArchiveError';
  readonly detail: BackupArchiveFailure;

  constructor(detail: BackupArchiveFailure, cause?: unknown) {
    super(detail.code);
    this.detail = detail;
    // Non-enumerable, so serialising the error leaves the cause out; Hermes-safe like home-core.
    if (cause !== undefined) {
      Object.defineProperty(this, 'cause', { value: cause, writable: true, configurable: true });
    }
  }
}

/**
 * A file's size or content differed from what B4 or B6 found: it changed during the backup.
 * Internal; mapped to `archive-failed` `file-changed`.
 */
export class FileChangedError extends Error {
  override readonly name = 'FileChangedError';
  readonly code = 'fileChanged';

  constructor() {
    super('a file of the backup changed while it was read');
  }
}

/**
 * A path of the backup is not what B5 expects: `backup-work/` is no folder (a link named
 * `backup-work` would make the backup work in its target), the working copy lies elsewhere or is
 * no regular file, or the partial path is not a new `.zip.partial` in a folder. A wiring error;
 * `message` holds no path.
 */
export class BackupPathUnsafeError extends Error {
  override readonly name = 'BackupPathUnsafeError';
  readonly code = 'backupPathUnsafe';
  readonly reason: 'backup-work-not-a-folder' | 'database-misplaced' | 'partial-target';

  constructor(reason: BackupPathUnsafeError['reason']) {
    super(`a backup path is unsafe: ${reason}`);
    this.reason = reason;
  }
}

/**
 * B7 planned or wrote another layout than B5 and B6 found: another archive size than B5 checked
 * the space for, or entries out of step with the hashed ones. A bug; mapped to `error`.
 */
export class ArchiveLayoutMismatchError extends Error {
  override readonly name = 'ArchiveLayoutMismatchError';
  readonly code = 'archiveLayoutMismatch';

  constructor() {
    super('the archive layout differs from the one B5 and B6 found');
  }
}

/** One archive entry after the manifest: its name, where its data lies and B4's size. */
interface EntrySource {
  readonly name: string;
  readonly path: string;
  readonly size: number;
}

/** What B5 hands on: the entries to hash and the archive size it checked the space for. */
interface CheckedBudget {
  readonly sources: readonly EntrySource[];
  readonly archiveSize: number;
}

/** An entry after B6. */
type HashedEntry = EntrySource & FileDigest;

/** What B7 writes: the manifest bytes, the hashed entries and their layout. */
interface ArchiveLayout {
  readonly manifestBytes: Uint8Array;
  readonly entries: readonly HashedEntry[];
  readonly plan: StoredZipPlan;
}

/**
 * B5 → B6 → B7 for `snapshot`. Writes only `options.partialPath`; on failure the partial file may
 * be left for B9 to delete. Every handle it opens is closed on every path.
 *
 * @throws {BackupArchiveError} only: `insufficient-storage` or `backup-too-large` from B5, else
 *   `archive-failed` with its step and reason `file-changed` (`FileChangedError`,
 *   `FileTruncatedError`) or `error` (everything else, `InvalidFileHandleError` and a throw of
 *   `encodeBackupManifest` included). The original error is the hidden `cause`.
 */
export async function writeBackupArchive(
  snapshot: BackupSnapshot,
  options: WriteBackupArchiveOptions,
): Promise<WrittenBackupArchive> {
  let step: BackupArchiveStep = 'B5';
  try {
    const budget = checkSpaceAndCaps(snapshot, options);
    step = 'B6';
    const hashed = await hashEntries(budget.sources, options);
    step = 'B7';
    const layout = layOutArchive(snapshot, hashed, budget.archiveSize);
    await writeArchive(layout, options);
    return {
      partialPath: options.partialPath,
      entries: hashed.map(({ name, size, sha256, crc32: checksum }) => ({
        path: name,
        size,
        sha256,
        crc32: checksum,
      })),
      archiveSize: layout.plan.archiveSize,
    };
  } catch (error) {
    throw toArchiveError(error, step);
  }
}

/**
 * B5: the paths, the caps and the space, before anything is hashed or written. Needed is the
 * snapshot, counted again although it is on the volume already, plus the archive plus the
 * reserve (ADR-0012 §7) – on the safe side by the database's size.
 */
function checkSpaceAndCaps(
  snapshot: BackupSnapshot,
  options: WriteBackupArchiveOptions,
): CheckedBudget {
  const { fileStat } = options.files;
  const databaseSize = workingCopySize(snapshot.databasePath, options);
  assertNewPartialTarget(options.partialPath, fileStat);

  // The same app values as `encodeBackupManifest` in B7, so the size is exact.
  const manifestSize = measureBackupManifest(snapshot, BACKUP_APP, databaseSize);
  if (!manifestSize.ok) throw new BackupArchiveError(manifestSize.error);

  const sources = entrySources(snapshot, databaseSize, options.documentDirectory);
  const { archiveSize } = planBackupZip([
    { name: MANIFEST_ENTRY, size: manifestSize.value, crc32: UNKNOWN_CRC32 },
    ...sources.map(({ name, size }) => ({ name, size, crc32: UNKNOWN_CRC32 })),
  ]);
  const bytesNeeded = Math.min(
    databaseSize + archiveSize + STORAGE_RESERVE_BYTES,
    Number.MAX_SAFE_INTEGER,
  );
  const bytesAvailable = checkedFreeStorage(options.files.availableDiskSpace());
  if (bytesAvailable < bytesNeeded) {
    throw new BackupArchiveError({ code: 'insufficient-storage', bytesNeeded, bytesAvailable });
  }
  return { sources, archiveSize };
}

/**
 * The size of the closed working copy, checked without following links: `backup-work/` is a
 * folder, the copy lies directly in it and is a regular file.
 */
function workingCopySize(databasePath: string, options: WriteBackupArchiveOptions): number {
  const { fileStat } = options.files;
  const backupWorkDirectory = joinPath(options.documentDirectory, BACKUP_WORK_FOLDER);
  if (fileStat.lstat(backupWorkDirectory)?.type !== 'directory') {
    throw new BackupPathUnsafeError('backup-work-not-a-folder');
  }
  if (parentOf(databasePath) !== backupWorkDirectory) {
    throw new BackupPathUnsafeError('database-misplaced');
  }
  const copy = fileStat.lstat(databasePath);
  if (copy?.type !== 'file') throw new BackupPathUnsafeError('database-misplaced');
  return copy.size;
}

/** The partial path ends in `.zip.partial`, its folder is a folder, and nothing is there yet. */
function assertNewPartialTarget(partialPath: string, fileStat: FileStat): void {
  const isNew =
    partialPath.endsWith(`${ZIP_SUFFIX}${PARTIAL_SUFFIX}`) &&
    fileStat.lstat(parentOf(partialPath))?.type === 'directory' &&
    fileStat.lstat(partialPath) === null;
  if (!isNew) throw new BackupPathUnsafeError('partial-target');
}

/** The entries after the manifest, in archive order: the database, then `snapshot.files`. */
function entrySources(
  snapshot: BackupSnapshot,
  databaseSize: number,
  documentDirectory: string,
): EntrySource[] {
  const storedFilesDirectory = joinPath(
    joinPath(documentDirectory, DATA_FOLDER),
    STORED_FILES_FOLDER,
  );
  return [
    { name: DATABASE_ENTRY, path: snapshot.databasePath, size: databaseSize },
    ...snapshot.files.map(({ storedPath, size }) => ({
      name: `${FILES_PREFIX}${storedPath}`,
      path: joinPath(storedFilesDirectory, storedPath),
      size,
    })),
  ];
}

/** B6: one pass per entry, in order; a size other than B4's is a file that changed. */
async function hashEntries(
  sources: readonly EntrySource[],
  options: WriteBackupArchiveOptions,
): Promise<HashedEntry[]> {
  const hashed: HashedEntry[] = [];
  for (const source of sources) {
    const digest = await readingFile(options.files, source.path, (handle) =>
      digestFile(handle, options.createSha256),
    );
    if (digest.size !== source.size) throw new FileChangedError();
    hashed.push({ ...source, ...digest });
  }
  return hashed;
}

/**
 * The manifest (`encodeBackupManifest`, with the app values of B5) and the archive layout with the
 * real CRC-32 values. Its size must be the one B5 checked the space for.
 */
function layOutArchive(
  snapshot: BackupSnapshot,
  hashed: readonly HashedEntry[],
  checkedArchiveSize: number,
): ArchiveLayout {
  const manifest = encodeBackupManifest({
    schemaVersion: snapshot.schemaVersion,
    createdAt: snapshot.createdAt,
    app: BACKUP_APP,
    entries: manifestEntries(hashed),
    missingFiles: snapshot.missingFiles,
  });
  if (!manifest.ok) throw new BackupArchiveError(manifest.error);
  const zipEntries: StoredZipEntry[] = [
    { name: MANIFEST_ENTRY, size: manifest.value.length, crc32: crc32(manifest.value) },
    ...hashed.map(({ name, size, crc32: checksum }) => ({ name, size, crc32: checksum })),
  ];
  const plan = planBackupZip(zipEntries);
  if (plan.archiveSize !== checkedArchiveSize) throw new ArchiveLayoutMismatchError();
  return { manifestBytes: manifest.value, entries: hashed, plan };
}

function manifestEntries(hashed: readonly HashedEntry[]): BackupManifestEntry[] {
  return hashed.map(({ name, size, sha256 }) => ({ path: name, size, sha256 }));
}

/**
 * B7: creates the partial file and writes, in order, each entry's local header and data, the
 * central directory and the end records. Each entry's data is read again and must give B6's size
 * and CRC-32.
 */
async function writeArchive(
  layout: ArchiveLayout,
  options: WriteBackupArchiveOptions,
): Promise<void> {
  const target = options.files.createNew(options.partialPath);
  let written = 0;
  const write = async (bytes: Uint8Array): Promise<void> => {
    await target.writeBytes(bytes);
    written += bytes.length;
  };
  try {
    for (const [index, planned] of layout.plan.entries.entries()) {
      await write(storedZipLocalHeader(planned));
      // The manifest comes first, its bytes unchanged; entry i + 1 is hashed entry i.
      if (index === 0) await write(layout.manifestBytes);
      else await copyEntryData(layout.entries[index - 1], planned, { files: options.files, write });
    }
    for (const planned of layout.plan.entries) await write(storedZipCentralHeader(planned));
    await write(storedZipEndRecords(layout.plan));
    if (written !== layout.plan.archiveSize) throw new ArchiveLayoutMismatchError();
  } catch (error) {
    throw closeAfterFailure(target, error);
  }
  target.close();
}

/** Where `copyEntryData` reads and writes. */
interface CopyTarget {
  readonly files: BackupArchiveFiles;
  write(bytes: Uint8Array): Promise<void>;
}

/** Copies one entry's data into the archive, checking it against B6 while it streams. */
async function copyEntryData(
  source: HashedEntry | undefined,
  planned: PlannedZipEntry,
  target: CopyTarget,
): Promise<void> {
  if (source?.name !== planned.name) throw new ArchiveLayoutMismatchError();
  await readingFile(target.files, source.path, async (handle) => {
    const { size } = handle;
    // Null is a size that could not be read, as in B6; it does not show that the file changed.
    if (size === null) throw new InvalidFileHandleError();
    // A file that grew would otherwise be written past its planned size before it is noticed.
    if (size !== planned.size) throw new FileChangedError();
    let checksum = 0;
    const copied = await readFileChunks(handle, async (chunk) => {
      checksum = crc32(chunk, checksum);
      await target.write(chunk);
    });
    if (copied !== planned.size || checksum !== planned.crc32) throw new FileChangedError();
  });
}

/**
 * Opens `path`, runs `read` on it and closes it, also when `read` fails. A failure is rejected as
 * it is, or – if closing failed after it too – wrapped together with the close error. B8 uses it
 * as well.
 */
export async function readingFile<T>(
  files: Pick<BackupArchiveFiles, 'openForReading'>,
  path: string,
  read: (handle: ReadableFile) => Promise<T>,
): Promise<T> {
  const handle = files.openForReading(path);
  let result: T;
  try {
    result = await read(handle);
  } catch (error) {
    throw closeAfterFailure(handle, error);
  }
  handle.close();
  return result;
}

/**
 * The failure and, if closing `handle` failed too, the close error with it, so neither is lost and
 * the failure still decides the mapping.
 */
function closeAfterFailure(handle: { close(): void }, failure: unknown): unknown {
  try {
    handle.close();
  } catch (closeError) {
    return new CloseAfterFailureError(failure, closeError);
  }
  return failure;
}

/** A handle could not be closed after a failure. Internal; carries both errors. */
class CloseAfterFailureError extends Error {
  override readonly name = 'CloseAfterFailureError';

  constructor(
    readonly failure: unknown,
    readonly closeError: unknown,
  ) {
    super('a file handle could not be closed after a failure');
  }
}

/**
 * Maps any failure to `BackupArchiveError` (see `writeBackupArchive`). A `BackupArchiveError` from
 * B5 passes as it is; a failure whose handle did not close is mapped by the failure itself.
 */
function toArchiveError(error: unknown, step: BackupArchiveStep): BackupArchiveError {
  // Unwrapped to the first failure: in B7 the read handle and then the partial file can both fail
  // to close after it.
  let failure = error;
  while (failure instanceof CloseAfterFailureError) failure = failure.failure;
  if (failure instanceof BackupArchiveError) return failure;
  const changed = failure instanceof FileChangedError || failure instanceof FileTruncatedError;
  return new BackupArchiveError(
    { code: 'archive-failed', step, reason: changed ? 'file-changed' : 'error' },
    error,
  );
}
