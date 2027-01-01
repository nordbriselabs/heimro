/** What the backup screen calls a backup of its lists in the question before its restore (#723). */
import type { TFunction } from 'i18next';

import { isKnownMoment } from '../../i18n/format';
import type { ListedBackup } from '../../services/backup/listed-backup';
import type { SafetyBackupList } from '../../services/backup/safety-backup-list';
import { isSameBackup } from '../../services/backup/safety-deletion-facts';
import { nameOfEntry } from './deletion-texts';
import { namesOfSafetyBackups } from './safety-deletion-texts';

/**
 * The name of `listed` as its list shows it. A safety backup gets its number from `safety`; without one if it
 * is not in there, for example because the list could not be read again.
 */
export function nameOfListedBackup(
  listed: ListedBackup,
  safety: SafetyBackupList,
  t: TFunction,
): string {
  if (listed.kind === 'manual') {
    const { takenAt } = listed;
    return isKnownMoment(takenAt)
      ? nameOfEntry({ kind: 'backup', takenAt }, t)
      : t('backup.kept.takenAtUnknown');
  }
  const { entry } = listed;
  const entries = safety.status === 'read' ? safety.entries : [];
  const index = entries.findIndex(({ backup }) => isSameBackup(backup, entry.backup));
  const names = namesOfSafetyBackups(index === -1 ? [entry] : entries, t);
  return names[Math.max(index, 0)] ?? '';
}
