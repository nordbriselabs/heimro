/**
 * The safety backups below a failed backup (ADR-0012 §9, ADR-0044): what they are, a button for each,
 * and how copying and sharing went.
 */
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';

import { format } from '../../i18n/format';
import type { KeptSafetyBackup, SafetyBackup } from '../../services/backup/safety-backup-copy';
import { megabytesRoundedUp } from '../../services/storage-megabytes';
import { ActionButton } from '../ui/action-button';
import { useAnnouncement } from '../ui/save-failure';
import { announcementOf, MessageBox, type Message } from './message-box';
import { momentOf } from './moment';
import type { SafetyBackupCopyOnDevice, SafetyBackupProgress } from './use-safety-backup';

/** Props of `SafetyBackupSection`. */
export interface SafetyBackupSectionProps {
  /** The safety backups to offer; nothing is shown without one. */
  readonly backups: readonly SafetyBackup[];
  readonly progress: SafetyBackupProgress;
  readonly disabled: boolean;
  readonly onShare: (backup: SafetyBackup) => void;
  /** Opens the storage settings, or null where nothing can. */
  readonly manageStorage: (() => void) | null;
}

export function SafetyBackupSection(props: SafetyBackupSectionProps) {
  const { backups, progress, disabled, onShare, manageStorage } = props;
  const { t } = useTranslation();
  const message = messageOf(progress, manageStorage, t);
  useAnnouncement(progress, announcementOf(message));
  if (backups.length === 0) return null;

  return (
    <View style={styles.section}>
      <Text>{t('backup.safety.intro')}</Text>
      {backups.some(isKept) ? <Text>{t('backup.safety.keptDate')}</Text> : null}
      {progress.kind === 'copying' ? (
        <>
          <ActivityIndicator accessible={false} />
          <Text accessibilityLiveRegion="polite">{t('backup.safety.copying')}</Text>
        </>
      ) : null}
      {message === null ? null : <MessageBox message={message} />}
      {backups.map((backup) => (
        <ActionButton
          key={isKept(backup) ? backup.keptAt : backup}
          label={shareLabelOf(backup, backups, t)}
          onPress={() => onShare(backup)}
          disabled={disabled}
        />
      ))}
    </View>
  );
}

function isKept(backup: SafetyBackup): backup is KeptSafetyBackup {
  return typeof backup === 'object';
}

/**
 * The label of the button for `backup`. Those set aside show when that was. One cleanup can set two
 * aside at once, so those of the same minute are numbered, in the order of `backups`.
 */
function shareLabelOf(
  backup: SafetyBackup,
  backups: readonly SafetyBackup[],
  t: TFunction,
): string {
  if (backup === 'safety') return t('backup.safety.share');
  if (backup === 'pending') return t('backup.safety.sharePending');
  const moment = momentOf(backup.keptAt, t);
  const sameMoment = backups.filter(isKept).filter(({ keptAt }) => momentOf(keptAt, t) === moment);
  if (sameMoment.length === 1) return t('backup.safety.shareKept', { moment });
  const number = format.number(sameMoment.indexOf(backup) + 1);
  return t('backup.safety.shareKeptNumbered', { moment, number });
}

/**
 * After sharing: stay until the file arrived, since leaving deletes it. Shown as long as the copy is
 * there, also while a new backup runs and after it.
 */
export function SafetyBackupWaitNote({ copy }: { readonly copy: SafetyBackupCopyOnDevice | null }) {
  const { t } = useTranslation();
  const text = copy?.shared === true ? t('backup.safety.shared') : null;
  useAnnouncement(copy, text);
  if (text === null) return null;
  return <MessageBox message={{ tone: 'plain', title: null, lines: [text], buttons: [] }} />;
}

function messageOf(
  progress: SafetyBackupProgress,
  manageStorage: (() => void) | null,
  t: TFunction,
): Message | null {
  switch (progress.kind) {
    case 'none':
    case 'copying':
    case 'sharing':
      return null;
    case 'not-shared':
      return failedMessage(t('backup.safety.failed.notShared'), t);
    case 'not-copied': {
      const { failure } = progress;
      if (failure.code === 'copy-failed') return failedMessage(t('backup.safety.failed.error'), t);
      const megabytes = format.number(megabytesRoundedUp(failure.bytesNeeded));
      const message = failedMessage(t('backup.safety.failed.storageFull', { megabytes }), t);
      if (manageStorage === null) return message;
      // Only this button, never one to delete a backup: it may be the only copy (ADR-0044).
      const label = t('backup.manageStorage');
      return { ...message, buttons: [{ key: 'manage-storage', label, onPress: manageStorage }] };
    }
  }
}

function failedMessage(line: string, t: TFunction): Message {
  return { tone: 'error', title: t('backup.safety.failed.title'), lines: [line], buttons: [] };
}

const styles = StyleSheet.create({ section: { gap: 12 } });
