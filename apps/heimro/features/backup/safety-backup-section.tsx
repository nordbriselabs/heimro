/**
 * The safety backups with the ways out below a failed backup or start (ADR-0012 §9, ADR-0044), and where no
 * backup is possible (#702): a button to share each, never one to delete. The list below them
 * (`safety-backups-section.tsx`, #514) shares every other one, so here is only that of a restore that has not
 * ended, and what the list cannot read right now. Also how copying and sharing one went, for both places.
 */
import type { TFunction } from 'i18next';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';

import { format } from '../../i18n/format';
import type { SafetyBackup } from '../../services/backup/safety-backup-copy';
import { megabytesRoundedUp } from '../../services/storage-megabytes';
import { ActionButton } from '../ui/action-button';
import { useAnnouncement } from '../ui/save-failure';
import { announcementOf, MessageBox, type Message } from './message-box';
import { momentOf } from './moment';
import type { FoundSafetyBackup } from './use-backup';
import type { SafetyBackupCopyOnDevice, SafetyBackupProgress } from './use-safety-backup';

/** Props of `SafetyBackupSection`. */
export interface SafetyBackupSectionProps {
  /** The safety backups to offer; nothing is shown without one. */
  readonly backups: readonly FoundSafetyBackup[];
  /** Whether the list below says what a safety backup is, so this does not say it again. */
  readonly listHasIntro: boolean;
  readonly disabled: boolean;
  readonly onShare: (backup: SafetyBackup) => void;
  /** How sharing one of these went, or null. */
  readonly shareStatus: ReactNode;
}

export function SafetyBackupSection(props: SafetyBackupSectionProps) {
  const { backups, listHasIntro, disabled, onShare, shareStatus } = props;
  const { t } = useTranslation();
  if (backups.length === 0) return null;

  return (
    <View style={styles.section}>
      {listHasIntro ? null : <Text>{t('backup.safety.intro')}</Text>}
      {backups.some(({ setAsideAt }) => setAsideAt !== null) ? (
        <Text>{t('backup.safety.keptDate')}</Text>
      ) : null}
      {shareStatus}
      {backups.map((found) => (
        <ActionButton
          key={typeof found.backup === 'object' ? found.backup.keptAt : found.backup}
          label={shareLabelOf(found, backups, t)}
          onPress={() => onShare(found.backup)}
          disabled={disabled}
        />
      ))}
    </View>
  );
}

/**
 * The label of the button for `found`. Those set aside show when that was, if it is known. One cleanup can
 * set two aside at once, so those of the same minute are numbered, in the order of `backups`, and so are
 * those without a date.
 */
function shareLabelOf(
  found: FoundSafetyBackup,
  backups: readonly FoundSafetyBackup[],
  t: TFunction,
): string {
  if (found.backup === 'safety') return t('backup.safety.share');
  if (found.backup === 'pending') return t('backup.safety.sharePending');
  const momentOfKept = ({ setAsideAt }: FoundSafetyBackup): string | null =>
    setAsideAt === null ? null : momentOf(setAsideAt, t);
  const moment = momentOfKept(found);
  const sameMoment = backups.filter(
    (other) => typeof other.backup === 'object' && momentOfKept(other) === moment,
  );
  if (sameMoment.length === 1) {
    return moment === null
      ? t('backup.safety.shareKeptUnknown')
      : t('backup.safety.shareKept', { moment });
  }
  const number = format.number(sameMoment.indexOf(found) + 1);
  return moment === null
    ? t('backup.safety.shareKeptUnknownNumbered', { number })
    : t('backup.safety.shareKeptNumbered', { moment, number });
}

/** Props of `SafetyShareStatus`. */
export interface SafetyShareStatusProps {
  readonly progress: SafetyBackupProgress;
  readonly copy: SafetyBackupCopyOnDevice | null;
  /** Opens the storage settings, or null where nothing can. */
  readonly manageStorage: (() => void) | null;
}

/** Whether `SafetyShareStatus` has something to show. */
export function hasShareStatus({
  progress,
  copy,
}: Pick<SafetyShareStatusProps, 'progress' | 'copy'>): boolean {
  return progress.kind !== 'none' || copy?.shared === true;
}

/**
 * How copying and sharing the last safety backup goes, or why it failed. After sharing: stay until the file
 * arrived, since leaving deletes it. That shows as long as the copy is there, also while a new backup runs
 * and after it.
 */
export function SafetyShareStatus({ progress, copy, manageStorage }: SafetyShareStatusProps) {
  const { t } = useTranslation();
  const message = messageOf(progress, manageStorage, t);
  const shared = copy?.shared === true ? t('backup.safety.shared') : null;
  useAnnouncement(progress, announcementOf(message));
  useAnnouncement(copy, shared);
  return (
    <>
      {progress.kind === 'copying' ? (
        <>
          <ActivityIndicator accessible={false} />
          <Text accessibilityLiveRegion="polite">{t('backup.safety.copying')}</Text>
        </>
      ) : null}
      {message === null ? null : <MessageBox message={message} />}
      {shared === null ? null : (
        <MessageBox message={{ tone: 'plain', title: null, lines: [shared], buttons: [] }} />
      )}
    </>
  );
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
      if (failure.code === 'not-as-shown') {
        return failedMessage(t('backup.safety.failed.notAsShown'), t);
      }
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
