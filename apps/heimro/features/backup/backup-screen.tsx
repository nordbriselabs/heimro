/**
 * The backup screen (#284, ADR-0012, ADR-0044): creates a checked backup and hands it to the share
 * dialog. What the backup holds and that it is unencrypted stands above every button that leads to
 * sharing. It needs no data access, so it also works when the database did not start.
 */
import { router } from 'expo-router';
import type { TFunction } from 'i18next';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, ScrollView, StyleSheet, Text, View } from 'react-native';

import { format } from '../../i18n/format';
import {
  backupFailureMessage,
  type BackupFailureAction,
} from '../../services/backup/backup-failure-message';
import { blockedMessageKeys } from '../../services/backup/data-operation';
import type { NoBackupReason } from '../../services/backup/manual-backup';
import { askWithAlert, type AskDialog } from '../../services/dialog';
import { megabytesRoundedUp } from '../../services/storage-megabytes';
import {
  backupFailureDiagnosis,
  blockedBackupDiagnosis,
} from '../../services/support/backup-diagnosis';
import type { SupportDiagnosis } from '../../services/support/contact-support';
import { TRASH_ROUTE } from '../more/more-screen';
import { ActionButton } from '../ui/action-button';
import { useAnnouncement } from '../ui/save-failure';
import { useBackup, type BackupService, type BackupView } from './use-backup';

/** Props of `BackupScreen`. */
export interface BackupScreenProps {
  /** The backup on the device; must be stable. */
  readonly service: BackupService;
  /** The dialogs; the platform's `Alert` unless a test passes its own. */
  readonly ask?: AskDialog;
}

/** A button below a message. */
interface MessageButton {
  readonly key: string;
  readonly label: string;
  readonly onPress: () => void;
}

/** What the screen says about how the backup went: a notice, an error or the finished backup. */
interface Message {
  readonly tone: 'error' | 'plain';
  readonly title: string | null;
  readonly lines: readonly string[];
  readonly buttons: readonly MessageButton[];
}

export function BackupScreen({ service, ask = askWithAlert }: BackupScreenProps) {
  const { t } = useTranslation();
  const { view, create, cancel, share } = useBackup(service, ask);
  const message = useMessage({ view, service, ask, create, share });
  const announcement =
    message === null ? null : [message.title, ...message.lines].filter(Boolean).join('. ');
  useAnnouncement(view, announcement);

  return (
    <ScrollView contentContainerStyle={styles.screen}>
      <Text>{t('backup.intro')}</Text>
      <Text style={styles.warning}>{t('backup.unencrypted')}</Text>
      {view.kind === 'busy' ? (
        <View style={styles.section}>
          <ActivityIndicator accessible={false} />
          <Text accessibilityLiveRegion="polite">{busyText(view, t)}</Text>
          <ActionButton label={t('backup.cancel')} onPress={cancel} disabled={view.cancelling} />
        </View>
      ) : null}
      {message === null ? null : <MessageBox message={message} />}
      {offersCreate(view) ? (
        <View style={styles.section}>
          <Text style={styles.secondary}>{t('backup.replaces')}</Text>
          <ActionButton label={t('backup.create')} onPress={create} />
        </View>
      ) : null}
      <Text style={styles.secondary}>{t('backup.restoreLater')}</Text>
    </ScrollView>
  );
}

/** Whether "Backup erstellen" is shown; after a failure its retry button takes that place. */
function offersCreate(view: BackupView): boolean {
  switch (view.kind) {
    case 'idle':
    case 'cancelled':
      return true;
    case 'created':
      // A new backup deletes the file the open share dialog may still be reading.
      return view.share !== 'sharing';
    case 'busy':
    case 'failed':
    case 'blocked':
    case 'unavailable':
      return false;
  }
}

function busyText(view: Extract<BackupView, { readonly kind: 'busy' }>, t: TFunction): string {
  if (view.cancelling) return t('backup.cancelling');
  return view.phase === 'waiting' ? t('backup.waiting') : t('backup.working');
}

/** What `useMessage` builds the message and its buttons from. */
interface MessageInput {
  readonly view: BackupView;
  readonly service: BackupService;
  readonly ask: AskDialog;
  readonly create: () => void;
  readonly share: () => void;
}

/** The message for `view`, or null while there is nothing to say. */
function useMessage({ view, service, ask, create, share }: MessageInput): Message | null {
  const { t } = useTranslation();

  const supportButton = (diagnosis?: SupportDiagnosis): MessageButton => ({
    key: 'support',
    label: t('backup.contactSupport'),
    onPress: () => void service.contactSupport(diagnosis),
  });
  const { openStorageSettings } = service;
  const manageStorage =
    openStorageSettings === null
      ? null
      : async (): Promise<void> => {
          if (await openStorageSettings()) return;
          await ask({
            title: t('backup.storageSettingsFailed.title'),
            message: t('backup.storageSettingsFailed.message'),
            buttons: [
              {
                choice: 'close',
                label: t('backup.storageSettingsFailed.close'),
                style: 'cancel',
              },
            ],
            dismissChoice: 'close',
          });
        };

  switch (view.kind) {
    case 'idle':
    case 'busy':
      return null;
    case 'cancelled':
      return { tone: 'plain', title: null, lines: [t('backup.cancelled')], buttons: [] };
    case 'created':
      return createdMessage(view, share, t);
    case 'failed': {
      const { failure } = view;
      // The button "Vorheriges Backup löschen" is not built yet, so the message never names it.
      const { title, message, actions, waysOut } = backupFailureMessage(
        failure,
        { hasPreviousBackup: false },
        { t, formatNumber: format.number },
      );
      const handlers: Readonly<Record<BackupFailureAction, (() => void) | null>> = {
        retry: create,
        'manage-storage': manageStorage === null ? null : () => void manageStorage(),
        'delete-previous-backup': null,
        'empty-trash': () => router.push(TRASH_ROUTE),
      };
      const buttons = actions.flatMap(({ action, label }) => {
        const onPress = handlers[action];
        return onPress === null ? [] : [{ key: action, label, onPress }];
      });
      return {
        tone: 'error',
        title,
        lines: [message],
        buttons: waysOut ? [...buttons, supportButton(backupFailureDiagnosis(failure))] : buttons,
      };
    }
    case 'blocked': {
      const { blocked } = view;
      const { title, message, retry, support } = blockedMessageKeys(blocked.status, 'backup');
      return {
        tone: 'error',
        title: t(title),
        lines: [t(message)],
        buttons: [
          ...(retry === null ? [] : [{ key: 'retry', label: t(retry), onPress: create }]),
          ...(support === null
            ? []
            : [{ ...supportButton(blockedBackupDiagnosis(blocked)), label: t(support) }]),
        ],
      };
    }
    case 'unavailable': {
      const buttons =
        view.reason === 'storage-full' && manageStorage !== null
          ? [
              {
                key: 'manage-storage',
                label: t('backup.manageStorage'),
                onPress: () => void manageStorage(),
              },
            ]
          : [];
      return {
        tone: 'error',
        title: t('backup.unavailable.title'),
        lines: [unavailableText(view.reason, t)],
        buttons: [...buttons, supportButton()],
      };
    }
  }
}

function unavailableText(reason: NoBackupReason, t: TFunction): string {
  switch (reason) {
    case 'storage-full':
      return t('backup.unavailable.storageFull');
    case 'not-opened':
      return t('backup.unavailable.notOpened');
    case 'restart-required':
      return t('backup.unavailable.restartRequired');
    case 'check-stuck':
      return t('backup.unavailable.checkStuck');
  }
}

/** The finished backup with its date, size and missing files, also after sharing it failed. */
function createdMessage(
  { backup, share: state, shared }: Extract<BackupView, { readonly kind: 'created' }>,
  share: () => void,
  t: TFunction,
): Message {
  const { takenAt, size, missingFiles } = backup;
  const lines: string[] = [t('backup.created.takenAt', { date: format.dateLong(takenAt) })];
  if (size !== null) {
    const megabytes = format.number(megabytesRoundedUp(size));
    lines.push(t('backup.created.size', { megabytes }));
  }
  if (missingFiles > 0) lines.push(t('backup.created.missingFiles', { count: missingFiles }));
  lines.push(t('backup.created.shareBeforeLeaving'));
  if (shared) lines.push(t('backup.created.waitForArrival'));
  if (state === 'failed') {
    return {
      tone: 'error',
      title: t('backup.shareFailed.title'),
      lines: [t('backup.shareFailed.message'), ...lines],
      buttons: [{ key: 'share', label: t('backup.shareFailed.retry'), onPress: share }],
    };
  }
  return {
    tone: 'plain',
    title: t('backup.created.title'),
    lines,
    buttons: [{ key: 'share', label: t('backup.created.share'), onPress: share }],
  };
}

function MessageBox({ message }: { readonly message: Message }): ReactNode {
  const { tone, title, lines, buttons } = message;
  const isError = tone === 'error';
  return (
    <View
      accessibilityRole={isError ? 'alert' : undefined}
      accessibilityLiveRegion="polite"
      style={[styles.message, isError ? styles.error : styles.plain]}
    >
      {title === null ? null : (
        <Text accessibilityRole="header" style={styles.messageTitle}>
          {title}
        </Text>
      )}
      {lines.map((line) => (
        <Text key={line}>{line}</Text>
      ))}
      {buttons.map(({ key, label, onPress }) => (
        <ActionButton key={key} label={label} onPress={onPress} />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { padding: 16, gap: 16 },
  section: { gap: 12 },
  warning: { fontWeight: '600' },
  // 7.4:1 on white, as the other secondary texts.
  secondary: { color: '#555555' },
  message: { gap: 8, padding: 12, borderRadius: 8, borderWidth: 1 },
  plain: { borderColor: '#B0B7C3', backgroundColor: '#F4F6FA' },
  error: { borderColor: '#B3261E', backgroundColor: '#FDECEA' },
  messageTitle: { fontSize: 18, fontWeight: 'bold' },
});
