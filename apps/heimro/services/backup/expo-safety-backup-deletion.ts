/**
 * Wiring: the backup screen's delete of a safety backup on the device (`safety-backup-deletion.ts`, #514)
 * over the app's data lock, the database slot and the link-safe file adapter. Importing this file loads no
 * native module of ours; the first call does.
 */
import { loadStoredFileStat } from '../../modules/stored-file-stat';
import { heldDatabase } from '../database/live-database-slot';
import { reportBackupInDevelopment, type CancelSignal } from './backup-service';
import { appDataLock } from './data-lock';
import { isLiveDataOpen, keptLiveManualBackups } from './expo-kept-manual-backups';
import { createExpoLeftoverFiles } from './expo-leftover-files';
import { liveSafetyBackups } from './expo-safety-backup-list';
import {
  deleteSafetyBackup,
  type SafetyBackupDeletion,
  type UnreadableZip,
} from './safety-backup-deletion';
import { safetyConfirmationStillHolds, type SafetyDeletionFacts } from './safety-deletion-facts';
import { createNobleSha256 } from './sha256';
import { checkIsStuck, unlessStuck, type CheckStuck } from './stuck-check';

/** One delete the user confirmed. */
export interface SafetyBackupDeleteRequest {
  /** What the confirmation said; it names the entry to delete. */
  readonly facts: SafetyDeletionFacts;
  /**
   * The `zip` of an earlier `confirm-unreadable`, only once the user confirmed that delete in a question of
   * its own.
   */
  readonly confirmedUnreadable?: UnreadableZip;
  /** Calls the delete off while it has not begun. */
  readonly signal: CancelSignal;
}

/** How it ended, see `SafetyBackupDeletion`. */
export type LiveSafetyBackupDeletion = SafetyBackupDeletion | CheckStuck;

/**
 * Deletes the safety backup of `facts`, see `deleteSafetyBackup`. Once it has the lock, it reads both lists
 * again and deletes nothing if `facts` are no longer true.
 */
export async function deleteLiveSafetyBackup({
  facts,
  confirmedUnreadable,
  signal,
}: SafetyBackupDeleteRequest): Promise<LiveSafetyBackupDeletion> {
  return unlessStuck(async () =>
    deleteSafetyBackup({
      lock: appDataLock(),
      heldStart: () => heldDatabase(),
      files: createExpoLeftoverFiles(loadStoredFileStat),
      fileStat: loadStoredFileStat(),
      createSha256: createNobleSha256,
      report: reportBackupInDevelopment,
      shown: facts.entry,
      confirmedUnreadable,
      confirmation: {
        stillHolds: async () => {
          const safety = await liveSafetyBackups();
          // The facts do not depend on missing files.
          const kept = await keptLiveManualBackups('no-search');
          return safetyConfirmationStillHolds(facts, {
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
