/**
 * Adapter: `DatabaseFiles` (and so home-core's `SnapshotFiles`) over expo-file-system's `File`,
 * `Directory` and `Paths`. Converts the plain paths home-core and SQLite use into `file://` URIs.
 */
import { Directory, File, FileMode, Paths } from 'expo-file-system';

import {
  BACKUP_WORK_FOLDER,
  BACKUPS_FOLDER,
  DATA_DISCARD_FOLDER,
  PARTIAL_SUFFIX,
  RESTORE_CHECK_STARTED,
  RESTORE_INTERRUPTED_NOTICED_FILE,
  RESTORE_MARKER_FILE,
  RESTORE_RECOVERY_GUARD_FILE,
  RESTORE_STAGING_FOLDER,
} from '../backup/backup-layout';
import { STORED_FILES_FOLDER } from '../backup/snapshot-files';
import { START_CLEANUP_GUARD_FILE } from '../backup/start-cleanup-guard';
import { RESTORE_MARKERS, SWAP_FOLDERS, type DatabaseFiles, type EntryKind } from './data-folder';
import {
  DATA_FOLDER,
  DATABASE_FILE,
  fileUriToPath,
  joinPath,
  nameOf,
  parentOf,
  pathToFileUri,
  SNAPSHOTS_FOLDER,
} from './paths';

/** `rename` found an entry at its target and moved nothing. `message` holds no path. */
export class RenameTargetExistsError extends Error {
  override readonly name = 'RenameTargetExistsError';
  readonly code = 'renameTargetExists';

  constructor() {
    super('rename target exists');
  }
}

/** `rename` was asked to move an entry into another folder; it only renames within one. */
export class RenameAcrossFoldersError extends Error {
  override readonly name = 'RenameAcrossFoldersError';
  readonly code = 'renameAcrossFolders';

  constructor() {
    super('rename stays within one folder');
  }
}

/** `remove` was given something other than a regular file and deleted nothing. */
export class NotARegularFileError extends Error {
  override readonly name = 'NotARegularFileError';
  readonly code = 'notARegularFile';

  constructor() {
    super('remove only deletes a regular file');
  }
}

/**
 * The list of a folder lacks an entry that is there, or the folder was listed as empty and is no
 * folder at all: its names are unknown, so nothing may be concluded from them. `message` holds no
 * path.
 */
export class DirectoryListingFailedError extends Error {
  override readonly name = 'DirectoryListingFailedError';
  readonly code = 'directoryListingFailed';

  constructor() {
    super('the folder could not be listed');
  }
}

/** The size of a file could not be read, so it may not count as empty. `message` holds no path. */
export class FileSizeUnreadableError extends Error {
  override readonly name = 'FileSizeUnreadableError';
  readonly code = 'fileSizeUnreadable';

  constructor() {
    super('the size of the file could not be read');
  }
}

/**
 * Every fixed name the start or its repair decides by (ADR-0012 §5, ADR-0046 §1), in the document
 * directory or in `data/`. They are looked up after every listing (`entryNames`), so a name belongs
 * here only if nothing creates it in the background: an entry created between the listing and the
 * lookup would look like a failed listing. The app creates all of these synchronously. `snapshots/`
 * is missing here because `prepareDataFolder` looks it up itself: without `data/` (ADR-0049), and next
 * to an empty `home.db` or an empty `data/` (ADR-0053). In both of the last cases it also looks up
 * `files/` and `home.db-wal`, so a list of `data/` that lacks them is not refused here.
 */
const DECIDING_NAMES: readonly string[] = [
  DATA_FOLDER,
  ...RESTORE_MARKERS,
  ...SWAP_FOLDERS,
  RESTORE_STAGING_FOLDER,
  DATA_DISCARD_FOLDER,
  RESTORE_CHECK_STARTED,
  // In `data/`.
  DATABASE_FILE,
];

/**
 * The fixed names the app writes directly into the document directory or into `data/`. One of them
 * inside a folder listed as empty proves that the listing failed (`entryNames`). They are looked up
 * only then: some come and go while the app runs, such as SQLite's files next to `home.db`.
 */
const KNOWN_NAMES: readonly string[] = [
  ...DECIDING_NAMES,
  // In the document directory. `snapshots/` is there from the first start on, so it gives a failed
  // listing away even while an interrupted swap has moved `data/`.
  SNAPSHOTS_FOLDER,
  `${RESTORE_MARKER_FILE}${PARTIAL_SUFFIX}`,
  RESTORE_INTERRUPTED_NOTICED_FILE,
  START_CLEANUP_GUARD_FILE,
  RESTORE_RECOVERY_GUARD_FILE,
  BACKUPS_FOLDER,
  BACKUP_WORK_FOLDER,
  // In `data/`.
  `${DATABASE_FILE}-wal`,
  `${DATABASE_FILE}-shm`,
  `${DATABASE_FILE}-journal`,
  STORED_FILES_FOLDER,
];

/**
 * The names directly inside `directory`, without a native module of our own (ADR-0046 §1).
 *
 * On Android, `Directory.list()` of expo-file-system 58 returns an empty list when the system could
 * not read the folder (`JavaFile.listFilesAsUnified`: `listFiles() ?: emptyList()`, #333); on iOS
 * it throws. So an empty list counts only if the folder is there and holds none of `KNOWN_NAMES`:
 * looking a name up does not open the folder, so it can still work when listing it fails.
 *
 * A read error in the middle of a listing may also end it early without an error (not confirmed,
 * #335). So whatever the list holds, it counts only if it has every one of `DECIDING_NAMES` that is
 * there. A listed entry that is gone by the lookup is no error.
 *
 * Two limits. If the lookups fail too, `Paths.info` reports the names as missing; while that fault
 * lasts, creating an entry in the folder has to look its name up as well and should fail with it.
 * And a name with a changing part (`data.damaged-<ms>/`, a copy in `snapshots/`) cannot be looked up.
 * `data.damaged-<ms>/` decides in two cases, and the start leaves it untouched in both:
 * - `data/` is missing. Then `prepareDataFolder` looks up `snapshots/` too, which every start leaves
 *   there (ADR-0049). Only if that is gone as well does the start create an empty `data/`.
 * - `home.db` or `data/` is empty (ADR-0053). Then `files/`, a WAL with content or a copy in
 *   `snapshots/` still shows the earlier data; an empty `snapshots/` does not. Without any of them the
 *   start creates a new database there. A copy the list of `snapshots/` lacks decides only in this
 *   case.
 *
 * Code that deletes by a listing uses `FileTree.list` instead, which throws on every error.
 *
 * @throws {DirectoryListingFailedError} if the list is not to be trusted.
 */
function entryNames(directory: Directory): readonly string[] {
  const names = directory.list().map((entry) => entry.name);
  const path = fileUriToPath(directory.uri);
  if (names.length === 0) {
    if (entryKind(path) !== 'directory') throw new DirectoryListingFailedError();
    refuseUnlisted(path, names, KNOWN_NAMES);
  } else {
    refuseUnlisted(path, names, DECIDING_NAMES);
  }
  return names;
}

/** Throws if one of `expected` is in the folder `path` but not in its list `names`. */
function refuseUnlisted(path: string, names: readonly string[], expected: readonly string[]): void {
  const isUnlisted = (name: string): boolean =>
    !names.includes(name) && entryKind(joinPath(path, name)) !== 'missing';
  if (expected.some(isUnlisted)) throw new DirectoryListingFailedError();
}

/**
 * The names in the document directory, for code that looks for restore markers there. Throws rather
 * than returning a list that lacks one (`entryNames`), and loads no native module of ours.
 */
export function listDocumentNames(): readonly string[] {
  return entryNames(Paths.document);
}

/**
 * The file operations of the database start on the device. `list` throws if the list is empty or
 * incomplete because it failed (`entryNames`).
 *
 * Limits of expo-file-system 58, to be checked on a device (PR description):
 * - `kind` uses `Paths.info`, which follows symbolic links, so a dangling link reads as missing.
 * - `rename` checks that the target is absent, then uses `File.rename(name)`, which renames
 *   within the folder: iOS `FileManager.moveItem` and, from API 26, Android `Path.moveTo` without
 *   `REPLACE_EXISTING` both refuse an existing target, the mechanism ADR-0012 §5 assumes. Below
 *   API 26 Android copies and then deletes, which could leave a half-written copy under its final
 *   name, so the app requires API 26 (`minSdkVersion` in `app.json`, ADR-0012 §5). Not
 *   `moveSync`: on Android it checks first and then replaces whatever appeared in between.
 *
 * @param deleteFile deletes the file at a path where `remove` has just found one. A caller that deletes and
 *   may load the native module passes its `unlink` (#577); only the database start deletes with the
 *   default (`deleteWithExpo`).
 */
export function createExpoDatabaseFiles(
  deleteFile: (path: string) => void = deleteWithExpo,
): DatabaseFiles {
  return {
    // A getter, so a URI it cannot convert throws inside `startDatabase`, which maps the error.
    get documentDirectory() {
      return fileUriToPath(Paths.document.uri);
    },
    kind: entryKind,
    exists: (path) => entryKind(path) !== 'missing',
    list: (path) => entryNames(new Directory(pathToFileUri(path))),
    size: fileSize,
    createDirectory: (path) => {
      new Directory(pathToFileUri(path)).create({ intermediates: false, idempotent: false });
    },
    rename: (from, to) => {
      if (parentOf(from) !== parentOf(to)) throw new RenameAcrossFoldersError();
      if (entryKind(to) !== 'missing') throw new RenameTargetExistsError();
      new File(pathToFileUri(from)).rename(nameOf(to));
    },
    remove: (path) => {
      if (entryKind(path) !== 'file') throw new NotARegularFileError();
      deleteFile(path);
    },
  };
}

/**
 * The one-file delete of the database start, which deletes only copies in `snapshots/` (home-core's
 * migration runner and `snapshot-retention.ts`).
 *
 * Known limit: `File.delete()` deletes a folder with everything in it, and on Android also follows links. If
 * a folder took the place of the copy between the check in `remove` and this call, its content would be
 * lost. Both calls run in one synchronous step, and nothing in the app creates a folder at such a name.
 *
 * Not the native `unlink`, on purpose (#577). The database start may load no native module of ours
 * (ADR-0025 §2, ADR-0046 §1): nothing catches a crash in one, no guard file counts it here, and the app
 * might never open again. A module that merely fails to load would do harm too: a leftover `.partial` at the
 * name of the next copy could not be deleted, which fails that copy and so the migration and the start, and
 * old copies of the whole database would pile up. This way the start is the same with and without the module.
 */
function deleteWithExpo(path: string): void {
  new File(pathToFileUri(path)).delete();
}

/**
 * The size of the file at `path`, without a native module of our own (ADR-0046 §1).
 *
 * `File.size` of expo-file-system 58 answers 0 for every error (`FileSystemModule.kt`,
 * `FileSystemModule.swift`), so a 0 counts only if an open handle says the same: opening throws, and
 * the handle's size is null if it cannot be read. Any other size needs no handle, and that matters
 * for `home.db`: closing one would drop the locks another connection of this process holds on it.
 *
 * Known limit, if `path` itself is a symbolic link: Android answers for its target (`File.length`), but
 * iOS with the size of the link (`FileManager.attributesOfItem`), which is never 0. So on iOS a link
 * `home.db` to an empty file does not read as empty. Nothing in the app creates such a link (see
 * `entryKind`).
 *
 * @throws {FileSizeUnreadableError} if the size cannot be read.
 * @throws whatever opening the file throws.
 */
function fileSize(path: string): number {
  const file = new File(pathToFileUri(path));
  const { size } = file;
  if (size > 0) return size;
  const handle = file.open(FileMode.ReadOnly);
  try {
    if (handle.size === null) throw new FileSizeUnreadableError();
    return handle.size;
  } finally {
    handle.close();
  }
}

/**
 * What sits at `path`. Known limit: `Paths.info` follows symbolic links, so a link reads as its target
 * and a dangling one as missing. Nothing in the app creates a link in the document directory; only the
 * self-tests of `modules/stored-file-stat` create any, in a folder of their own in the cache.
 */
function entryKind(path: string): EntryKind {
  const info = Paths.info(pathToFileUri(path));
  if (!info.exists) return 'missing';
  return info.isDirectory === true ? 'directory' : 'file';
}
