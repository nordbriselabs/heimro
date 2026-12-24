/**
 * Adapter: `LeftoverFiles` over expo-file-system's `File`, `Directory` and `Paths`, deciding with
 * the injected `FileStat` (ADR-0015), which never follows a symbolic link.
 *
 * It never deletes or renames anything in `data/` (ADR-0012 section 5), not even through a link
 * (#175). expo-file-system's `Directory.delete()` follows links on Android
 * (`JavaFile.deleteRecursively`), so a link from `data.discard/` into `data/` would delete live
 * data. Three checks keep that out:
 * - The path itself is refused if it names `data/` or anything inside it.
 * - Every decision comes from `lstat`: a `symlink` or `other` entry at the path, or anywhere in a
 *   tree to delete, fails the call before anything is deleted (`EntryTypeRefusedError`). The link
 *   stays, and the cleanup step fails, so no restore starts. A backup is refused only if it needs that
 *   name itself (`restore-blocked` in `leftover-cleanup.ts`; ADR-0012, addendum on #407).
 * - Before deleting or renaming, `realpath` of the entry must be exactly the path it names below
 *   `realpath(documentDirectory)` (no link on the way; links above it, as `/var` → `/private/var`
 *   on iOS, are fine) and never `realpath(data/)` or inside it.
 *
 * A folder is deleted bottom-up: the whole tree is `lstat`ed first, then every file is deleted one
 * by one, and each folder only once it is empty, so `Directory.delete()` never has anything to
 * recurse into. Regular `*.zip` and `*.partial` files go before every other file (ADR-0034 §3,
 * §7, #117): a delete that fails midway through a manual-backup folder then never leaves an
 * intact ZIP without its `normal-mode.mark`, which would make the next judgement count the folder
 * as unmarked and could cost the backup of the safe mode its place. Right before each delete, the
 * entry is `lstat`ed and its `realpath` confirmed again, so an entry swapped for a link after the
 * plan fails the call instead of being followed.
 *
 * `clearDirectory` (ADR-0034 §2) confirms the folder like `removeDirectory` does, then removes
 * only its regular `*.zip` and `*.partial` files, each through `removeFile`
 * (`clear-directory.ts`); a link in it stays and is never followed.
 *
 * The native `FileStat` module is loaded on the first call that needs it, never when the adapter
 * is created, so a load error (`FileStatUnavailableError`) fails a cleanup step like any other
 * error (ADR-0015 section 4). The wiring creates this adapter on the backup and restore path and,
 * at app start, only inside the start cleanup run (ADR-0025, `expo-start-cleanup.ts`).
 *
 * Every listing is the native `list`, which throws on every error and for a link at the path.
 * `Directory.list()` is never used: on Android it reports a folder that could not be read as empty
 * (#333), and a manual backup whose ZIP is not listed would be deleted as unfinished.
 *
 * Limits of expo-file-system 58.0.14, to be checked on a device (PR description):
 * - `rename` checks that the target is absent first, like `expo-database-files.ts`; iOS
 *   `moveItem` and Android `Path.moveTo` refuse an existing target anyway.
 */
import { Directory, File, FileMode, Paths } from 'expo-file-system';

import type { EntryKind } from '../database/data-folder';
import { RenameAcrossFoldersError, RenameTargetExistsError } from '../database/expo-database-files';
import {
  DATA_FOLDER,
  fileUriToPath,
  joinPath,
  nameOf,
  parentOf,
  pathToFileUri,
} from '../database/paths';
import type { FileStat, ListingFileStat } from '../files/file-stat';
import { clearDirectoryEntries, isClearableName } from './clear-directory';
import { EntryTypeRefusedError, PathRedirectedError } from './entry-errors';
import type { FileEnd, FileStart, LeftoverFiles } from './leftover-cleanup';
import { confirmBelowDocumentDirectory, namedRealPath } from './named-entry';

// Callers have always imported the link-check errors from here; they now live in the Expo-free
// `entry-errors.ts`, so `named-entry.ts` can throw them without loading expo-file-system.
export { EntryTypeRefusedError, PathRedirectedError };

/** An operation named `data/` or a path inside it, or one that leads there. `message` holds no path. */
export class DataFolderProtectedError extends Error {
  override readonly name = 'DataFolderProtectedError';
  readonly code = 'dataFolderProtected';

  constructor() {
    super('the leftover cleanup never touches the data folder');
  }
}

/** The kind an operation expected was not at the path, and nothing was changed. */
export class UnexpectedEntryKindError extends Error {
  override readonly name = 'UnexpectedEntryKindError';
  readonly code = 'unexpectedEntryKind';

  constructor(expected: Exclude<EntryKind, 'missing'>) {
    super(`expected a ${expected}`);
  }
}

/** A folder still held entries when it was about to be deleted, so it was kept. */
export class DirectoryNotEmptyError extends Error {
  override readonly name = 'DirectoryNotEmptyError';
  readonly code = 'directoryNotEmpty';

  constructor() {
    super('the folder is not empty');
  }
}

/**
 * The end or the start of a file could not be read: its size was unknown, or it ended before that
 * size.
 */
export class FileEndUnreadableError extends Error {
  override readonly name = 'FileEndUnreadableError';
  readonly code = 'fileEndUnreadable';

  constructor() {
    super('the end or the start of the file could not be read');
  }
}

/**
 * The file operations of the leftover cleanup on the device.
 *
 * @param loadFileStat loads the `FileStat` the adapter decides with; called on first use, once it
 *   succeeds (the app passes `loadStoredFileStat` on the backup and restore path and in the start
 *   cleanup run).
 * @throws {InvalidFileUriError} if the document directory is no `file://` URI.
 */
export function createExpoLeftoverFiles(loadFileStat: () => ListingFileStat): LeftoverFiles {
  const documentDirectory = fileUriToPath(Paths.document.uri);
  const dataDirectory = joinPath(documentDirectory, DATA_FOLDER);
  let loaded: ListingFileStat | null = null;
  const fileStat = (): ListingFileStat => {
    loaded ??= loadFileStat();
    return loaded;
  };
  const list = (path: string): readonly string[] => listNames(fileStat(), path);
  const guard = (path: string): string => {
    if (path === dataDirectory || path.startsWith(`${dataDirectory}/`)) {
      throw new DataFolderProtectedError();
    }
    return path;
  };
  const kind = (path: string): EntryKind => entryKind(fileStat(), path);
  const confirmRealPath = (path: string): void =>
    confirmNamedRealPath({ fileStat: fileStat(), documentDirectory, dataDirectory, path });
  const confirmEntry: ConfirmEntry = (path, expected) => {
    if (kind(guard(path)) !== expected) throw new UnexpectedEntryKindError(expected);
    confirmRealPath(path);
  };
  const removeFile = (path: string): void => {
    confirmEntry(path, 'file');
    new File(pathToFileUri(path)).delete();
  };

  return {
    documentDirectory,
    kind,
    list,
    size: (path) => {
      const entry = fileStat().lstat(path);
      if (entry?.type !== 'file') throw new UnexpectedEntryKindError('file');
      return entry.size;
    },
    removeFile,
    removeDirectory: (path) => {
      confirmEntry(path, 'directory');
      removeTreeBottomUp(planRemoval(fileStat(), path), list, confirmEntry);
    },
    clearDirectory: (path) => {
      confirmEntry(path, 'directory');
      return clearDirectoryEntries({ kind, list, removeFile }, path);
    },
    rename: (from, to) => {
      guard(from);
      guard(to);
      if (parentOf(from) !== parentOf(to)) throw new RenameAcrossFoldersError();
      if (kind(to) !== 'missing') throw new RenameTargetExistsError();
      const fromKind = kind(from);
      if (fromKind === 'missing') throw new UnexpectedEntryKindError('file');
      // `to` shares the folder of `from`, so this also confirms the folder `to` lands in.
      confirmRealPath(from);
      const entry =
        fromKind === 'directory'
          ? new Directory(pathToFileUri(from))
          : new File(pathToFileUri(from));
      entry.rename(nameOf(to));
    },
    readEnd,
    readStart,
  };
}

/**
 * The kind of the entry at `path` itself, by `lstat`.
 *
 * @throws {EntryTypeRefusedError} for a link or another entry type: no cleanup step acts on it.
 */
function entryKind(fileStat: FileStat, path: string): EntryKind {
  const entry = fileStat.lstat(path);
  if (entry === null) return 'missing';
  if (entry.type === 'symlink' || entry.type === 'other') throw new EntryTypeRefusedError();
  return entry.type;
}

/** The names in the folder at `path`. Throws on every error, so no folder wrongly looks empty. */
function listNames(fileStat: ListingFileStat, path: string): readonly string[] {
  return fileStat.list(path).map((entry) => entry.name);
}

/**
 * Throws unless the entry at `path` is, by `lstat`, of the `expected` kind, outside `data/`, and
 * reached without a link (`confirmNamedRealPath`).
 */
type ConfirmEntry = (path: string, expected: Exclude<EntryKind, 'missing'>) => void;

/** What `confirmNamedRealPath` compares. */
interface RealPathCheck {
  readonly fileStat: FileStat;
  readonly documentDirectory: string;
  readonly dataDirectory: string;
  /** An entry below `documentDirectory` that `lstat` just reported as a file or folder. */
  readonly path: string;
}

/**
 * Throws unless `realpath(path)` is exactly `path` re-rooted on `realpath(documentDirectory)` and
 * lies neither at nor inside `realpath(data/)`. A missing `data/` has nothing to protect.
 *
 * @throws {PathRedirectedError} if `path` is not below `documentDirectory`, or a link sits on the
 *   way to it.
 * @throws {DataFolderProtectedError} if the entry is `data/` or inside it after every link.
 */
function confirmNamedRealPath({
  fileStat,
  documentDirectory,
  dataDirectory,
  path,
}: RealPathCheck): void {
  confirmBelowDocumentDirectory(documentDirectory, path);
  const realPath = fileStat.realpath(path);
  if (fileStat.lstat(dataDirectory) !== null) {
    // No kind check here on purpose: if `data/` is a link, its target holds the live data and is
    // protected as well, so `realpath` follows it. Nothing here deletes `data/` or its target.
    const realData = fileStat.realpath(dataDirectory);
    if (realPath === realData || realPath.startsWith(`${realData}/`)) {
      throw new DataFolderProtectedError();
    }
  }
  if (realPath !== namedRealPath({ fileStat, documentDirectory, path })) {
    throw new PathRedirectedError();
  }
}

/** What deleting a folder removes, in the order it is removed. */
interface RemovalPlan {
  /** Every regular file in the tree, those named `*.zip` or `*.partial` first. */
  readonly files: readonly string[];
  /** Every folder in the tree, the deepest first and the root last. */
  readonly directories: readonly string[];
}

/**
 * `lstat`s every entry below the folder `root` before anything is deleted.
 *
 * @throws {EntryTypeRefusedError} for a link or another entry type anywhere in the tree.
 */
function planRemoval(fileStat: ListingFileStat, root: string): RemovalPlan {
  const files: string[] = [];
  const directories: string[] = [];
  const visit = (directory: string): void => {
    for (const name of listNames(fileStat, directory)) {
      const path = joinPath(directory, name);
      const kind = entryKind(fileStat, path);
      if (kind === 'file') files.push(path);
      // `missing` is a race (an entry gone since the listing): nothing left to delete there.
      if (kind === 'directory') visit(path);
    }
    directories.push(directory);
  };
  visit(root);
  return { files: backupFilesFirst(files), directories };
}

/**
 * `files` with every one named `*.zip` or `*.partial` moved to the front, each group in its
 * listing order. In a manual-backup folder, `normal-mode.mark` thus outlives every backup file
 * (ADR-0034 §3, §7): the marker must never be gone while an intact ZIP is still there.
 */
function backupFilesFirst(files: readonly string[]): string[] {
  const backupFiles = files.filter((path) => isClearableName(nameOf(path)));
  const otherFiles = files.filter((path) => !isClearableName(nameOf(path)));
  return [...backupFiles, ...otherFiles];
}

/**
 * Deletes the files, then each folder once it is empty. Each entry is confirmed again right before
 * its delete, so one swapped for a link since the plan is never followed. A folder that gained an
 * entry since the plan is kept, so `Directory.delete()` never recurses into anything unchecked.
 *
 * @throws {DirectoryNotEmptyError} if a folder is not empty when its turn comes.
 * @throws whatever `confirmEntry` throws, before the entry concerned is deleted.
 */
function removeTreeBottomUp(
  plan: RemovalPlan,
  list: LeftoverFiles['list'],
  confirmEntry: ConfirmEntry,
): void {
  for (const path of plan.files) {
    confirmEntry(path, 'file');
    new File(pathToFileUri(path)).delete();
  }
  for (const path of plan.directories) {
    if (list(path).length > 0) throw new DirectoryNotEmptyError();
    // After the listing, so the check sits as close to the delete as it can.
    confirmEntry(path, 'directory');
    new Directory(pathToFileUri(path)).delete();
  }
}

/** Reads the last bytes through a read-only handle. */
function readEnd(path: string, maxLength: number): FileEnd {
  const { size, bytes } = readPart(path, maxLength, 'end');
  return { size, tail: bytes };
}

/** Reads the first bytes through a read-only handle. */
function readStart(path: string, maxLength: number): FileStart {
  const { size, bytes } = readPart(path, maxLength, 'start');
  return { size, start: bytes };
}

/** `min(size, maxLength)` bytes at one end of the file; the handle is closed in every case. */
function readPart(
  path: string,
  maxLength: number,
  part: 'start' | 'end',
): { readonly size: number; readonly bytes: Uint8Array } {
  const handle = new File(pathToFileUri(path)).open(FileMode.ReadOnly);
  try {
    const size = handle.size;
    if (size === null) throw new FileEndUnreadableError();
    const length = Math.min(size, maxLength);
    const bytes = new Uint8Array(length);
    handle.offset = part === 'end' ? size - length : 0;
    let filled = 0;
    while (filled < length) {
      const chunk = handle.readBytesSync(length - filled);
      // An empty read before `length` means the file is shorter than its size said; without
      // this check the loop would never end.
      if (chunk.length === 0) throw new FileEndUnreadableError();
      bytes.set(chunk, filled);
      filled += chunk.length;
    }
    return { size, bytes };
  } finally {
    handle.close();
  }
}
