/**
 * Adapter: home-core's `BackupSnapshotFiles` (ADR-0012 B2, B4) over the injected `FileStat` port
 * (ADR-0015). It answers which stored files exist and how large they are without ever following a
 * symbolic link below `data/files/`, and it keeps `exists`, `rename` and `remove` inside
 * `backup-work/`, so the working copy and its side files can never touch `data/`.
 *
 * Every failure throws – a broken `data/files/`, an I/O error, a path outside its folder – and
 * home-core ends the backup with `snapshot-failed` `error` and its ways out (ADR-0013). A present
 * file is never listed as missing (founder decision F2 (a) on #152).
 *
 * The adapter never imports the native module: the wiring (`expo-backup-snapshot-files.ts`)
 * passes its loader, and the adapter calls it on its first port call, so the module loads only
 * when a backup runs and a load error ends that backup like any other port error (ADR-0015 §4).
 * The list of the backup screen also uses `storedFileSize`, to find missing files
 * (`expo-kept-manual-backups.ts`); an error there only leaves them unknown.
 */
import {
  isStoredFilePath,
  type BackupSnapshotFiles,
  type SnapshotFiles,
} from '@nordbrise/home-core';

import { DATA_FOLDER, joinPath } from '../database/paths';
import type { EntryStat, FileStat } from '../files/file-stat';
import { BACKUP_WORK_FOLDER } from './backup-layout';

/** The folder of the stored files inside `data/` (ADR-0011 point 8). */
export const STORED_FILES_FOLDER = 'files';

const SEPARATOR = '/';

/** Segments a path inside `backup-work/` must not have: they could lead out of it. */
const REFUSED_SEGMENTS: ReadonlySet<string> = new Set(['', '.', '..']);

/** What `createBackupSnapshotFiles` needs. */
export interface BackupSnapshotFilesOptions {
  /** The app's document directory, a plain absolute path without trailing `/`. */
  readonly documentDirectory: string;
  /**
   * Loads the `FileStat` port (in the app `loadStoredFileStat`). Called once, on the first call
   * that needs file facts; whatever it throws is passed on, so the backup ends on it.
   */
  readonly loadFileStat: () => FileStat;
  /**
   * The free bytes on the volume of the document directory (`Paths.availableDiskSpace`). iOS can
   * report nothing (`nil`), so the value is checked before it is passed on.
   */
  readonly availableDiskSpace: () => number | null;
  /** The atomic rename and the one-file delete of the platform (home-core's `SnapshotFiles`). */
  readonly copyFiles: Pick<SnapshotFiles, 'rename' | 'remove'>;
}

/**
 * `exists`, `rename` or `remove` got a path that is not inside `backup-work/`, and did nothing.
 * A wiring error, never the user's data. `message` holds no path.
 */
export class OutsideBackupWorkError extends Error {
  override readonly name = 'OutsideBackupWorkError';
  readonly code = 'outsideBackupWork';

  constructor() {
    super('the backup snapshot only touches entries inside backup-work/');
  }
}

/** `remove` found no regular file at its path (a folder, a link, nothing) and deleted nothing. */
export class RemoveNotAFileError extends Error {
  override readonly name = 'RemoveNotAFileError';
  readonly code = 'removeNotAFile';

  constructor() {
    super('remove only deletes a regular file');
  }
}

/** The platform reported no free storage, or a value that is no safe integer ≥ 0. */
export class FreeStorageUnknownError extends Error {
  override readonly name = 'FreeStorageUnknownError';
  readonly code = 'freeStorageUnknown';

  constructor() {
    super('the free storage of the device is unknown');
  }
}

/**
 * `data/files/` is not a folder (a file, a link or another type), or a stored file resolves to a
 * real path outside the real path of `data/files/`. Thrown rather than listing files as missing,
 * so a broken folder never makes a backup leave out files that are there (ADR-0015 §3).
 */
export class StoredFilesUnsafeError extends Error {
  override readonly name = 'StoredFilesUnsafeError';
  readonly code = 'storedFilesUnsafe';
  readonly reason: 'root-not-a-folder' | 'outside-root';

  constructor(reason: StoredFilesUnsafeError['reason']) {
    super(`the stored files folder is unsafe: ${reason}`);
    this.reason = reason;
  }
}

/**
 * The file ports of one backup snapshot. Create it when the backup starts and drop it after B9.
 *
 * @throws nothing on creation; every port call throws as described in the module comment.
 */
export function createBackupSnapshotFiles(
  options: BackupSnapshotFilesOptions,
): BackupSnapshotFiles {
  const { documentDirectory, copyFiles } = options;
  const backupWorkDirectory = joinPath(documentDirectory, BACKUP_WORK_FOLDER);
  const storedFilesDirectory = joinPath(
    joinPath(documentDirectory, DATA_FOLDER),
    STORED_FILES_FOLDER,
  );
  const fileStat = loadOnce(options.loadFileStat);
  const inBackupWork = (path: string): string => {
    if (!isInsideFolder(path, backupWorkDirectory)) throw new OutsideBackupWorkError();
    return path;
  };

  return {
    availableBytes: () => checkedFreeStorage(options.availableDiskSpace()),
    exists: (path) => fileStat().lstat(inBackupWork(path)) !== null,
    rename: (from, to) => {
      copyFiles.rename(inBackupWork(from), inBackupWork(to));
    },
    remove: (path) => {
      // Checked without following a link, so a link in backup-work/ is never deleted through.
      if (fileStat().lstat(inBackupWork(path))?.type !== 'file') throw new RemoveNotAFileError();
      copyFiles.remove(path);
    },
    storedFileSize: (storedPath) =>
      storedFileSize(fileStat(), { storedFilesDirectory, storedPath }),
  };
}

/**
 * The size of the regular file at `data/files/<storedPath>`, or null if it is missing, following
 * the rules of ADR-0015 §3:
 *
 * 1. `lstat(data/files)`: null makes every file missing; a `directory` gives the canonical root
 *    by `realpath`; any other type throws.
 * 2. Each folder below `data/files/`, top-down: the first that is not a `directory` (missing, a
 *    file, a link, another type) makes the file missing, and the file itself is not checked.
 * 3. The file: null or anything but a regular `file` is missing. A link is never followed.
 * 4. The file's `realpath` must lie inside `canonicalRoot + '/'`, or it throws.
 *
 * `realpath` runs only on an entry `lstat` has just reported as `directory` or `file`, so a
 * missing entry is decided by `lstat` alone; an error of `realpath` after that is passed on.
 *
 * @throws {RangeError} if `storedPath` breaks the path rule (home-core checks it first).
 * @throws {StoredFilesUnsafeError} if `data/files/` is no folder or the file lies outside it.
 * @throws whatever `FileStat` throws: every I/O error but "no entry".
 */
function storedFileSize(
  fileStat: FileStat,
  target: { readonly storedFilesDirectory: string; readonly storedPath: string },
): number | null {
  const { storedFilesDirectory, storedPath } = target;
  if (!isStoredFilePath(storedPath)) {
    throw new RangeError('a stored path breaks the path rule of ADR-0012 §1');
  }
  const root = fileStat.lstat(storedFilesDirectory);
  if (root === null) return null;
  if (root.type !== 'directory') throw new StoredFilesUnsafeError('root-not-a-folder');
  const canonicalRoot = fileStat.realpath(storedFilesDirectory);

  const folderSegments = storedPath.split(SEPARATOR).slice(0, -1);
  let folder = storedFilesDirectory;
  for (const segment of folderSegments) {
    folder = joinPath(folder, segment);
    if (fileStat.lstat(folder)?.type !== 'directory') return null;
  }

  const filePath = joinPath(storedFilesDirectory, storedPath);
  const entry = fileStat.lstat(filePath);
  if (!isRegularFile(entry)) return null;
  if (!isInsideFolder(fileStat.realpath(filePath), canonicalRoot)) {
    throw new StoredFilesUnsafeError('outside-root');
  }
  return entry.size;
}

const isRegularFile = (
  entry: EntryStat | null,
): entry is Extract<EntryStat, { readonly type: 'file' }> => entry?.type === 'file';

/**
 * True if `path` lies strictly inside `folder`: it starts with `folder + '/'` (never a bare
 * prefix, so `data/files-old/` is not inside `data/files/`) and has no empty, `.` or `..` segment
 * after it, which could lead back out.
 */
function isInsideFolder(path: string, folder: string): boolean {
  const prefix = `${folder}${SEPARATOR}`;
  if (!path.startsWith(prefix)) return false;
  return path
    .slice(prefix.length)
    .split(SEPARATOR)
    .every((segment) => !REFUSED_SEGMENTS.has(segment));
}

/**
 * `Paths.availableDiskSpace`, checked: null or anything but a safe integer ≥ 0 throws.
 *
 * @throws {FreeStorageUnknownError} for null, `NaN` or any other value that is no safe integer ≥ 0.
 */
export function checkedFreeStorage(value: number | null): number {
  if (value === null || !Number.isSafeInteger(value) || value < 0) {
    throw new FreeStorageUnknownError();
  }
  return value;
}

/**
 * The free storage `read` returns, or null if it throws or returns no valid number: for a value taken
 * right after another failure, which must not hide that failure.
 */
export function freeStorageOrNull(read: () => number | null): number | null {
  try {
    return checkedFreeStorage(read());
  } catch {
    return null;
  }
}

/** Calls `load` on the first use and keeps its result; a failed load is tried again next time. */
function loadOnce(load: () => FileStat): () => FileStat {
  let loaded: FileStat | null = null;
  return () => {
    loaded ??= load();
    return loaded;
  };
}
