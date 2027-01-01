/**
 * "Backup wiederherstellen" on the backup screen (#516): the button, what happens before the restore lies
 * over all screens, and why none started. After one that failed for too little storage it proposes a backup to
 * delete and tries again with the same file (#291). Also for a restore of a backup of the lists (#517). The
 * texts are fixed: no file name and no path.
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
import type { DeletionOfferView } from './use-deletion-offer';
import type { RestoreControl, RestoreView } from './use-restore';

/** Props of `RestoreSection`. */
export interface RestoreSectionProps {
  readonly restore: RestoreControl;
  /** Whether it is the restore without existing data (#518), which replaces nothing. */
  readonly withoutData: boolean;
  /** Whether something else of the screen runs, so no restore can begin. */
  readonly disabled: boolean;
  /** Opens the storage settings, or null where nothing can. */
  readonly manageStorage: (() => void) | null;
  /** The backup to propose for deletion after a restore that failed for too little storage. */
  readonly deletionOffer: DeletionOfferView;
  /** Brings the lists of the backups into view. */
  readonly showLists: () => void;
}

export function RestoreSection(props: RestoreSectionProps) {
  const { restore, withoutData, disabled } = props;
  const { view, isBusy, choose, cancel } = restore;
  const { t } = useTranslation();
  const message = messageOf(props, t);
  useAnnouncement(view, announcementOf(message));
  const progress = progressText(view, t);
  return (
    <View style={styles.section}>
      <Text>{withoutData ? t('restoreWithoutData.intro') : t('backup.restore.intro')}</Text>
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
    case 'listed-changed':
    case 'storage-full':
      return null;
  }
}

/** Why no restore started, or why the last one has to wait for storage, with what to do now; or null. */
function messageOf(
  { restore, disabled, manageStorage, deletionOffer, showLists }: RestoreSectionProps,
  t: TFunction,
): Message | null {
  const { view, choose, retry } = restore;
  if (view.kind === 'storage-full') {
    const choice =
      view.listed === null
        ? {
            key: 'pick-again',
            label: t('backupFilePick.action.pickAgain'),
            onPress: choose,
            disabled,
          }
        : // It is gone or cannot be read, and the file dialog does not show the lists (#723).
          {
            key: 'pick-from-list',
            label: t('restoreFailure.action.pick-from-list'),
            onPress: showLists,
          };
    const tryAgain = view.hasFile
      ? { key: 'retry', label: t('backup.restore.retry'), onPress: retry, disabled }
      : choice;
    const listedText = view.hasFile
      ? t('backup.restore.storageFullListed')
      : t('backup.restore.storageFullListedChanged');
    const storage = { key: 'manage-storage', label: t('backup.manageStorage') };
    // The text then says to choose another backup of the lists, so none of them is proposed here (#741).
    const offer =
      view.listed !== null && !view.hasFile ? { lines: [], buttons: [] } : deletionOffer;
    return {
      tone: 'error',
      title: t('restoreEnd.notRestoredTitle'),
      lines: [
        view.listed === null ? t('backup.restore.storageFull') : listedText,
        ...(view.hasFile && view.listed === null ? [t('backup.restore.fileStillChosen')] : []),
        ...offer.lines,
      ],
      buttons: [
        ...(manageStorage === null ? [] : [{ ...storage, onPress: manageStorage }]),
        ...offer.buttons,
        tryAgain,
      ],
    };
  }
  if (view.kind === 'not-started') {
    return {
      tone: 'error',
      title: t('restoreStart.title'),
      lines: [t('backup.restore.notStarted')],
      buttons: [{ key: 'retry', label: t('backup.restore.retry'), onPress: retry, disabled }],
    };
  }
  if (view.kind === 'listed-changed') {
    return {
      tone: 'error',
      title: t('restoreStart.title'),
      lines: [t('backup.restore.listedChanged')],
      buttons: [],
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
