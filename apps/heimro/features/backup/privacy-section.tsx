/**
 * The privacy text at the end of the backup screen (#292, ADR-0012 §11, ADR-0034 §4, ADR-0054): what is in a
 * backup and who can read it, what the device backup of the system holds (ADR-0010, ADR-0039), how many
 * copies are on the device now and how long they stay, and what holds for support data. The numbers are those
 * of the lists above it, so the user finds and deletes there what is counted here. What no list shows is
 * named without a number.
 */
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { StyleSheet, Text, View } from 'react-native';

import type { DataFoldersAside } from '../../services/backup/data-folders-aside';
import type { KeptManualBackups } from '../../services/backup/kept-manual-backups';
import type { SafetyBackupList } from '../../services/backup/safety-backup-list';
import { colors, fontSize, spacing } from '../ui/theme';

/** Props of `PrivacySection`: the lists of the screen, each null before it was read. */
export interface PrivacySectionProps {
  readonly kept: KeptManualBackups | null;
  readonly safety: SafetyBackupList | null;
  readonly folders: DataFoldersAside | null;
}

export function PrivacySection(props: PrivacySectionProps) {
  const { t } = useTranslation();
  return (
    <View style={styles.section}>
      <Text accessibilityRole="header" style={styles.heading}>
        {t('backup.privacy.title')}
      </Text>
      <Text>{t('backup.privacy.content')}</Text>
      <Text>{t('backup.privacy.leaves')}</Text>
      <Text>{t('backup.privacy.deviceBackupIos')}</Text>
      <Text>{t('backup.privacy.deviceBackupAndroid')}</Text>
      {onDeviceLines(props, t).map((line) => (
        <Text key={line}>{line}</Text>
      ))}
      <Text>{t('backup.privacy.stays')}</Text>
      <Text>{t('backup.privacy.notCounted')}</Text>
      <Text>{t('backup.privacy.updateCopies')}</Text>
      <Text>{t('backup.privacy.holdsDeleted')}</Text>
      <Text>{t('backup.privacy.support')}</Text>
    </View>
  );
}

/** How many copies the lists show. No number before all were read, and never "none" if one may be hidden. */
function onDeviceLines(
  { kept, safety, folders }: PrivacySectionProps,
  t: TFunction,
): readonly string[] {
  if (kept === null || safety === null || folders === null) return [t('backup.privacy.reading')];
  const backups = kept.status === 'read' ? kept.backups.length : 0;
  const furtherCopies = kept.status === 'read' ? kept.furtherCopies.length : 0;
  const safetyBackups = safety.status === 'read' ? safety.entries.length : 0;
  const setAside = folders.status === 'read' ? folders.folders : [];
  const unused = setAside.filter(({ content }) => content === 'unused-backup').length;
  const data = setAside.length - unused;
  const counts = [
    ...(backups > 0 ? [t('backup.privacy.manual', { count: backups })] : []),
    ...(furtherCopies > 0 ? [t('backup.privacy.furtherCopies', { count: furtherCopies })] : []),
    ...(safetyBackups > 0 ? [t('backup.privacy.safety', { count: safetyBackups })] : []),
    ...(data > 0 ? [t('backup.privacy.data', { count: data })] : []),
    ...(unused > 0 ? [t('backup.privacy.unused', { count: unused })] : []),
  ];
  const mayHideCopies =
    kept.status !== 'read' ||
    kept.mayHideCopies ||
    safety.status !== 'read' ||
    folders.status !== 'read';
  if (counts.length === 0 && !mayHideCopies) return [t('backup.privacy.none')];
  return [
    ...(counts.length === 0 ? [] : [t('backup.privacy.onDevice'), ...counts]),
    ...(mayHideCopies ? [t('backup.privacy.hidden')] : []),
  ];
}

const styles = StyleSheet.create({
  section: { gap: spacing.inset },
  heading: { fontSize: fontSize.section, fontWeight: 'bold', color: colors.text },
});
