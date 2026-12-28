/**
 * Wiring: the `RestoreSwapFiles` of R11–R12 and of the pass and rollback on the device, over
 * expo-file-system's `File`, `Directory` and `Paths`. The file facts come from the `FileStat` the
 * restore loaded (`loadStoredFileStat`, ADR-0015 §4), so this file never imports the native module
 * itself.
 *
 * Every operation confirms its entries with `lstat` and `realpath` right before it acts
 * (`confirmNamedEntry`), even though `restore-swap.ts` confirmed them just before; nothing is
 * renamed, created or deleted through a link.
 *
 * - `rename` is its own, because it must rename `data/` (the leftover cleanup's refuses that). It
 *   uses `File.rename` / `Directory.rename`, a real rename: iOS `FileManager.moveItem`, Android
 *   `Path.moveTo` without `REPLACE_EXISTING` from API 26 (the app's `minSdkVersion`, ADR-0012 §5).
 *   Below API 26 expo-file-system would copy and delete, which the `minSdkVersion` rules out.
 *   Both refuse an existing target; this adapter checks it first as well, so it never relies on
 *   the platform alone.
 * - `removeFile` and `removeDirectory` are the leftover cleanup's (`createExpoLeftoverFiles`,
 *   #175): a regular file only, and a folder deleted bottom-up after the whole tree was `lstat`ed,
 *   so a link or another entry type anywhere inside fails the call before anything is deleted.
 *   They also never delete `data/` or anything inside it, which the swap never asks for.
 * - `createEmptyFile` uses `File.create()` without `overwrite`, after `lstat` found nothing at the
 *   path. On iOS `create` first removes a dangling link at the name (see `createExpoGuardFile` in
 *   `expo-start-cleanup.ts`); the swap confirms the new file by `lstat` and `realpath` right after,
 *   which catches a redirect. The check on a device is in nordbriselabs/heimro#59.
 * - `readHeader` only reads, so it leaves confirming the file to `readRestoreNumber`.
 */
import { Directory, File, Paths } from 'expo-file-system';

import { RenameAcrossFoldersError, RenameTargetExistsError } from '../database/expo-database-files';
import { fileUriToPath, nameOf, parentOf, pathToFileUri } from '../database/paths';
import type { FileStat } from '../files/file-stat';
import { readDatabaseHeader } from './expo-check-copy';
import { UnexpectedEntryKindError } from './expo-leftover-files';
import type { LeftoverFiles } from './leftover-cleanup';
import { confirmNamedEntry } from './named-entry';
import type { RestoreSwapFiles } from './restore-swap';

/** `createEmptyFile` found an entry at its path and created nothing. `message` holds no path. */
export class CreateTargetExistsError extends Error {
  override readonly name = 'CreateTargetExistsError';
  readonly code = 'createTargetExists';

  constructor() {
    super('an entry exists where the file was to be created');
  }
}

/**
 * The file operations of one restore's swap.
 *
 * @param fileStat the file facts the swap and this adapter decide with.
 * @param leftoverFiles the link-safe deletes of the same run (`createExpoLeftoverFiles`).
 * @throws {InvalidFileUriError} if the document directory is no `file://` URI.
 */
export function createExpoRestoreSwapFiles(
  fileStat: FileStat,
  leftoverFiles: Pick<LeftoverFiles, 'removeFile' | 'removeDirectory'>,
): RestoreSwapFiles {
  const documentDirectory = fileUriToPath(Paths.document.uri);
  const confirm = (path: string) => confirmNamedEntry({ fileStat, documentDirectory, path }).type;
  return {
    documentDirectory,
    fileStat,
    rename: (from, to) => {
      if (parentOf(from) !== parentOf(to)) throw new RenameAcrossFoldersError();
      // `to` shares the folder of `from`, so confirming `from` also confirms where `to` lands.
      const kind = confirm(from);
      if (fileStat.lstat(to) !== null) throw new RenameTargetExistsError();
      const entry =
        kind === 'directory' ? new Directory(pathToFileUri(from)) : new File(pathToFileUri(from));
      entry.rename(nameOf(to));
    },
    createEmptyFile: (path) => {
      const folder = parentOf(path);
      // The document directory itself is the base of every check, never confirmed against itself.
      if (folder !== documentDirectory && confirm(folder) !== 'directory') {
        throw new UnexpectedEntryKindError('directory');
      }
      if (fileStat.lstat(path) !== null) throw new CreateTargetExistsError();
      new File(pathToFileUri(path)).create();
    },
    readHeader: readDatabaseHeader,
    removeFile: (path) => leftoverFiles.removeFile(path),
    removeDirectory: (path) => leftoverFiles.removeDirectory(path),
  };
}
