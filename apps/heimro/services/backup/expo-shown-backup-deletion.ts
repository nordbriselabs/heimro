/**
 * Wiring: the backup screen's delete of a manual backup on the device (`shown-backup-deletion.ts`)
 * over the app's data lock, the database slot and the link-safe file adapter. Importing this file loads
 * no native module of ours; the first file call does.
 */
import { loadStoredFileStat } from '../../modules/stored-file-stat';
import { heldDatabase } from '../database/live-database-slot';
import { reportBackupInDevelopment, type CancelSignal } from './backup-service';
import { appDataLock } from './data-lock';
import { deletionFactsOf, factsStillHold, type DeletionFacts } from './deletion-facts';
import { isLiveDataOpen, keptLiveManualBackups } from './expo-kept-manual-backups';
import { createExpoLeftoverFiles } from './expo-leftover-files';
import {
  deleteFurtherCopy,
  deleteShownBackup,
  type ManualBackupDeletion,
  type ShownManualBackups,
} from './shown-backup-deletion';
import { checkIsStuck, toldIfStuck } from './stuck-check';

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
export type LiveBackupDeletion =
  | ManualBackupDeletion
  /**
   * A backup or restore hangs and holds the data lock until the app is closed (`stuck-check.ts`): nothing
   * was erased, and nothing will be, even if the lock came free.
   */
  | { readonly status: 'check-stuck' };

/**
 * Deletes the backup or further copy of `facts`, see `deleteShownBackup` and `deleteFurtherCopy`. Once it
 * has the lock, it reads the list again and erases nothing if `facts` are no longer true.
 */
export async function deleteLiveManualBackup({
  facts,
  shown,
  signal,
}: BackupDeleteRequest): Promise<LiveBackupDeletion> {
  if (checkIsStuck()) return { status: 'check-stuck' };
  const { takenAt } = facts;
  const options = {
    lock: appDataLock(),
    heldStart: () => heldDatabase(),
    files: createExpoLeftoverFiles(loadStoredFileStat),
    report: reportBackupInDevelopment,
    takenAt,
    confirmation: {
      stillHolds: async () => {
        const kept = await keptLiveManualBackups();
        const isDataOpen = isLiveDataOpen();
        return factsStillHold(facts, deletionFactsOf(kept, takenAt, { isDataOpen }));
      },
      isCancelled: () => signal.aborted || checkIsStuck(),
    },
  };
  const run = (): Promise<ManualBackupDeletion> =>
    facts.kind === 'backup' ? deleteShownBackup({ ...options, shown }) : deleteFurtherCopy(options);
  return new Promise((resolve, reject) => {
    toldIfStuck(() => resolve({ status: 'check-stuck' }), run).then(resolve, reject);
  });
}
