/**
 * Wiring: the backup screen's delete of a data folder set aside on the device
 * (`data-folder-aside-deletion.ts`) over the app's data lock, the database slot and the native file calls.
 * No screen calls it yet (#515). Importing this file loads no native module of ours; the first call does.
 */
import { Paths } from 'expo-file-system';

import { loadStoredFileStat } from '../../modules/stored-file-stat';
import { heldDatabase } from '../database/live-database-slot';
import { fileUriToPath } from '../database/paths';
import { reportBackupInDevelopment } from './backup-service';
import {
  deleteDataFolderAside,
  type DataFolderAsideDeletion,
  type ShownDataFolder,
} from './data-folder-aside-deletion';
import { appDataLock } from './data-lock';
import { createExpoFolderWithLinksRemoval } from './expo-folder-with-links-removal';

/**
 * Deletes the data folder `shown`, see `deleteDataFolderAside`. Pass `confirmedWithoutData` only after
 * `confirm-without-data` and a confirmation of its own.
 */
export async function deleteLiveDataFolderAside(
  shown: ShownDataFolder,
  confirmedWithoutData?: boolean,
): Promise<DataFolderAsideDeletion> {
  return deleteDataFolderAside({
    lock: appDataLock(),
    heldStart: () => heldDatabase(),
    tree: loadStoredFileStat(),
    documentDirectory: fileUriToPath(Paths.document.uri),
    removeFolder: createExpoFolderWithLinksRemoval(loadStoredFileStat),
    report: reportBackupInDevelopment,
    shown,
    confirmedWithoutData,
  });
}
