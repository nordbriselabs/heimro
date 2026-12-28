/**
 * Wiring: the `RestoreMarkerFiles` of the restore marker on the device, over expo-file-system's
 * `File` and `Paths`. The file facts come from the `FileStat` the restore loaded
 * (`loadStoredFileStat`, ADR-0015 §4), and renames and deletes go through the link-safe
 * `LeftoverFiles` of the same run (`createExpoLeftoverFiles`), so this file never imports the
 * native module itself and never deletes or renames through a link.
 */
import { File, FileMode, Paths } from 'expo-file-system';

import { fileUriToPath, pathToFileUri } from '../database/paths';
import type { FileStat } from '../files/file-stat';
import type { LeftoverFiles } from './leftover-cleanup';
import type { RestoreMarkerFiles } from './restore-marker';

/**
 * The file access of the restore marker. `createNew` uses `File.create()` without `overwrite`
 * and opens the new file write-only; `openForReading` opens read-only.
 *
 * "Never over an existing entry" is the marker module's `lstat` check followed by this create,
 * not an atomic exclusive create: `File.create()` throws for an existing file or folder, but on
 * iOS it first removes a dangling link at the name (see `createExpoGuardFile` in
 * `expo-start-cleanup.ts`). The marker module confirms the new file by `lstat` and `realpath`
 * right after the create, which catches a redirect; the check on a device is in
 * nordbriselabs/heimro#59.
 *
 * @param fileStat the file facts the marker module decides with.
 * @param leftoverFiles renames and deletes, which confirm `lstat` and `realpath` once more and
 *   never touch `data/`.
 * @throws {InvalidFileUriError} if the document directory is no `file://` URI.
 */
export function createExpoRestoreMarkerFiles(
  fileStat: FileStat,
  leftoverFiles: Pick<LeftoverFiles, 'rename' | 'removeFile'>,
): RestoreMarkerFiles {
  return {
    documentDirectory: fileUriToPath(Paths.document.uri),
    fileStat,
    createNew: (path) => {
      const file = new File(pathToFileUri(path));
      file.create();
      return file.open(FileMode.WriteOnly);
    },
    openForReading: (path) => new File(pathToFileUri(path)).open(FileMode.ReadOnly),
    rename: (from, to) => leftoverFiles.rename(from, to),
    removeFile: (path) => leftoverFiles.removeFile(path),
  };
}
