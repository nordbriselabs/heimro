/**
 * The backup screen (#284, ADR-0012, ADR-0044): creates a checked backup and hands it to the share
 * dialog. What the backup holds and that it is unencrypted stands above every button that leads to
 * sharing. After a failure it offers the ways out of ADR-0012 §9: every finished manual backup,
 * a copy of each safety backup, support data and the support. It needs no data access, so it also
 * works when the database did not start. If the data folder looked unexpected then, or an
 * interrupted restore could not be repaired (#305), it offers the same ways out at once and no
 * backup (ADR-0051).
 */
import { router } from 'expo-router';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, ScrollView, StyleSheet, Text, View } from 'react-native';

import { format } from '../../i18n/format';
import type { RepairProblem } from '../../services/app-start/app-start';
import {
  backupFailureMessage,
  type BackupFailureAction,
  type BackupFailureMessage,
} from '../../services/backup/backup-failure-message';
import type { BackupStepsFailure } from '../../services/backup/backup-service';
import { blockedMessageKeys } from '../../services/backup/data-operation';
import type { CreatedBackup, NoBackupReason } from '../../services/backup/manual-backup';
import type { ShareableManualBackup } from '../../services/backup/previous-manual-backup';
import type { SupportDataState } from '../../services/backup/support-data';
import { askWithAlert, type AskDialog } from '../../services/dialog';
import { megabytesRoundedUp } from '../../services/storage-megabytes';
import {
  backupFailureDiagnosis,
  blockedBackupDiagnosis,
  failedRepairDiagnosis,
} from '../../services/support/backup-diagnosis';
import type { SupportDiagnosis } from '../../services/support/contact-support';
import { TRASH_ROUTE } from '../more/more-screen';
import { ActionButton } from '../ui/action-button';
import { useAnnouncement } from '../ui/save-failure';
import { useManageStorage } from '../ui/use-manage-storage';
import { announcementOf, MessageBox, type Message, type MessageButton } from './message-box';
import { momentOf } from './moment';
import { SafetyBackupSection, SafetyBackupWaitNote } from './safety-backup-section';
import {
  SupportDataMissingNote,
  SupportDataSection,
  SupportDataWaitNote,
} from './support-data-section';
import {
  useBackup,
  type BackupService,
  type BackupView,
  type ShareProgress,
  type StartFailedState,
} from './use-backup';
import { useSafetyBackup, type SafetyBackupProgress } from './use-safety-backup';
import { useSupportData, type SupportDataProgress } from './use-support-data';

/** Props of `BackupScreen`. */
export interface BackupScreenProps {
  /** The backup on the device; must be stable. */
  readonly service: BackupService;
  /** The dialogs; the platform's `Alert` unless a test passes its own. */
  readonly ask?: AskDialog;
}

export function BackupScreen({ service, ask = askWithAlert }: BackupScreenProps) {
  const { t } = useTranslation();
  const { view, create, cancel, share } = useBackup(service, ask);
  const supportData = useSupportData(service, ask);
  const safetyBackup = useSafetyBackup(service);
  const copyBusy = isCopyBusy(supportData.progress.kind) || isCopyBusy(safetyBackup.progress.kind);
  const startBackup = (): void => {
    // Otherwise an old failure would show again below a new backup that fails too.
    supportData.clearFailure();
    safetyBackup.clearFailure();
    create();
  };
  const manageStorage = useManageStorage(service.openStorageSettings, ask);
  const message = useMessage({
    view,
    service,
    manageStorage,
    create: startBackup,
    share,
    copyBusy,
    supportFileOnDevice: supportData.file !== null,
    safetyCopyOnDevice: safetyBackup.copy !== null,
  });
  const supportState = supportStateOf(view, t);
  useAnnouncement(view, announcementOf(message));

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
      {!('safetyBackups' in view) || supportState === null ? null : (
        <SafetyBackupSection
          backups={view.safetyBackups}
          progress={safetyBackup.progress}
          disabled={copyBusy || isSharing(view)}
          onShare={safetyBackup.share}
          manageStorage={manageStorage}
        />
      )}
      <SafetyBackupWaitNote copy={safetyBackup.copy} />
      {supportState === null ? null : (
        <SupportDataSection
          intro={
            view.kind === 'start-failed'
              ? t('supportData.introStartFailed')
              : t('supportData.intro')
          }
          progress={supportData.progress}
          disabled={copyBusy || isSharing(view)}
          onShare={() => supportData.share(supportState)}
          manageStorage={manageStorage}
        />
      )}
      <SupportDataMissingNote file={supportData.file} />
      <SupportDataWaitNote file={supportData.file} />
      {offersCreate(view) ? (
        <View style={styles.section}>
          <Text style={styles.secondary}>{t('backup.replaces')}</Text>
          <ActionButton label={t('backup.create')} onPress={startBackup} />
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
      return view.share.state !== 'sharing';
    case 'busy':
    case 'failed':
    case 'blocked':
    case 'start-failed':
    case 'unavailable':
      return false;
  }
}

/** Whether support data or the copy of a safety backup is being written or shared. */
function isCopyBusy(progress: SupportDataProgress['kind'] | SafetyBackupProgress['kind']): boolean {
  return progress === 'writing' || progress === 'copying' || progress === 'sharing';
}

/** Whether the share dialog of a backup is open. */
function isSharing(view: BackupView): boolean {
  return 'share' in view && view.share.state === 'sharing';
}

/** The dead end support data is offered for, or null where ADR-0012 §9 has no ways out. */
function supportStateOf(view: BackupView, t: TFunction): SupportDataState | null {
  if (view.kind === 'start-failed') return view.state;
  if (view.kind !== 'failed' || !failureMessageOf(view.failure, t).waysOut) return null;
  const { code } = view.failure;
  // Never with ways out; this only tells the compiler.
  return code === 'insufficient-storage' ? null : code;
}

function failureMessageOf(failure: BackupStepsFailure, t: TFunction): BackupFailureMessage {
  // The button "Vorheriges Backup löschen" is not built yet, so the message never names it.
  return backupFailureMessage(
    failure,
    { hasPreviousBackup: false },
    { t, formatNumber: format.number },
  );
}

function busyText(view: Extract<BackupView, { readonly kind: 'busy' }>, t: TFunction): string {
  if (view.cancelling) return t('backup.cancelling');
  return view.phase === 'waiting' ? t('backup.waiting') : t('backup.working');
}

/** What `useMessage` builds the message and its buttons from. */
interface MessageInput {
  readonly view: BackupView;
  readonly service: BackupService;
  readonly manageStorage: (() => void) | null;
  readonly create: () => void;
  readonly share: (zipPath: string) => void;
  /** Whether a file in the cache is being written or shared: no backup or other share starts then. */
  readonly copyBusy: boolean;
  /** Whether a support data file still takes up storage. */
  readonly supportFileOnDevice: boolean;
  /** Whether the copy of a safety backup still takes up storage. */
  readonly safetyCopyOnDevice: boolean;
}

/** The message for `view`, or null while there is nothing to say. */
function useMessage(input: MessageInput): Message | null {
  const { view, service, manageStorage, create, share, copyBusy } = input;
  const { t } = useTranslation();

  const supportButton = (diagnosis?: SupportDiagnosis): MessageButton => ({
    key: 'support',
    label: t('backup.contactSupport'),
    onPress: () => void service.contactSupport(diagnosis),
  });
  const finishedButtons = (finished: readonly ShareableManualBackup[]): MessageButton[] =>
    finished.map(({ takenAt, shareablePath }) => ({
      ...sharePreviousButton(shareablePath, momentOf(takenAt, t), { t, share }),
      disabled: copyBusy,
    }));

  switch (view.kind) {
    case 'idle':
    case 'busy':
      return null;
    case 'cancelled':
      return { tone: 'plain', title: null, lines: [t('backup.cancelled')], buttons: [] };
    case 'created':
      return createdMessage(view, { share, supportButton }, t);
    case 'failed': {
      const { failure, share: progress } = view;
      const { title, message, actions, waysOut } = failureMessageOf(failure, t);
      const handlers: Readonly<Record<BackupFailureAction, (() => void) | null>> = {
        // A new backup may delete the file the open share dialog still reads.
        retry: progress.state === 'sharing' ? null : create,
        'manage-storage': manageStorage,
        'delete-previous-backup': null,
        'empty-trash': () => router.push(TRASH_ROUTE),
      };
      const buttons = actions.flatMap(({ action, label }): MessageButton[] => {
        const onPress = handlers[action];
        const disabled = action === 'retry' && copyBusy;
        return onPress === null ? [] : [{ key: action, label, onPress, disabled }];
      });
      const error = { tone: 'error', title, lines: [message] } as const;
      if (!waysOut) {
        // Said, never done here: the app the file was shared with may still be reading it.
        const isFull = actions.some(({ action }) => action === 'manage-storage');
        const lines = [
          ...error.lines,
          ...(isFull && input.safetyCopyOnDevice ? [t('backup.safety.takesStorage')] : []),
          ...(isFull && input.supportFileOnDevice ? [t('supportData.takesStorage')] : []),
        ];
        return { ...error, lines, buttons };
      }
      const { finished } = view;
      return {
        ...error,
        lines: [
          ...notSharedLines(finished, progress, t),
          ...error.lines,
          ...finishedLines(finished, t),
          ...(progress.shared.length > 0 ? [t('backup.previous.waitForArrival')] : []),
        ],
        buttons: [
          ...buttons,
          ...finishedButtons(finished),
          supportButton(backupFailureDiagnosis(failure)),
        ],
      };
    }
    case 'start-failed': {
      const { state, repair, finished, safetyBackups, share: progress } = view;
      const noBackup = finished.length === 0 && safetyBackups.length === 0;
      const repairFailed = state === 'restore-recovery-failed';
      const diagnosis = repairFailed
        ? failedRepairDiagnosis(repair?.failure ?? null)
        : { code: state };
      const texts = startFailedTexts(state, repair);
      return {
        tone: 'error',
        title: t(texts.title),
        lines: [
          ...notSharedLines(finished, progress, t),
          t(texts.message),
          ...finishedLines(finished, t),
          ...(noBackup ? [t('backup.noneFound')] : []),
          ...(repairFailed && !noBackup ? [t('backup.mayLackNewest')] : []),
        ],
        buttons: [...finishedButtons(finished), supportButton(diagnosis)],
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
                onPress: manageStorage,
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

/**
 * What the failed start is called and what it means. Once only a restart helps, nothing is said about
 * the restore: its data may be complete by then.
 */
function startFailedTexts(state: StartFailedState, repair: RepairProblem | null) {
  if (state === 'data-folder-unexpected') {
    return {
      title: 'safeMode.title.cannotOpen',
      message: 'safeMode.message.dataFolderUnexpected',
    } as const;
  }
  if (repair?.kind === 'restart-required') {
    return {
      title: 'safeMode.title.restartRequired',
      message: 'safeMode.message.repairRestartRequiredWaysOut',
    } as const;
  }
  return {
    title: 'safeMode.title.repairFailed',
    message: 'safeMode.message.repairFailedWaysOut',
  } as const;
}

function unavailableText(reason: Exclude<NoBackupReason, StartFailedState>, t: TFunction): string {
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

/** What the buttons of `createdMessage` do. */
interface CreatedActions {
  readonly share: (zipPath: string) => void;
  readonly supportButton: () => MessageButton;
}

/**
 * The finished backup with its date, size and missing files, the previous backups kept because of
 * them (ADR-0048 §5) and those it could not check or protect (ADR-0054, addendum point 4) or did not
 * replace because the data was not fully synced (addendum of #425), also after sharing one failed.
 * Those that may come from other data are named only (ADR-0054 §3). If the end of the new file did not
 * read back intact, it says so instead, claims nothing about what is in it and does not offer to
 * share it (ADR-0020, addendum of #665).
 */
function createdMessage(
  { backup, share: progress }: Extract<BackupView, { readonly kind: 'created' }>,
  { share, supportButton }: CreatedActions,
  t: TFunction,
): Message {
  const { zipPath, endIntact, takenAt } = backup;
  const { protectedBackups, otherDataBackups, unprotectedBackups } = backup;
  const lines: string[] = [
    t('backup.created.takenAt', { date: format.dateLong(takenAt) }),
    ...(endIntact ? contentLines(backup, t) : [t('backup.damagedEnd.message')]),
  ];
  if (protectedBackups !== null) {
    const { count } = protectedBackups;
    const moment = momentOf(protectedBackups.takenAt, t);
    lines.push(t('backup.created.protected', { count, moment }));
  }
  if (otherDataBackups !== null) {
    const { count } = otherDataBackups;
    const moment = momentOf(otherDataBackups.takenAt, t);
    lines.push(t('backup.created.otherData', { count, moment }));
  }
  if (unprotectedBackups !== null) {
    lines.push(...unprotectedLines(unprotectedBackups, backup, t));
  }
  const alone =
    protectedBackups === null && otherDataBackups === null && unprotectedBackups === null;
  if (otherDataBackups !== null && (protectedBackups !== null || unprotectedBackups !== null)) {
    lines.push(t('backup.created.severalReasons'));
  }
  const unprotectedPath =
    unprotectedBackups === null || typeof unprotectedBackups === 'string'
      ? null
      : unprotectedBackups.shareablePath;
  const previous = [protectedBackups, unprotectedBackups].flatMap((group) =>
    group === null || typeof group === 'string' || group.shareablePath === null
      ? []
      : [{ zipPath: group.shareablePath, moment: momentOf(group.takenAt, t) }],
  );
  if (previous.length > 0) lines.push(t('backup.previous.holdsDeleted'));
  if (endIntact) {
    lines.push(
      alone ? t('backup.created.shareBeforeLeaving') : t('backup.created.shareNewBeforeLeaving'),
    );
  }
  // Never for a protected backup, nor for the new one if the data was not fully synced (ADR-0054,
  // addendum of #438): the next one does not delete it.
  if (unprotectedPath !== null && progress.shared.includes(unprotectedPath)) {
    lines.push(t('backup.unprotected.waitForArrival'));
  } else if (unprotectedBackups !== 'not-synced' && progress.shared.includes(zipPath)) {
    lines.push(t('backup.created.waitForArrival'));
  }

  const newFailed = progress.state === 'failed' && progress.zipPath === zipPath;
  const aloneLabel = newFailed ? t('backup.shareFailed.retry') : t('backup.created.share');
  const shareNew: MessageButton = {
    key: 'share',
    label: alone ? aloneLabel : t('backup.created.shareNew'),
    onPress: () => share(zipPath),
  };
  const buttons = [
    ...(endIntact ? [shareNew] : []),
    ...previous.map((earlier) =>
      sharePreviousButton(earlier.zipPath, earlier.moment, { t, share }),
    ),
    ...(endIntact && unprotectedBackups === null ? [] : [supportButton()]),
  ];
  if (progress.state !== 'failed') {
    return endIntact
      ? { tone: 'plain', title: t('backup.created.title'), lines, buttons }
      : { tone: 'error', title: t('backup.damagedEnd.title'), lines, buttons };
  }
  const reason = (): string => {
    const failed = previous.find((earlier) => earlier.zipPath === progress.zipPath);
    if (failed !== undefined) return t('backup.shareFailed.previous', { moment: failed.moment });
    return alone ? t('backup.shareFailed.message') : t('backup.shareFailed.new');
  };
  return {
    tone: 'error',
    title: t('backup.shareFailed.title'),
    lines: [reason(), ...lines],
    buttons,
  };
}

/** The size of the new backup and what is missing in it. */
function contentLines({ size, missingFiles }: CreatedBackup, t: TFunction): readonly string[] {
  const lines: string[] = [];
  if (size !== null) {
    const megabytes = format.number(megabytesRoundedUp(size));
    lines.push(t('backup.created.size', { megabytes }));
  }
  if (missingFiles > 0) lines.push(t('backup.created.missingFiles', { count: missingFiles }));
  return lines;
}

/** The previous backups that could not be checked or protected: which ones, and what to do. */
function unprotectedLines(
  unprotected: NonNullable<CreatedBackup['unprotectedBackups']>,
  { endIntact, missingFiles }: CreatedBackup,
  t: TFunction,
): readonly string[] {
  if (typeof unprotected === 'string' && !endIntact) {
    return [
      unprotected === 'all'
        ? t('backup.unprotected.all')
        : t('backup.unprotected.notSyncedDamagedEnd'),
      t('backup.unprotected.nextAll'),
    ];
  }
  if (typeof unprotected === 'string') {
    return [
      unprotected === 'all' ? t('backup.unprotected.all') : t('backup.unprotected.notSynced'),
      missingFiles === 0
        ? t('backup.unprotected.newIsComplete')
        : t('backup.unprotected.newLacksMissingFiles'),
      t('backup.unprotected.nextAll'),
    ];
  }
  const { count, takenAt } = unprotected;
  return [
    t('backup.unprotected.message', { count, moment: momentOf(takenAt, t) }),
    t('backup.unprotected.next'),
  ];
}

/** Which finished backup the last share failed for, if it did. */
function notSharedLines(
  finished: readonly ShareableManualBackup[],
  progress: ShareProgress,
  t: TFunction,
): readonly string[] {
  if (progress.state !== 'failed') return [];
  return finished
    .filter(({ shareablePath }) => shareablePath === progress.zipPath)
    .map(({ takenAt }) =>
      t('backup.shareFailed.previousAfterFailure', { moment: momentOf(takenAt, t) }),
    );
}

/** What to know about sharing the finished backups, or nothing if there is none. */
function finishedLines(
  finished: readonly ShareableManualBackup[],
  t: TFunction,
): readonly string[] {
  if (finished.length === 0) return [];
  return [t('backup.previous.share'), t('backup.previous.holdsDeleted')];
}

function sharePreviousButton(
  zipPath: string,
  moment: string,
  { t, share }: { readonly t: TFunction; readonly share: (zipPath: string) => void },
): MessageButton {
  return {
    key: `share-${zipPath}`,
    label: t('backup.sharePrevious', { moment }),
    onPress: () => share(zipPath),
  };
}

const styles = StyleSheet.create({
  screen: { padding: 16, gap: 16 },
  section: { gap: 12 },
  warning: { fontWeight: '600' },
  // 7.4:1 on white, as the other secondary texts.
  secondary: { color: '#555555' },
});
