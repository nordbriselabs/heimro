/**
 * Wiring: the backup screen's delete of a data folder set aside on the device
 * (`data-folder-aside-deletion.ts`, #515) over the app's data lock, the database slot and the native file
 * calls. It starts no leftover cleanup. Importing this file loads no native module of ours; the first call
 * does.
 */
import { Paths } from 'expo-file-system';

import { loadStoredFileStat } from '../../modules/stored-file-stat';
import { heldDatabase } from '../database/live-database-slot';
import { fileUriToPath } from '../database/paths';
import { reportBackupInDevelopment, type CancelSignal } from './backup-service';
import { deleteDataFolderAside, type DataFolderAsideDeletion } from './data-folder-aside-deletion';
import {
  dataFolderConfirmationStillHolds,
  type DataFolderDeletionFacts,
} from './data-folder-deletion-facts';
import { appDataLock } from './data-lock';
import { liveNamedDataFolders } from './expo-data-folders-aside';
import { createExpoFolderWithLinksRemoval } from './expo-folder-with-links-removal';
import { isLiveDataOpen, keptLiveManualBackups } from './expo-kept-manual-backups';
import { liveSafetyBackups } from './expo-safety-backup-list';
import { checkIsStuck, unlessStuck, type CheckStuck } from './stuck-check';

/** One delete the user confirmed. */
export interface DataFolderDeleteRequest {
  /** What the confirmation said; it names the folder to delete. */
  readonly facts: DataFolderDeletionFacts;
  /**
   * Only after `confirm-without-data` for this very `facts`, once the user confirmed that delete in a
   * question of its own.
   */
  readonly confirmedWithoutData?: true;
  /** Calls the delete off while it has not begun. */
  readonly signal: CancelSignal;
}

/** How it ended, see `DataFolderAsideDeletion`. */
export type LiveDataFolderDeletion = DataFolderAsideDeletion | CheckStuck;

/**
 * Deletes the data folder of `facts`, see `deleteDataFolderAside`. Once it has the lock, it reads all three
 * lists again and deletes nothing if `facts` are no longer true.
 */
export async function deleteLiveDataFolderAside({
  facts,
  confirmedWithoutData,
  signal,
}: DataFolderDeleteRequest): Promise<LiveDataFolderDeletion> {
  return unlessStuck(async () =>
    deleteDataFolderAside({
      lock: appDataLock(),
      heldStart: () => heldDatabase(),
      tree: loadStoredFileStat(),
      documentDirectory: fileUriToPath(Paths.document.uri),
      removeFolder: createExpoFolderWithLinksRemoval(loadStoredFileStat),
      report: reportBackupInDevelopment,
      shown: facts.folder,
      confirmedWithoutData,
      confirmation: {
        stillHolds: async () => {
          const safety = await liveSafetyBackups();
          // The facts do not depend on missing files.
          const kept = await keptLiveManualBackups('no-search');
          return dataFolderConfirmationStillHolds(facts, {
            folders: liveNamedDataFolders(),
            safety,
            kept,
            isDataOpen: isLiveDataOpen(),
          });
        },
        isCancelled: () => signal.aborted || checkIsStuck(),
      },
    }),
  );
}
