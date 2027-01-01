/**
 * The list of the safety backups on the backup screen (#514, ADR-0012 §6, ADR-0055 §4): `safety.zip` and
 * every `kept-<ms>.zip` with date, size, "Teilen", "Wiederherstellen" (#517) and "Löschen", in every state of
 * the screen in which each is possible. The one of a restore that has not ended is never here (`safety-backup-section.tsx`). Without any, nothing is shown; if
 * they could not be read, it says so and never that there are none. While a backup or restore hangs, it says
 * what helps instead of offering "Teilen" (#709).
 */
import type { TFunction } from 'i18next';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, Text, View } from 'react-native';

import type { ListedBackup } from '../../services/backup/listed-backup';
import type { SafetyBackupEntry, SafetyBackupList } from '../../services/backup/safety-backup-list';
import { ActionButton } from '../ui/action-button';
import { useAnnouncement } from '../ui/save-failure';
import { colors, fontSize, spacing } from '../ui/theme';
import { askToDeleteSafety } from './ask-to-delete';
import { announcementOf, MessageBox, type Message } from './message-box';
import { namesOfSafetyBackups, safetyDeletionMessage } from './safety-deletion-texts';
import { sizeText } from './size-text';
import type { DeviceList } from './use-device-list';
import type { KeptBackupsState } from './use-kept-backups';
import type { SafetyDeletion } from './use-safety-deletion';

/** Props of `SafetyBackupsSection`. */
export interface SafetyBackupsSectionProps {
  readonly state: DeviceList<SafetyBackupList>;
  /** The other list of the screen: the question before a delete counts what stays of it. */
  readonly keptBackups: Pick<KeptBackupsState, 'kept' | 'isDataOpen' | 'canRetry'>;
  readonly deletion: SafetyDeletion;
  /** Whether a backup or restore hangs: the copy for a share would wait for it for good. */
  readonly isStuck: boolean;
  /** Whether nothing can be shared or deleted right now. */
  readonly disabled: boolean;
  readonly onShare: (entry: SafetyBackupEntry) => void;
  /** Asks and restores one of them, or null where "Backup wiederherstellen" is not there either. */
  readonly onRestore: ((listed: ListedBackup) => void) | null;
  /** How sharing one of this list went, or null. */
  readonly shareStatus: ReactNode;
}

export function SafetyBackupsSection(props: SafetyBackupsSectionProps) {
  const { state, keptBackups, deletion, isStuck, disabled, onShare, onRestore } = props;
  const { shareStatus } = props;
  const { t } = useTranslation();
  const { result: list } = state;
  const entries = list?.status === 'read' ? list.entries : [];
  const names = namesOfSafetyBackups(entries, t);
  const unreadable = list?.status === 'unreadable' ? unreadableMessage(state, t) : null;
  // What stays is not known before the other list was read, nor while one of the two is read again (#719).
  const canDelete = keptBackups.kept !== null && keptBackups.canRetry && state.canRetry;
  const canRetry = canDelete && !disabled;
  const deletionResult = safetyDeletionMessage(
    deletion.view,
    { list, canRetry, repeat: deletion.repeat },
    t,
  );
  const isDeleting = deletion.view.kind === 'deleting';
  useAnnouncement(list, announcementOf(unreadable));
  useAnnouncement(deletion.view, announcementOf(deletionResult));

  const askToDelete = (entry: SafetyBackupEntry, name: string): void =>
    askToDeleteSafety({ safety: list, ...keptBackups }, entry, { name, deletion });

  if (
    entries.length === 0 &&
    unreadable === null &&
    deletionResult === null &&
    !isDeleting &&
    shareStatus === null
  ) {
    return null;
  }
  return (
    <View style={styles.section}>
      <Text accessibilityRole="header" style={styles.heading}>
        {t('backup.safety.list.title')}
      </Text>
      {isDeleting ? (
        <Text accessibilityLiveRegion="polite">{t('backup.delete.waiting')}</Text>
      ) : null}
      {deletionResult === null ? null : <MessageBox message={deletionResult} />}
      {unreadable === null ? null : <MessageBox message={unreadable} />}
      {entries.length === 0 ? null : <Text>{t('backup.safety.intro')}</Text>}
      {isStuck && entries.some(({ canShareAndRestore }) => canShareAndRestore) ? (
        // Not announced: the message at the top of the screen is.
        <Text>{t('backup.safety.list.checkStuck')}</Text>
      ) : null}
      {shareStatus}
      {entries.map((entry, index) => (
        <SafetyBackupItem
          key={entry.backup === 'safety' ? entry.backup : entry.backup.keptAt}
          entry={entry}
          name={names[index] ?? ''}
          disabled={disabled}
          canDelete={canDelete}
          onReadAgain={state.canRetry ? state.retry : null}
          onShare={isStuck ? null : onShare}
          // While the list is read again, the old one can name a backup that is gone.
          canRestore={state.canRetry}
          onRestore={onRestore}
          onDelete={askToDelete}
        />
      ))}
    </View>
  );
}

interface SafetyBackupItemProps {
  readonly entry: SafetyBackupEntry;
  readonly name: string;
  readonly disabled: boolean;
  readonly canDelete: boolean;
  /** Reads the list again, or null while it cannot. */
  readonly onReadAgain: (() => void) | null;
  /** Shares it, or null while none can be shared. */
  readonly onShare: ((entry: SafetyBackupEntry) => void) | null;
  readonly canRestore: boolean;
  readonly onRestore: SafetyBackupsSectionProps['onRestore'];
  readonly onDelete: (entry: SafetyBackupEntry, name: string) => void;
}

function SafetyBackupItem(props: SafetyBackupItemProps) {
  const { entry, name, disabled, canDelete, canRestore } = props;
  const { onReadAgain, onShare, onRestore, onDelete } = props;
  const { t } = useTranslation();
  const { date, sizeInBytes, canShareAndRestore, fingerprint } = entry;
  const isReadable = fingerprint !== null;
  return (
    <View style={styles.entry}>
      <Text style={styles.name}>{name}</Text>
      <Text style={styles.detail}>{sizeText(sizeInBytes, t)}</Text>
      {date?.kind === 'set-aside' ? (
        <Text style={styles.detail}>{t('backup.safety.list.setAsideNote')}</Text>
      ) : null}
      {isReadable && !canShareAndRestore ? (
        <Text style={styles.detail}>{t('backup.safety.list.unusable')}</Text>
      ) : null}
      {isReadable ? null : (
        <>
          <Text style={styles.detail}>{t('backup.safety.list.notReadable')}</Text>
          <ActionButton
            kind="secondary"
            label={t('backup.kept.retry')}
            accessibilityLabel={t('backup.safety.list.readAgainLabel', { name })}
            onPress={() => onReadAgain?.()}
            disabled={disabled || onReadAgain === null}
          />
        </>
      )}
      {canShareAndRestore && onShare !== null ? (
        <ActionButton
          kind="secondary"
          label={t('backup.kept.share')}
          accessibilityLabel={t('backup.safety.list.shareLabel', { name })}
          onPress={() => onShare(entry)}
          disabled={disabled}
        />
      ) : null}
      {canShareAndRestore && onRestore !== null ? (
        <ActionButton
          kind="secondary"
          label={t('backup.restore.listed')}
          accessibilityLabel={t('backup.restore.listedLabel', { name })}
          onPress={() => onRestore({ kind: 'safety', entry })}
          disabled={disabled || !canRestore}
        />
      ) : null}
      <ActionButton
        kind="destructive"
        label={t('backup.delete.action')}
        accessibilityLabel={t('backup.delete.label', { name })}
        onPress={() => onDelete(entry, name)}
        disabled={disabled || !canDelete}
      />
    </View>
  );
}

function unreadableMessage(
  { canRetry, retryFailed, retry }: DeviceList<SafetyBackupList>,
  t: TFunction,
): Message {
  return {
    tone: 'error',
    title: t('backup.safety.list.unreadable.title'),
    lines: [
      t('backup.safety.list.unreadable.message'),
      ...(retryFailed ? [t('backup.kept.laterOrSupport')] : []),
    ],
    buttons: [{ key: 'retry', label: t('backup.kept.retry'), onPress: retry, disabled: !canRetry }],
  };
}

const styles = StyleSheet.create({
  section: { gap: spacing.inset },
  heading: { fontSize: fontSize.section, fontWeight: 'bold', color: colors.text },
  entry: { gap: spacing.related },
  name: { fontSize: fontSize.entry, fontWeight: '600', color: colors.text },
  detail: { fontSize: fontSize.detail, color: colors.textSecondary },
});
