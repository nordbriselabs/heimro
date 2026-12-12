/**
 * Wiring: the `BackupArchiveFiles` of B5–B7 on the device, over expo-file-system's `File` and
 * `FileHandle`. The file facts come from the `FileStat` the backup service loaded
 * (`loadStoredFileStat`, ADR-0015 §4), so this file never imports the native module itself.
 */
import { File, FileMode, Paths } from 'expo-file-system';

import { pathToFileUri } from '../database/paths';
import type { FileStat } from '../files/file-stat';
import type { BackupArchiveFiles } from './backup-archive';

/**
 * The file access of one backup's B5–B7. `createNew` uses `File.create()` without `overwrite`,
 * which throws if an entry is there, and opens the new file write-only.
 */
export function createExpoBackupArchiveFiles(fileStat: FileStat): BackupArchiveFiles {
  return {
    fileStat,
    availableDiskSpace: () => Paths.availableDiskSpace,
    openForReading: (path) => new File(pathToFileUri(path)).open(FileMode.ReadOnly),
    createNew: (path) => {
      const file = new File(pathToFileUri(path));
      file.create();
      return file.open(FileMode.WriteOnly);
    },
  };
}
