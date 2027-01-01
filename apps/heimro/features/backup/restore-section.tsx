/**
 * "Backup wiederherstellen" on the backup screen (#516): the button, what happens before the restore lies
 * over all screens, and why none started. The texts are fixed: no file name and no path.
 */
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';

import {
  backupFilePickMessage,
  type BackupFilePickAction,
} from '../../services/backup/backup-file-pick-message';
import { ActionButton } from '../ui/action-button';
import { useAnnouncement } from '../ui/save-failure';
import { announcementOf, MessageBox, type Message } from './message-box';
import type { RestoreControl, RestoreView } from './use-restore';

/** Props of `RestoreSection`. */
export interface RestoreSectionProps {
  readonly restore: RestoreControl;
  /** Whether something else of the screen runs, so no restore can begin. */
  readonly disabled: boolean;
  /** Opens the storage settings, or null where nothing can. */
  readonly manageStorage: (() => void) | null;
}

export function RestoreSection({ restore, disabled, manageStorage }: RestoreSectionProps) {
  const { view, isBusy, choose, cancel } = restore;
  const { t } = useTranslation();
  const message = messageOf(restore, { disabled, manageStorage }, t);
  useAnnouncement(view, announcementOf(message));
  const progress = progressText(view, t);
  return (
    <View style={styles.section}>
      <Text>{t('backup.restore.intro')}</Text>
      {progress === null ? null : (
        <>
          <ActivityIndicator accessible={false} />
          <Text accessibilityLiveRegion="polite">{progress}</Text>
        </>
      )}
      {view.kind === 'choosing' || view.kind === 'copying' ? (
        <ActionButton label={t('backup.restore.cancel')} onPress={cancel} />
      ) : null}
      {message === null ? null : <MessageBox message={message} />}
      <ActionButton
        label={t('backup.restore.start')}
        onPress={choose}
        disabled={disabled || isBusy}
      />
    </View>
  );
}

/** What runs now, or null. */
function progressText({ kind }: RestoreView, t: TFunction): string | null {
  switch (kind) {
    case 'choosing':
      return t('backup.restore.choosing');
    case 'copying':
      return t('backup.safety.copying');
    case 'confirming':
    case 'running':
      return t('shownRestore.step.starting');
    case 'idle':
    case 'not-picked':
    case 'not-started':
      return null;
  }
}

/** Why no restore started, with what to do now, or null. */
function messageOf(
  { view, choose, retry }: RestoreControl,
  { disabled, manageStorage }: Pick<RestoreSectionProps, 'disabled' | 'manageStorage'>,
  t: TFunction,
): Message | null {
  if (view.kind === 'not-started') {
    return {
      tone: 'error',
      title: t('restoreStart.title'),
      lines: [t('backup.restore.notStarted')],
      buttons: [{ key: 'retry', label: t('backup.restore.retry'), onPress: retry, disabled }],
    };
  }
  if (view.kind !== 'not-picked') return null;
  const { title, message, actions } = backupFilePickMessage(view.failure, t);
  const handlers: Readonly<Record<BackupFilePickAction, (() => void) | null>> = {
    'pick-again': choose,
    'manage-storage': manageStorage,
  };
  const buttons = actions.flatMap(({ action, label }) => {
    const onPress = handlers[action];
    if (onPress === null) return [];
    return [{ key: action, label, onPress, disabled: action === 'pick-again' && disabled }];
  });
  return { tone: 'error', title, lines: [message], buttons };
}

const styles = StyleSheet.create({ section: { gap: 12 } });
