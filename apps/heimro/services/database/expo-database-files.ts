/**
 * Adapter: `DatabaseFiles` (and so home-core's `SnapshotFiles`) over expo-file-system's `File`,
 * `Directory` and `Paths`. Converts the plain paths home-core and SQLite use into `file://` URIs.
 */
import { Directory, File, Paths } from 'expo-file-system';

import type { DatabaseFiles, EntryKind } from './data-folder';
import { fileUriToPath, nameOf, parentOf, pathToFileUri } from './paths';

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
 * The file operations of the database start on the device.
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
    list: (path) => new Directory(pathToFileUri(path)).list().map((entry) => entry.name),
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
