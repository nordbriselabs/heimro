/**
 * Wiring: the backup screen's delete of a safety backup on the device (`safety-backup-deletion.ts`)
 * over the app's data lock, the database slot and the link-safe file adapter. No screen calls it yet
 * (#514). Importing this file loads no native module of ours; the first call does.
 */
import { loadStoredFileStat } from '../../modules/stored-file-stat';
import { heldDatabase } from '../database/live-database-slot';
import { reportBackupInDevelopment } from './backup-service';
import { appDataLock } from './data-lock';
import { createExpoLeftoverFiles } from './expo-leftover-files';
import {
  deleteSafetyBackup,
  type SafetyBackupDeletion,
  type ShownSafetyBackup,
  type UnreadableZip,
} from './safety-backup-deletion';
import { createNobleSha256 } from './sha256';

/**
 * Deletes the safety backup `shown`, see `deleteSafetyBackup`. Pass `confirmedUnreadable` only after
 * `confirm-unreadable` and a confirmation of its own.
 */
export async function deleteLiveSafetyBackup(
  shown: ShownSafetyBackup,
  confirmedUnreadable?: UnreadableZip,
): Promise<SafetyBackupDeletion> {
  return deleteSafetyBackup({
    lock: appDataLock(),
    heldStart: () => heldDatabase(),
    files: createExpoLeftoverFiles(loadStoredFileStat),
    fileStat: loadStoredFileStat(),
    createSha256: createNobleSha256,
    report: reportBackupInDevelopment,
    shown,
    confirmedUnreadable,
  });
}
