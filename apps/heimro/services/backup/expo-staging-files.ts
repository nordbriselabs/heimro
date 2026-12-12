/**
 * Wiring: the `StagingFiles` of R2 on the device, over expo-file-system's `File`, `Directory` and
 * `Paths`. The file facts come from the `FileStat` the restore loaded (`loadStoredFileStat`,
 * ADR-0015 §4), so this file never imports the native module itself.
 */
import { File, FileMode, Paths } from 'expo-file-system';

import { createExpoDatabaseFiles } from '../database/expo-database-files';
import { fileUriToPath, pathToFileUri } from '../database/paths';
import type { FileStat } from '../files/file-stat';
import type { StagingFiles } from './staging-entry-sink';

/**
 * The file access of one restore's R2. `createDirectory` is the database start's
 * (`Directory.create` without `intermediates` or `idempotent`, so it throws if anything is there);
 * `createNew` uses `File.create()` without `overwrite`, which throws if an entry is there, and
 * opens the new file write-only.
 *
 * @throws {InvalidFileUriError} if the document directory is no `file://` URI.
 */
export function createExpoStagingFiles(fileStat: FileStat): StagingFiles {
  const databaseFiles = createExpoDatabaseFiles();
  return {
    documentDirectory: fileUriToPath(Paths.document.uri),
    fileStat,
    createDirectory: (path) => databaseFiles.createDirectory(path),
    createNew: (path) => {
      const file = new File(pathToFileUri(path));
      file.create();
      return file.open(FileMode.WriteOnly);
    },
  };
}
