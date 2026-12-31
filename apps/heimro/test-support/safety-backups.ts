/** Results of `readSafetyBackups` for tests of the backup screen. Synthetic data only. */
import type { SafetyBackup } from '../services/backup/safety-backup-copy';
import type { SafetyBackupEntry, SafetyBackupList } from '../services/backup/safety-backup-list';

/** What a test sets of an entry; the rest is an intact ZIP whose manifest gives no date. */
export type SafetyBackupInput = Partial<SafetyBackupEntry> & Pick<SafetyBackupEntry, 'backup'>;

/** The entry as the real list would show it. */
export function safetyEntryOf({ backup, ...rest }: SafetyBackupInput): SafetyBackupEntry {
  return {
    backup,
    date: backup === 'safety' ? null : { kind: 'set-aside', at: backup.keptAt },
    canShareAndRestore: true,
    sizeInBytes: 12_300_000,
    fingerprint: backup === 'safety' ? 'safety' : `kept ${backup.keptAt}`,
    ...rest,
  };
}

/** A readable `backups/safety/` with `entries`, in the order given. */
export function safetyBackupsOf(entries: readonly SafetyBackupInput[]): SafetyBackupList {
  return { status: 'read', entries: entries.map(safetyEntryOf) };
}

/** The list for the intact ZIPs `found`; like the real one without `pending`. */
export function safetyListOf(found: readonly SafetyBackup[]): SafetyBackupList {
  return safetyBackupsOf(found.flatMap((backup) => (backup === 'pending' ? [] : [{ backup }])));
}
