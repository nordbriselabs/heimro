/**
 * Wiring: the backup screen's delete of a manual backup on the device (`shown-backup-deletion.ts`)
 * over the app's data lock, the database slot and the link-safe file adapter. Importing this file loads
 * no native module of ours; the first file call does.
 */
import { loadStoredFileStat } from '../../modules/stored-file-stat';
import { heldDatabase } from '../database/live-database-slot';
import { reportBackupInDevelopment, type CancelSignal } from './backup-service';
import { appDataLock } from './data-lock';
import { confirmationStillHolds, type DeletionFacts } from './deletion-facts';
import { isLiveDataOpen, keptLiveManualBackups } from './expo-kept-manual-backups';
import { createExpoLeftoverFiles } from './expo-leftover-files';
import {
  deleteFurtherCopy,
  deleteShownBackup,
  type ManualBackupDeletion,
  type ShownManualBackups,
} from './shown-backup-deletion';
import { checkIsStuck, unlessStuck, type CheckStuck } from './stuck-check';

/** One delete the user confirmed. */
export interface BackupDeleteRequest {
  /** What the confirmation said; it names the entry to delete. */
  readonly facts: DeletionFacts;
  /** What the screen shows. */
  readonly shown: ShownManualBackups;
  /** Calls the delete off while it has not begun. */
  readonly signal: CancelSignal;
}

/** How it ended, see `ManualBackupDeletion`. */
export type LiveBackupDeletion = ManualBackupDeletion | CheckStuck;

/**
 * Deletes the backup or further copy of `facts`, see `deleteShownBackup` and `deleteFurtherCopy`. Once it
 * has the lock, it reads the list again and erases nothing if `facts` are no longer true.
 */
export async function deleteLiveManualBackup({
  facts,
  shown,
  signal,
}: BackupDeleteRequest): Promise<LiveBackupDeletion> {
  return unlessStuck(async () => {
    const isCancelled = (): boolean => signal.aborted || checkIsStuck();
    // The search for missing files can only add the warning of them, so it is left out if the question had
    // that one, or that of the last copy of everything in its place. Otherwise it ends once the delete is
    // called off, which frees the lock (#698).
    const search: CancelSignal | 'no-search' = facts.mayHoldMissingFiles
      ? 'no-search'
      : {
          get aborted() {
            return isCancelled();
          },
        };
    const options = {
      lock: appDataLock(),
      heldStart: () => heldDatabase(),
      files: createExpoLeftoverFiles(loadStoredFileStat),
      report: reportBackupInDevelopment,
      takenAt: facts.takenAt,
      confirmation: {
        stillHolds: async () => {
          const kept = await keptLiveManualBackups(search);
          return confirmationStillHolds(facts, kept, { isDataOpen: isLiveDataOpen() });
        },
        isCancelled,
      },
    };
    return facts.kind === 'backup'
      ? deleteShownBackup({ ...options, shown })
      : deleteFurtherCopy(options);
  });
}
