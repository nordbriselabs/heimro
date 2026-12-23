/**
 * Adapter: `DatabaseFiles` (and so home-core's `SnapshotFiles`) over expo-file-system's `File`,
 * `Directory` and `Paths`. Converts the plain paths home-core and SQLite use into `file://` URIs.
 */
import { Directory, File, Paths } from 'expo-file-system';

import {
  BACKUP_WORK_FOLDER,
  BACKUPS_FOLDER,
  DATA_DISCARD_FOLDER,
  RESTORE_CHECK_STARTED,
  RESTORE_INTERRUPTED_NOTICED_FILE,
  RESTORE_RECOVERY_GUARD_FILE,
  RESTORE_STAGING_FOLDER,
} from '../backup/backup-layout';
import { STORED_FILES_FOLDER } from '../backup/snapshot-files';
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
 * A folder was listed as empty, but it holds a known entry or is no folder at all: its names are
 * unknown, so nothing may be concluded from them. `message` holds no path.
 */
export class DirectoryListingFailedError extends Error {
  override readonly name = 'DirectoryListingFailedError';
  readonly code = 'directoryListingFailed';

  constructor() {
    super('the folder could not be listed');
  }
}

/**
 * The fixed names the app writes directly into the document directory or into `data/`. One of them
 * inside a folder listed as empty proves that the listing failed (`entryNames`). Every name the
 * start or its repair decides by belongs here (ADR-0012 §5, ADR-0046 §1).
 */
const KNOWN_NAMES: readonly string[] = [
  // In the document directory. `snapshots/` is there from the first start on, so it gives a failed
  // listing away even while an interrupted swap has moved `data/`.
  DATA_FOLDER,
  SNAPSHOTS_FOLDER,
  ...RESTORE_MARKERS,
  ...SWAP_FOLDERS,
  RESTORE_STAGING_FOLDER,
  DATA_DISCARD_FOLDER,
  RESTORE_CHECK_STARTED,
  RESTORE_INTERRUPTED_NOTICED_FILE,
  RESTORE_RECOVERY_GUARD_FILE,
  BACKUPS_FOLDER,
  BACKUP_WORK_FOLDER,
  // In `data/`.
  DATABASE_FILE,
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
 * Two limits. If the lookups fail too, `Paths.info` reports the names as missing; while that fault
 * lasts, creating an entry in the folder has to look its name up as well and should fail with it.
 * And an unknown name (such as `data.damaged-<ms>/`) cannot be looked up. So code that deletes by a
 * listing uses `FileTree.list` instead, which throws on every error.
 *
 * @throws {DirectoryListingFailedError} if an empty list is not to be trusted.
 */
function entryNames(directory: Directory): readonly string[] {
  const names = directory.list().map((entry) => entry.name);
  if (names.length === 0) confirmEmpty(fileUriToPath(directory.uri));
  return names;
}

function confirmEmpty(path: string): void {
  const isEmptyFolder =
    entryKind(path) === 'directory' &&
    KNOWN_NAMES.every((name) => entryKind(joinPath(path, name)) === 'missing');
  if (!isEmptyFolder) throw new DirectoryListingFailedError();
}

/**
 * The names in the document directory, for code that looks for restore markers there. Throws rather
 * than reporting an unreadable folder as empty (`entryNames`), and loads no native module of ours.
 */
export function listDocumentNames(): readonly string[] {
  return entryNames(Paths.document);
}

/**
 * The file operations of the database start on the device. `list` throws if an empty list may be a
 * failed one (`entryNames`).
 *
 * Limits of expo-file-system 58, to be checked on a device (PR description):
 * - `kind` uses `Paths.info`, which follows symbolic links, so a dangling link reads as missing.
 * - `rename` checks that the target is absent, then uses `File.rename(name)`, which renames
 *   within the folder: iOS `FileManager.moveItem` and, from API 26, Android `Path.moveTo` without
 *   `REPLACE_EXISTING` both refuse an existing target, the mechanism ADR-0012 §5 assumes. Below
 *   API 26 Android copies and then deletes, which could leave a half-written copy under its final
 *   name, so the app requires API 26 (`minSdkVersion` in `app.json`, ADR-0012 §5). Not
 *   `moveSync`: on Android it checks first and then replaces whatever appeared in between.
 */
export function createExpoDatabaseFiles(): DatabaseFiles {
  return {
    // A getter, so a URI it cannot convert throws inside `startDatabase`, which maps the error.
    get documentDirectory() {
      return fileUriToPath(Paths.document.uri);
    },
    kind: entryKind,
    exists: (path) => entryKind(path) !== 'missing',
    list: (path) => entryNames(new Directory(pathToFileUri(path))),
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
      new File(pathToFileUri(path)).delete();
    },
  };
}

function entryKind(path: string): EntryKind {
  const info = Paths.info(pathToFileUri(path));
  if (!info.exists) return 'missing';
  return info.isDirectory === true ? 'directory' : 'file';
}
