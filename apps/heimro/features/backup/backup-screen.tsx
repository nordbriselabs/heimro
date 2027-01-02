/**
 * The backup screen (#284, ADR-0012, ADR-0044): creates a checked backup and hands it to the share
 * dialog. What the backup holds and that it is unencrypted stands above every button that leads to
 * sharing. Below stand the lists of all backups on the device, each with a delete, in every state of the
 * screen: the manual ones (`kept-backups-section.tsx`, #509, #513), the safety backups
 * (`safety-backups-section.tsx`, #514) and the data folders set aside (`data-folders-section.tsx`, #515).
 * Below them stand the copies from before a restore, with one share as support data and one delete for all
 * (`copies-before-restore-section.tsx`, #735, #736). The privacy text at the end counts what the lists of backups and
 * folders show (`privacy-section.tsx`, #292).
 * "Backup wiederherstellen" stands above the lists (`restore-section.tsx`, #516), also when the database did
 * not start, but not where every restore would be refused. Nothing else of the screen starts while it runs,
 * nor the other way round. The same holds for "Wiederherstellen" of a backup in the lists (#517).
 * Where the app found copies in `snapshots/` but no `data/`, both start the restore without existing data
 * (ADR-0057, #518), and the button stands below everything that can be shared.
 * If a backup or a restore fails for too little storage, it proposes an old backup to delete
 * (`use-deletion-offer.ts`, #291), with the question and the checks of the lists.
 * After a failure it offers the ways out of ADR-0012 §9: the backups of these lists, a copy of a safety
 * backup the lists do not offer, support data and the support. It needs no data access, so it also works
 * when the database did not start. If the data folder looked unexpected then, or an interrupted restore
 * could not be repaired (#305), it offers the same ways out at once and no backup (ADR-0051).
 * The safety backups no list offers are that of an unfinished restore and any other that was found intact
 * but that the list cannot read right now. The other states without a backup offer them too (#702), except
 * while an operation hangs (`check-stuck`). Then only the manual backups can be shared: every other share
 * makes a copy first, which would wait for the data lock for good (#709).
 */
import { router } from 'expo-router';
import type { TFunction } from 'i18next';
import { useRef, useState, type ComponentRef } from 'react';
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
import type { KeptManualBackups } from '../../services/backup/kept-manual-backups';
import type { CreatedBackup, NoBackupReason } from '../../services/backup/manual-backup';
import type { ShareableManualBackup } from '../../services/backup/previous-manual-backup';
import type { SafetyBackupList } from '../../services/backup/safety-backup-list';
import { isSameBackup } from '../../services/backup/safety-deletion-facts';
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
import { CopiesBeforeRestoreSection } from './copies-before-restore-section';
import { DataFoldersSection } from './data-folders-section';
import { KeptBackupsSection } from './kept-backups-section';
import { announcementOf, MessageBox, type Message, type MessageButton } from './message-box';
import { momentOf } from './moment';
import { PrivacySection } from './privacy-section';
import { RestoreSection } from './restore-section';
import { hasShareStatus, SafetyBackupSection, SafetyShareStatus } from './safety-backup-section';
import { SafetyBackupsSection } from './safety-backups-section';
import {
  SupportDataMissingNote,
  SupportDataSection,
  SupportDataWaitNote,
} from './support-data-section';
import {
  useBackup,
  type BackupService,
  type BackupView,
  type FoundSafetyBackup,
  type ShareProgress,
  type StartFailedState,
} from './use-backup';
import type { DeletionList } from './use-confirmed-deletion';
import { useCopiesBeforeRestoreDeletion } from './use-copies-before-restore-deletion';
import { useCopiesBeforeRestoreList } from './use-copies-before-restore-list';
import { useDataFolderDeletion } from './use-data-folder-deletion';
import { useDataFolderList } from './use-data-folder-list';
import { useDeletion } from './use-deletion';
import { useDeletionOffer, type DeletionOfferView } from './use-deletion-offer';
import { useKeptBackups } from './use-kept-backups';
import { offeredRestore, useRestore, type OfferedRestore } from './use-restore';
import { useSafetyBackup, type SafetyBackupProgress } from './use-safety-backup';
import { useSafetyBackupList } from './use-safety-backup-list';
import { useSafetyDeletion } from './use-safety-deletion';
import {
  sharesBySection,
  useSupportData,
  type SupportDataOnDevice,
  type SupportDataProgress,
} from './use-support-data';

/** Props of `BackupScreen`. */
export interface BackupScreenProps {
  /** The backup on the device; must be stable. */
  readonly service: BackupService;
  /** The dialogs; the platform's `Alert` unless a test passes its own. */
  readonly ask?: AskDialog;
}

export function BackupScreen({ service, ask = askWithAlert }: BackupScreenProps) {
  const { t } = useTranslation();
  const { view, progress, create, cancel, forgetCreated, showStuck, reload, share } = useBackup(
    service,
    ask,
  );
  const isBusy = view.kind === 'busy';
  const isStuck = view.kind === 'unavailable' && view.reason === 'check-stuck';
  const isSharing = progress.state === 'sharing';
  const scrollView = useRef<ComponentRef<typeof ScrollView>>(null);
  /** Where the section of the restore starts if it stands below the lists. */
  const restoreSectionTop = useRef(0);
  /** Where the lists start: the manual backups, with the safety backups below. */
  const listsTop = useRef(0);
  const showLists = (): void => scrollView.current?.scrollTo({ y: listsTop.current });
  const restore = useRestore({
    service,
    ask,
    isBlocked: () => blocksRestore,
    hasDeletionOffer: (listed) => deletionOffer.hasBackupBesides(listed),
    onBegin: () => {
      deletion.clear();
      safetyDeletion.clear();
      copiesDeletion.clear();
      deletionOffer.restart();
    },
    onSafetyCopy: (copy) => safetyBackup.noteCopy(copy),
    onEnded: reload,
    onListedChanged: () => {
      keptBackups.refresh();
      safetyList.refresh();
    },
    onShowTop: () => scrollView.current?.scrollTo({ y: 0 }),
    onShowLists: showLists,
    onShowMessage: () => {
      const y = offered === 'without-data' ? restoreSectionTop.current : 0;
      scrollView.current?.scrollTo({ y });
    },
  });
  // A restore replaces and renames what the lists read, too; they are read again once it ended.
  const isChanging = isBusy || restore.view.kind === 'running';
  const keptBackups = useKeptBackups(service, isChanging);
  const supportData = useSupportData(service, ask, showStuck);
  const supportShares = sharesBySection(supportData);
  const safetyList = useSafetyBackupList(service, isChanging);
  const safetyBackup = useSafetyBackup(service, safetyList.refresh, showStuck);
  const folderList = useDataFolderList(service, isChanging);
  const copiesList = useCopiesBeforeRestoreList(service, isChanging);
  const isCopying = isCopyBusy(supportData.progress.kind) || isCopyBusy(safetyBackup.progress.kind);
  const copyBusy = isCopying || restore.isBusy;
  const runningDeletions = useRef(new Set<DeletionList>());
  const deletion = useDeletion({
    service,
    ask,
    isBlocked: isBusy || copyBusy || isSharing,
    runningDeletions,
    onEnd: (ran) => {
      if (ran) forgetCreated();
      keptBackups.refresh();
    },
  });
  const safetyDeletion = useSafetyDeletion({
    service,
    ask,
    isBlocked: isBusy || copyBusy || isSharing,
    runningDeletions,
    // The question counted what is in both lists.
    onEnd: () => {
      safetyList.refresh();
      keptBackups.refresh();
    },
  });
  const folderDeletion = useDataFolderDeletion({
    service,
    ask,
    isBlocked: isBusy || copyBusy || isSharing,
    runningDeletions,
    // The question counted what is in the other two lists. The folder may have held back a copy from before
    // a restore, which can be shown now (ADR-0061 §1, step 4).
    onEnd: () => {
      folderList.refresh();
      safetyList.refresh();
      keptBackups.refresh();
      copiesList.refresh();
    },
  });
  const copiesDeletion = useCopiesBeforeRestoreDeletion({
    service,
    ask,
    isBlocked: isBusy || copyBusy || isSharing,
    runningDeletions,
    onEnd: copiesList.refresh,
  });
  // Nothing begins while a delete runs: it could take away the file a share still reads.
  const isDeleting = [deletion, safetyDeletion, folderDeletion, copiesDeletion].some(
    ({ view: { kind } }) => kind === 'deleting',
  );
  const blocksRestore = isBusy || isCopying || isSharing || isDeleting;
  const startBackup = (): void => {
    restore.clear();
    // Otherwise an old failure would show again below a new backup that fails too.
    supportData.clearFailure();
    safetyBackup.clearFailure();
    deletion.clear();
    safetyDeletion.clear();
    folderDeletion.clear();
    copiesDeletion.clear();
    deletionOffer.restart();
    create();
  };
  const shareCopies = (content: string): void => {
    // Its message would say of the new file what holds only for one from before the delete (#748).
    copiesDeletion.clear();
    supportData.share('copies-before-restore', content);
  };
  const manageStorage = useManageStorage(service.openStorageSettings, ask);
  const backupSupportState = supportStateOf(view, t);
  const supportState = backupSupportState ?? restore.supportState;
  // After a failed backup only if its message has ways out.
  const waysOut =
    view.kind === 'failed' && backupSupportState === null
      ? []
      : safetyBackupsOfWaysOut(view, safetyList.result);
  const isDataOpen = keptBackups.isDataOpen && allowsOpenData(view);
  const deletionOffer = useDeletionOffer({
    shown: { kept: keptBackups.kept, safety: safetyList.result, isDataOpen },
    deletion,
    safetyDeletion,
    restored: restore.view.kind === 'storage-full' ? restore.view.listed : null,
    // While a list is read again, the old one can name a backup that is gone.
    disabled: blocksRestore || restore.isBusy || !keptBackups.canRetry || !safetyList.canRetry,
  });
  const message = useMessage({
    view,
    progress,
    kept: keptBackups.kept,
    safety: safetyList.result,
    waysOut,
    service,
    manageStorage,
    create: startBackup,
    share,
    copyBusy,
    isDeleting,
    deletionOffer,
    supportFile: supportData.file,
    safetyCopyOnDevice: safetyBackup.copy !== null,
  });
  const zipsInMessage = zipsOfMessage(view);
  const isOfMessage = progress.zipPath !== null && zipsInMessage.includes(progress.zipPath);
  // The list tells about any other share, so the message is not read again for it: its last share stays.
  const [shareOfMessage, setShareOfMessage] = useState(progress);
  if (isOfMessage && shareOfMessage !== progress) setShareOfMessage(progress);
  useAnnouncement(shareOfMessage, announcementOf(message));
  const shareStatus = hasShareStatus(safetyBackup) ? (
    <SafetyShareStatus
      progress={safetyBackup.progress}
      copy={safetyBackup.copy}
      manageStorage={manageStorage}
    />
  ) : null;
  // Next to the button the user tapped, as long as that is there.
  const lastIsWayOut = waysOut.some(({ backup }) => backup === safetyBackup.last);
  const offered = allowedRestore(view, service);
  const restoreListed = offered === null ? null : restore.restoreListed;
  const restoreSection = (
    <RestoreSection
      restore={restore}
      withoutData={offered === 'without-data'}
      disabled={blocksRestore}
      manageStorage={manageStorage}
      deletionOffer={deletionOffer}
      showLists={showLists}
    />
  );

  return (
    <ScrollView ref={scrollView} contentContainerStyle={styles.screen}>
      <Text>{t('backup.intro')}</Text>
      <Text style={styles.warning}>{t('backup.unencrypted')}</Text>
      {isBusy ? (
        <View style={styles.section}>
          <ActivityIndicator accessible={false} />
          <Text accessibilityLiveRegion="polite">{busyText(view, t)}</Text>
          <ActionButton label={t('backup.cancel')} onPress={cancel} disabled={view.cancelling} />
        </View>
      ) : null}
      {message === null ? null : <MessageBox message={message} />}
      <SafetyBackupSection
        backups={waysOut}
        listHasIntro={safetyList.result?.status === 'read' && safetyList.result.entries.length > 0}
        disabled={copyBusy || isSharing || isDeleting}
        onShare={(backup) => safetyBackup.share(backup)}
        shareStatus={lastIsWayOut ? shareStatus : null}
      />
      {supportState === null ? null : (
        <SupportDataSection
          intro={
            view.kind === 'start-failed'
              ? t('supportData.introStartFailed')
              : t('supportData.intro')
          }
          progress={supportShares.data.progress}
          disabled={copyBusy || isSharing || isDeleting}
          onShare={() => supportData.share(supportState)}
          manageStorage={manageStorage}
        />
      )}
      <SupportDataMissingNote content="data" file={supportShares.data.file} />
      <SupportDataWaitNote file={supportShares.data.file} />
      {offersCreate(view) && !isSharing ? (
        <View style={styles.section}>
          <Text style={styles.secondary}>{t('backup.replaces')}</Text>
          <ActionButton
            label={t('backup.create')}
            onPress={startBackup}
            disabled={copyBusy || isDeleting}
          />
        </View>
      ) : null}
      {offered === 'replace' ? restoreSection : null}
      <View
        onLayout={({ nativeEvent }) => {
          listsTop.current = nativeEvent.layout.y;
        }}
      >
        <KeptBackupsSection
          state={keptBackups}
          progress={progress}
          zipsInMessage={zipsInMessage}
          deletion={deletion}
          disabled={isBusy || copyBusy || isSharing || isDeleting}
          canCreate={allowsOpenData(view)}
          isDataOpen={isDataOpen}
          onShare={share}
          onRestore={restoreListed}
        />
      </View>
      <SafetyBackupsSection
        state={safetyList}
        keptBackups={{ kept: keptBackups.kept, isDataOpen, canRetry: keptBackups.canRetry }}
        deletion={safetyDeletion}
        isStuck={isStuck}
        disabled={isBusy || copyBusy || isSharing || isDeleting}
        onShare={(entry) => safetyBackup.share(entry.backup, entry)}
        onRestore={restoreListed}
        shareStatus={lastIsWayOut ? null : shareStatus}
      />
      {/* Below everything that can be shared, which comes first here (ADR-0051 §6). */}
      {offered === 'without-data' ? (
        <View
          onLayout={({ nativeEvent }) => {
            restoreSectionTop.current = nativeEvent.layout.y;
          }}
        >
          {restoreSection}
        </View>
      ) : null}
      <DataFoldersSection
        state={folderList}
        otherCopies={
          keptBackups.kept === null ||
          safetyList.result === null ||
          !keptBackups.canRetry ||
          !safetyList.canRetry
            ? null
            : { kept: keptBackups.kept, safety: safetyList.result, isDataOpen }
        }
        deletion={folderDeletion}
        disabled={isBusy || copyBusy || isSharing || isDeleting}
      />
      <CopiesBeforeRestoreSection
        state={copiesList}
        deletion={copiesDeletion}
        disabled={isBusy || copyBusy || isSharing || isDeleting}
        share={supportShares.copies}
        onShare={isStuck ? null : shareCopies}
        manageStorage={manageStorage}
      />
      <PrivacySection
        kept={keptBackups.kept}
        safety={safetyList.result}
        folders={folderList.result}
      />
    </ScrollView>
  );
}

/**
 * Whether "Backup erstellen" is shown; after a failure its retry button takes that place. While a share
 * dialog is open it is not: a new backup may delete the file the dialog still reads.
 */
function offersCreate(view: BackupView): boolean {
  switch (view.kind) {
    case 'idle':
    case 'cancelled':
    case 'created':
      return true;
    case 'busy':
    case 'failed':
    case 'blocked':
    case 'start-failed':
    case 'unavailable':
      return false;
  }
}

/**
 * The restore to offer, or null where the screen already says that none can start: in the failed starts of
 * ADR-0051, and once only closing the app helps. The service asks the device the same; both have to agree.
 * Only with `data-folder-unexpected` it can be the one without existing data (ADR-0057 §1), and no other.
 */
function allowedRestore(view: BackupView, service: BackupService): OfferedRestore | null {
  if (view.kind === 'blocked' && view.blocked.status === 'restart-required') return null;
  if (view.kind === 'unavailable') {
    if (view.reason === 'check-stuck' || view.reason === 'restart-required') return null;
  }
  const offered = offeredRestore(service);
  if (view.kind !== 'start-failed') return offered === 'replace' ? offered : null;
  return view.state === 'data-folder-unexpected' && offered === 'without-data' ? offered : null;
}

/**
 * False if `view` rules out that the app has its data open, also next to an unfinished restore. Never
 * enough on its own: in safe mode with a connection every other view is possible. In just the views where it
 * is false, nothing leads to a new backup either, also not once what runs now has ended (#700).
 */
function allowsOpenData(view: BackupView): boolean {
  if (view.kind === 'blocked') return view.blocked.status !== 'restart-required';
  return view.kind !== 'start-failed' && view.kind !== 'unavailable';
}

/**
 * The safety backups offered to share above the list: that of an unfinished restore, and any other the list
 * cannot read right now, though it was found intact. The list shares the rest, so none is offered twice
 * (#514). If the list itself cannot be read, all that were found.
 */
function safetyBackupsOfWaysOut(
  view: BackupView,
  list: SafetyBackupList | null,
): readonly FoundSafetyBackup[] {
  if (!('safetyBackups' in view)) return [];
  if (list?.status === 'unreadable') return view.safetyBackups;
  const unreadable = (list?.entries ?? []).filter(({ fingerprint }) => fingerprint === null);
  return view.safetyBackups.filter(
    ({ backup }) =>
      backup === 'pending' || unreadable.some((entry) => isSameBackup(entry.backup, backup)),
  );
}

/** Whether support data or the copy of a safety backup is being written or shared. */
function isCopyBusy(progress: SupportDataProgress['kind'] | SafetyBackupProgress['kind']): boolean {
  return progress === 'writing' || progress === 'copying' || progress === 'sharing';
}

/** The dead end support data is offered for, or null where ADR-0012 §9 has no ways out. */
function supportStateOf(view: BackupView, t: TFunction): SupportDataState | null {
  if (view.kind === 'start-failed') return view.state;
  // The ways out do not depend on the proposal: it comes only where there are none.
  if (view.kind !== 'failed' || !failureMessageOf(view.failure, false, t).waysOut) return null;
  const { code } = view.failure;
  // Never with ways out; this only tells the compiler.
  return code === 'insufficient-storage' ? null : code;
}

function failureMessageOf(
  failure: BackupStepsFailure,
  hasPreviousBackup: boolean,
  t: TFunction,
): BackupFailureMessage {
  return backupFailureMessage(failure, { hasPreviousBackup }, { t, formatNumber: format.number });
}

function busyText(view: Extract<BackupView, { readonly kind: 'busy' }>, t: TFunction): string {
  if (view.cancelling) return t('backup.cancelling');
  return view.phase === 'waiting' ? t('backup.waiting') : t('backup.working');
}

/** What `useMessage` builds the message and its buttons from. */
interface MessageInput {
  readonly view: BackupView;
  readonly progress: ShareProgress;
  /** The list of backups below the message, or null before it was read. */
  readonly kept: KeptManualBackups | null;
  /** The list of safety backups, or null before it was read. */
  readonly safety: SafetyBackupList | null;
  /** The safety backups offered next to the message. */
  readonly waysOut: readonly FoundSafetyBackup[];
  readonly service: BackupService;
  readonly manageStorage: (() => void) | null;
  readonly create: () => void;
  readonly share: (zipPath: string) => void;
  /**
   * Whether a file in the cache is being written or shared, or a restore is on its way: no backup or other
   * share starts then.
   */
  readonly copyBusy: boolean;
  /** Whether a backup is being deleted: no backup and no share starts then. */
  readonly isDeleting: boolean;
  /** The backup to propose for deletion if there is too little storage (#291). */
  readonly deletionOffer: DeletionOfferView;
  /** The support data file that takes up storage, or may do so with `not-deleted`; null without one. */
  readonly supportFile: SupportDataOnDevice | null;
  /** Whether the copy of a safety backup still takes up storage. */
  readonly safetyCopyOnDevice: boolean;
}

/** The message for `view`, or null while there is nothing to say. */
function useMessage(input: MessageInput): Message | null {
  const { view, progress, kept, service, manageStorage, create, share, copyBusy, isDeleting } =
    input;
  const { t } = useTranslation();
  const shareable = shareableZipsOf(kept);

  const supportButton = (diagnosis?: SupportDiagnosis): MessageButton => ({
    key: 'support',
    label: t('backup.contactSupport'),
    onPress: () => void service.contactSupport(diagnosis),
  });

  switch (view.kind) {
    case 'idle':
    case 'busy':
      return null;
    case 'cancelled':
      return { tone: 'plain', title: null, lines: [t('backup.cancelled')], buttons: [] };
    case 'created':
      return createdMessage(
        view.backup,
        { progress, shareable, share, disabled: isDeleting || copyBusy, supportButton },
        t,
      );
    case 'failed': {
      const { failure } = view;
      const { deletionOffer } = input;
      const { title, message, actions, waysOut } = failureMessageOf(
        failure,
        deletionOffer.hasBackup,
        t,
      );
      const handlers: Readonly<
        Record<Exclude<BackupFailureAction, 'delete-previous-backup'>, (() => void) | null>
      > = {
        // A new backup may delete the file the open share dialog still reads.
        retry: progress.state === 'sharing' ? null : create,
        'manage-storage': manageStorage,
        'empty-trash': () => router.push(TRASH_ROUTE),
      };
      const buttons = actions.flatMap(({ action, label }): readonly MessageButton[] => {
        if (action === 'delete-previous-backup') return deletionOffer.buttons;
        const onPress = handlers[action];
        const disabled = action === 'retry' && (copyBusy || isDeleting);
        return onPress === null ? [] : [{ key: action, label, onPress, disabled }];
      });
      const error = { tone: 'error', title, lines: [message] } as const;
      if (!waysOut) {
        // Said, never done here: the app the file was shared with may still be reading it.
        const isFull = actions.some(({ action }) => action === 'manage-storage');
        const lines = [
          ...error.lines,
          ...(isFull ? deletionOffer.lines : []),
          ...(isFull && input.safetyCopyOnDevice ? [t('backup.safety.takesStorage')] : []),
          ...(isFull ? supportFileStorageLines(input.supportFile, t) : []),
        ];
        return { ...error, lines, buttons };
      }
      return { ...error, buttons: [...buttons, supportButton(backupFailureDiagnosis(failure))] };
    }
    case 'start-failed': {
      const { state, repair } = view;
      const { safety, waysOut } = input;
      const hasSafetyBackup =
        waysOut.length > 0 ||
        (safety?.status === 'read' &&
          safety.entries.some(({ canShareAndRestore }) => canShareAndRestore));
      const hasBackup = shareable.length > 0 || hasSafetyBackup;
      // Only once both lists are known to be complete: a backup they could not read is still one.
      const noneFound =
        !hasBackup &&
        kept?.status === 'read' &&
        !kept.mayHideCopies &&
        safety?.status === 'read' &&
        safety.entries.every(({ fingerprint }) => fingerprint !== null);
      const repairFailed = state === 'restore-recovery-failed';
      const diagnosis = repairFailed
        ? failedRepairDiagnosis(repair?.failure ?? null)
        : { code: state };
      const texts = startFailedTexts(state, repair);
      return {
        tone: 'error',
        title: t(texts.title),
        lines: [
          t(texts.message),
          ...(noneFound ? [t('backup.noneFound')] : []),
          ...(repairFailed && hasBackup ? [t('backup.mayLackNewest')] : []),
        ],
        buttons: [supportButton(diagnosis)],
      };
    }
    case 'blocked': {
      const { blocked } = view;
      const { title, message, retry, support } = blockedMessageKeys(blocked.status, 'backup');
      const disabled = progress.state === 'sharing' || copyBusy || isDeleting;
      return {
        tone: 'error',
        title: t(title),
        lines: [t(message)],
        buttons: [
          ...(retry === null ? [] : [{ key: 'retry', label: t(retry), onPress: create, disabled }]),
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

/** That the support data file takes up storage, or only that it may if nobody knows whether it is gone. */
function supportFileStorageLines(
  file: SupportDataOnDevice | null,
  t: TFunction,
): readonly string[] {
  if (file === null) return [];
  return [
    file.status === 'not-deleted' ? t('supportData.mayTakeStorage') : t('supportData.takesStorage'),
  ];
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

/** The ZIPs of the listed backups that can be shared. */
function shareableZipsOf(kept: KeptManualBackups | null): readonly string[] {
  if (kept?.status !== 'read') return [];
  return kept.backups.flatMap(({ shareablePath }) =>
    shareablePath === null ? [] : [shareablePath],
  );
}

/** The previous backups that the message about a new one offers to share itself. */
function previousBackupsOf({
  protectedBackups,
  unprotectedBackups,
}: CreatedBackup): readonly ShareableManualBackup[] {
  return [protectedBackups, unprotectedBackups].flatMap((group) =>
    group === null || typeof group === 'string' || group.shareablePath === null
      ? []
      : [{ takenAt: group.takenAt, shareablePath: group.shareablePath }],
  );
}

/**
 * The ZIPs the message shares itself, so it reports how that went; the list reports the others. A new one
 * whose end was not intact is only in the list, if it reads intact by then.
 */
function zipsOfMessage(view: BackupView): readonly string[] {
  if (view.kind !== 'created') return [];
  const { zipPath, endIntact } = view.backup;
  const previous = previousBackupsOf(view.backup).map(({ shareablePath }) => shareablePath);
  return endIntact ? [zipPath, ...previous] : previous;
}

/** What `createdMessage` needs besides the backup. */
interface CreatedInput {
  readonly progress: ShareProgress;
  /** The ZIPs the list below the message offers to share. */
  readonly shareable: readonly string[];
  readonly share: (zipPath: string) => void;
  /** Whether nothing can be shared right now. */
  readonly disabled: boolean;
  readonly supportButton: () => MessageButton;
}

/**
 * The finished backup with its date, size and missing files, the previous backups kept because of
 * them (ADR-0048 §5) and those it could not check or protect (ADR-0054, addendum point 4) or did not
 * replace because the data was not fully synced (addendum of #425), also after sharing one failed.
 * Those that may come from other data are named only (ADR-0054 §3). If the end of the new file did not
 * read back intact, it says so instead, claims nothing about what is in it and does not offer to
 * share it (ADR-0020, addendum of #665); it points to the intact ones in the list instead.
 */
function createdMessage(
  backup: CreatedBackup,
  { progress, shareable, share, disabled, supportButton }: CreatedInput,
  t: TFunction,
): Message {
  const { zipPath, endIntact, takenAt } = backup;
  const { protectedBackups, otherDataBackups, unprotectedBackups } = backup;
  const lines: string[] = [
    t('backup.created.takenAt', { date: format.dateLong(takenAt) }),
    ...(endIntact ? contentLines(backup, t) : [t('backup.damagedEnd.message')]),
  ];
  // Next to `all` and `not-synced` stands `unprotected.nextAll`, and two instructions would disagree.
  if (!endIntact && typeof unprotectedBackups !== 'string') lines.push(t('backup.damagedEnd.next'));
  if (!endIntact && shareable.some((path) => path !== zipPath)) {
    lines.push(t('backup.damagedEnd.earlierInList'));
  }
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
  const countedUnprotected = typeof unprotectedBackups === 'string' ? null : unprotectedBackups;
  if (countedUnprotected !== null) {
    const { count } = countedUnprotected;
    const moment = momentOf(countedUnprotected.takenAt, t);
    lines.push(t('backup.unprotected.message', { count, moment }));
  }
  const alone =
    protectedBackups === null && otherDataBackups === null && unprotectedBackups === null;
  // Right after the numbers it is about, before any step.
  if (otherDataBackups !== null && (protectedBackups !== null || unprotectedBackups !== null)) {
    lines.push(t('backup.created.severalReasons'));
  }
  if (countedUnprotected !== null) lines.push(t('backup.unprotected.next'));
  if (typeof unprotectedBackups === 'string') {
    lines.push(...noneReplacedLines(unprotectedBackups, backup, t));
  }
  const unprotectedPath = countedUnprotected?.shareablePath ?? null;
  const previous = previousBackupsOf(backup).map(({ takenAt: earlier, shareablePath }) => ({
    zipPath: shareablePath,
    moment: momentOf(earlier, t),
  }));
  if (previous.length > 0) lines.push(t('backup.previous.holdsDeleted'));
  // Never for a protected backup, nor for the new one if the data was not fully synced (ADR-0054,
  // addendum of #438): the next one does not delete it.
  if (unprotectedPath !== null && progress.shared.includes(unprotectedPath)) {
    lines.push(t('backup.unprotected.waitForArrival'));
  } else if (
    endIntact &&
    unprotectedBackups !== 'not-synced' &&
    progress.shared.includes(zipPath)
  ) {
    lines.push(t('backup.created.waitForArrival'));
  }

  const isNew = endIntact && progress.zipPath === zipPath;
  const sharedPrevious = previous.find((earlier) => earlier.zipPath === progress.zipPath);
  // The list says it if the share of any other one failed.
  const shareFailed = progress.state === 'failed' && (isNew || sharedPrevious !== undefined);
  const newFailed = shareFailed && isNew;
  const aloneLabel = newFailed ? t('backup.shareFailed.retry') : t('backup.created.share');
  const shareNew: MessageButton = {
    key: 'share',
    label: alone ? aloneLabel : t('backup.created.shareNew'),
    onPress: () => share(zipPath),
    disabled,
  };
  const buttons = [
    ...(endIntact ? [shareNew] : []),
    ...previous.map((earlier) => ({
      ...sharePreviousButton(earlier.zipPath, earlier.moment, { t, share }),
      disabled,
    })),
    ...(endIntact && unprotectedBackups === null ? [] : [supportButton()]),
  ];
  if (!shareFailed) {
    return endIntact
      ? { tone: 'plain', title: t('backup.created.title'), lines, buttons }
      : { tone: 'error', title: t('backup.damagedEnd.title'), lines, buttons };
  }
  const reason = (): string => {
    if (sharedPrevious !== undefined) {
      return t('backup.shareFailed.previous', { moment: sharedPrevious.moment });
    }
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

/** Why the new backup replaced no previous one at all, and what to do. */
function noneReplacedLines(
  reason: Extract<CreatedBackup['unprotectedBackups'], string>,
  { endIntact, missingFiles }: CreatedBackup,
  t: TFunction,
): readonly string[] {
  if (!endIntact) {
    return [
      reason === 'all' ? t('backup.unprotected.all') : t('backup.unprotected.notSyncedDamagedEnd'),
      t('backup.unprotected.nextAll'),
    ];
  }
  return [
    reason === 'all' ? t('backup.unprotected.all') : t('backup.unprotected.notSynced'),
    missingFiles === 0
      ? t('backup.unprotected.newIsComplete')
      : t('backup.unprotected.newLacksMissingFiles'),
    t('backup.unprotected.nextAll'),
  ];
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
