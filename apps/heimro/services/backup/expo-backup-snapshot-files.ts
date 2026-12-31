/**
 * Wiring: the `BackupSnapshotFiles` of a backup on the device. The only place that imports the
 * native module `modules/stored-file-stat` (ADR-0015 §4). It hands the module's loader to the
 * adapter, which calls it on its first port call, so the module loads when a backup runs, never at
 * app start, and a load error (`FileStatUnavailableError`) ends that backup with `snapshot-failed`
 * `error` like every other port error. The list of the backup screen also uses it to find missing files
 * (`expo-kept-manual-backups.ts`); an error there only leaves them unknown.
 *
 * Every path the adapter passes to the module lies below `documentDirectory` (`data/files/…` and
 * `backup-work/…`, checked there), so the module only reads metadata inside the app container, as
 * the privacy manifest's reason `C617.1` declares, and deletes single files in `backup-work/` (#577).
 */
import type { BackupSnapshotFiles } from '@nordbrise/home-core';
import { Paths } from 'expo-file-system';

import { loadStoredFileStat } from '../../modules/stored-file-stat';
import { createExpoDatabaseFiles } from '../database/expo-database-files';
import { createBackupSnapshotFiles } from './snapshot-files';

/**
 * The file ports of one backup snapshot on the device. Call it when the backup starts.
 *
 * `rename` and `remove` use the atomic rename and the file check of the database start
 * (`expo-database-files.ts`, with the limits documented there); the adapter first checks with
 * `lstat` that `remove` deletes a regular file, never through a link. The delete itself is the native
 * `unlink`, which fails for a folder that takes the place of the file (#577).
 *
 * @param documentDirectory the app's document directory as a plain absolute path, as the backup
 *   computes it for the working copy (`fileUriToPath(Paths.document.uri)`).
 */
export function createExpoBackupSnapshotFiles(documentDirectory: string): BackupSnapshotFiles {
  const databaseFiles = createExpoDatabaseFiles((path) => loadStoredFileStat().unlink(path));
  return createBackupSnapshotFiles({
    documentDirectory,
    loadFileStat: loadStoredFileStat,
    availableDiskSpace: () => Paths.availableDiskSpace,
    copyFiles: {
      rename: (from, to) => databaseFiles.rename(from, to),
      remove: (path) => databaseFiles.remove(path),
    },
  });
}
