/**
 * Wiring: the safety backups on the device for the backup screen (#514), over the link-safe file adapter.
 * It only reads, takes no lock and needs no open database.
 */
import { reportBackupInDevelopment } from './backup-service';
import { createExpoManualBackupFiles } from './expo-backup-steps';
import { readSafetyBackups, type SafetyBackupList } from './safety-backup-list';
import { createNobleSha256 } from './sha256';

/** `safety.zip` and every `kept-<ms>.zip` on the device, never `pending.zip`; see `readSafetyBackups`. */
export async function liveSafetyBackups(): Promise<SafetyBackupList> {
  return readSafetyBackups({
    files: createExpoManualBackupFiles(),
    createSha256: createNobleSha256,
    now: () => Date.now(),
    report: reportBackupInDevelopment,
  });
}
