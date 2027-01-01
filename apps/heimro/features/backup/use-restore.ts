/**
 * Restoring from the backup screen: a file from the file dialog (#516) or a backup of its lists (#517). Both
 * take the same way: the confirmation, and the start of the restore, which then lies over all screens until
 * its result was confirmed (`restore-cover.tsx`).
 *
 * The copy of the chosen file is an unencrypted backup. Leaving the screen, also for another tab or because
 * the restore builds the screens anew, calls off what has not started and gives the copy up; it is deleted
 * at once, or when the running restore has ended (`backup-file-choice.ts`). So has "Abbrechen", and so has a
 * no to the confirmation.
 *
 * "Erneut versuchen" starts again from the same copy. If that was given up, the user is asked to choose the
 * file again. The copy stays only while such a button is there (#719): every other way on from a result, a
 * new backup and the next file dialog give it up, which also frees the space they may need.
 *
 * A backup of the lists has no copy. It is read where it lies, and nothing here gives it up. If it is gone or
 * changed, nothing starts and the lists are read again. "Erneut versuchen" on screens built anew asks again.
 *
 * Where the app found no data (ADR-0057) it is the same way with another question and another start (#518),
 * for a file and for a backup of the lists, which that restore only reads as well (§6).
 */
import { router, useFocusEffect } from 'expo-router';
import type { TFunction } from 'i18next';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { format } from '../../i18n/format';
import type { BackupFileChoice, ChosenBackupFile } from '../../services/backup/backup-file-choice';
import { reportBackupInDevelopment } from '../../services/backup/backup-service';
import type {
  LiveRestoreResult,
  StartLiveRestoreRequest,
} from '../../services/backup/expo-restore';
import type { KeptManualBackups } from '../../services/backup/kept-manual-backups';
import {
  ListedBackupChangedError,
  restoreSourceOf,
  type ListedBackup,
} from '../../services/backup/listed-backup';
import { confirmRestore } from '../../services/backup/restore-confirmation';
import { offersRetry } from '../../services/backup/restore-result-message';
import {
  confirmRestoreWithoutData,
  type RestoreWithoutDataChoice,
} from '../../services/backup/restore-without-data-confirmation';
import type { SafetyBackupEntry, SafetyBackupList } from '../../services/backup/safety-backup-list';
import { ZipNotShareableError } from '../../services/backup/shareable-zip';
import type { RestoreCallerActions } from '../../services/backup/shown-restore';
import { SUPPORT_DATA_STATES, type SupportDataState } from '../../services/backup/support-data';
import type { AskDialog } from '../../services/dialog';
import type { FilePickFailure } from '../../services/files/expo-document-picker';
import { TRASH_ROUTE } from '../more/more-screen';
import { nameOfListedBackup } from './listed-backup-name';
import { momentOf } from './moment';
import { nextFrame } from './next-frame';
import {
  onRestoreFollowUp,
  requestRestoreFollowUp,
  takeRestoreFollowUp,
} from './restore-follow-up';
import type { KeptBackupsService } from './use-kept-backups';
import type { SafetyBackupCopyOnDevice, SafetyBackupService } from './use-safety-backup';
import type { SafetyBackupListService } from './use-safety-backup-list';

/** What restoring needs from the device; must be stable. */
export interface RestoreService
  extends
    Omit<SafetyBackupService, 'finishedSafetyBackups'>,
    SafetyBackupListService,
    Pick<KeptBackupsService, 'keptBackups'> {
  /** Whether a restore may be offered now (`liveRestoreIsOffered`). */
  isRestoreOffered(): boolean;
  /** The same for the restore without existing data (`liveRestoreWithoutDataIsOffered`); never both. */
  isRestoreWithoutDataOffered(): boolean;
  /** A new choice of a file, for one stay on the screen (`createLiveBackupFileChoice`). */
  createFileChoice(): BackupFileChoice;
  /** A backup of the lists to restore, or null if it is gone or changed (`takeLiveListedBackup`). */
  takeListedBackup(listed: ListedBackup): ChosenBackupFile | null;
  /** Starts the restore, or returns null if it starts nothing (`startLiveRestore`). */
  startRestore(
    request: Pick<StartLiveRestoreRequest, 'picked' | 'source'>,
    actions: RestoreCallerActions,
  ): Promise<LiveRestoreResult | null> | null;
  /** The same for the restore without existing data (`startLiveRestoreWithoutData`). */
  startRestoreWithoutData(
    request: Pick<StartLiveRestoreRequest, 'picked'>,
    actions: RestoreCallerActions,
  ): Promise<LiveRestoreResult | null> | null;
  /** The user left the screen: the next failure counts as the first (`forgetRestoreFailures`). */
  forgetRestoreFailures(): void;
}

/** Which restore the screen offers: one that replaces data, or one where there is none (ADR-0057). */
export type OfferedRestore = 'replace' | 'without-data';

/** Which restore may be offered now, or null. Asks the device on every call. */
export function offeredRestore(
  service: Pick<RestoreService, 'isRestoreOffered' | 'isRestoreWithoutDataOffered'>,
): OfferedRestore | null {
  if (service.isRestoreOffered()) return 'replace';
  return service.isRestoreWithoutDataOffered() ? 'without-data' : null;
}

/** How far the restore is, as far as the screen shows it. */
export type RestoreView =
  | { readonly kind: 'idle' }
  /** The file dialog is open, or the chosen file is being copied. */
  | { readonly kind: 'choosing' }
  /** The confirmation is prepared or asked. */
  | { readonly kind: 'confirming' }
  /** A safety backup is copied to share it before the restore. */
  | { readonly kind: 'copying' }
  /** From the start of the restore until it ended; it lies over this screen. */
  | { readonly kind: 'running' }
  | { readonly kind: 'not-picked'; readonly failure: FilePickFailure }
  /** Nothing started and nothing was changed; the file is still there. */
  | { readonly kind: 'not-started' }
  /** The backup of the lists is gone, changed or unreadable: nothing started, the lists are read again. */
  | { readonly kind: 'listed-changed' }
  /**
   * It failed for too little storage, and the user wants to delete a backup (#291). `listed`: the backup of
   * the lists that the restore was reading, or null for a picked file. `hasFile`: `retry` can start with it
   * again. If not, the copy of a picked file was given up when the restore built the screens anew, and
   * `choose` helps; a backup of the lists is gone, changed or unreadable, and the lists help (#723).
   */
  | {
      readonly kind: 'storage-full';
      readonly hasFile: boolean;
      readonly listed: ListedBackup | null;
    };

/** The state and what the screen's buttons do. */
export interface RestoreControl {
  readonly view: RestoreView;
  /** Whether nothing else of the screen may start: a backup, a share, a copy or a delete. */
  readonly isBusy: boolean;
  /** The failure of the last restore that the user wants to share support data for, or null. */
  readonly supportState: SupportDataState | null;
  /** Opens the file dialog; does nothing while something else of the screen runs. */
  readonly choose: () => void;
  /** Asks and restores a backup of the lists; does nothing while something else of the screen runs. */
  readonly restoreListed: (listed: ListedBackup) => void;
  /** After `not-started` and `storage-full` with a file: asks and starts again with the same file. */
  readonly retry: () => void;
  /** Calls off what has not started yet and gives the file up. */
  readonly cancel: () => void;
  /** Drops the last message and the file it offered to try again, for a new backup. */
  readonly clear: () => void;
}

/** What the screen passes. */
export interface UseRestoreOptions {
  readonly service: RestoreService;
  readonly ask: AskDialog;
  /** Whether a backup, a copy, a share or a delete runs right now. */
  readonly isBlocked: () => boolean;
  /** Whether there is a backup besides `listed` to propose for deletion if storage runs out. */
  readonly hasDeletionOffer: (listed: ListedBackup | null) => boolean;
  /** A restore is prepared or started: what the screen says about earlier deletes is out of date. */
  readonly onBegin: () => void;
  /** The copy of a safety backup made here, or null once an earlier one is deleted for it. */
  readonly onSafetyCopy: (copy: SafetyBackupCopyOnDevice | null) => void;
  /** A restore ended and left the screen as it was: what it knew of the device may be out of date. */
  readonly onEnded: () => void;
  /** A backup was no longer as its list shows it: the lists are out of date. */
  readonly onListedChanged: () => void;
  /** Brings the upper part of the screen into view. */
  readonly onShowTop: () => void;
  /** Brings the lists of the backups into view. */
  readonly onShowLists: () => void;
  /** Brings the message about the restore into view (`RestoreSection`). */
  readonly onShowMessage: () => void;
}

/** What the user restores. */
interface Target {
  readonly file: ChosenBackupFile;
  /** The backup of the lists that `file` reads, or null if the file dialog gave it. */
  readonly listed: ListedBackup | null;
  /**
   * The kind of the restore, from the tap on. The question and the start go by it and never look again: if
   * the state changed meanwhile, the restore is refused instead of doing what the user did not confirm.
   */
  readonly withoutData: boolean;
}

/** One stay of the user on the screen, or until "Abbrechen". Whatever outlives it changes nothing. */
interface Visit {
  aborted: boolean;
  isRunning: boolean;
  readonly choice: BackupFileChoice;
  /** What `retry` starts after `not-started` and `storage-full`. */
  target: Target | null;
}

/** Called off from the start, so the list comes without its slow search for missing files. */
const WITHOUT_SEARCH = Object.freeze({ aborted: true });
const UNREADABLE: KeptManualBackups = Object.freeze({ status: 'unreadable' });

const IDLE: RestoreView = Object.freeze({ kind: 'idle' });

const BUSY_KINDS: ReadonlySet<RestoreView['kind']> = new Set([
  'choosing',
  'confirming',
  'copying',
  'running',
]);

export function useRestore(options: UseRestoreOptions): RestoreControl {
  const { service, ask } = options;
  const { t } = useTranslation();
  const [view, setView] = useState<RestoreView>(IDLE);
  const [supportState, setSupportState] = useState<SupportDataState | null>(null);
  const current = useRef<Visit | null>(null);
  const latest = useRef(options);
  useEffect(() => {
    latest.current = options;
  });

  /** Ends the visit and gives its file up. */
  const end = useCallback((): void => {
    const visit = current.current;
    current.current = null;
    if (visit === null) return;
    visit.aborted = true;
    visit.choice.leave();
  }, []);
  const begin = useCallback((): Visit => {
    const visit: Visit = {
      aborted: false,
      isRunning: false,
      choice: service.createFileChoice(),
      target: null,
    };
    current.current = visit;
    return visit;
  }, [service]);
  const cancel = useCallback((): void => {
    end();
    begin();
    setView(IDLE);
  }, [begin, end]);

  // The cleanup runs when the screen loses the focus, and when it is taken down.
  useFocusEffect(
    useCallback(() => {
      begin();
      return () => {
        end();
        setView(IDLE);
        setSupportState(null);
        service.forgetRestoreFailures();
      };
    }, [service, begin, end]),
  );

  /** Nothing started; `target` stays for `retry`. */
  const tellNotStarted = useCallback((visit: Visit, target: Target): void => {
    visit.isRunning = false;
    visit.target = target;
    if (visit.aborted) return;
    setView({ kind: 'not-started' });
    // The lists, where the user tapped, are somewhere else.
    if (target.listed !== null) latest.current.onShowMessage();
  }, []);
  const tellListedChanged = useCallback((visit: Visit): void => {
    visit.isRunning = false;
    visit.target = null;
    if (visit.aborted) return;
    setView({ kind: 'listed-changed' });
    latest.current.onListedChanged();
    latest.current.onShowMessage();
  }, []);

  const start = useCallback(
    (visit: Visit, target: Target): void => {
      const { file, listed, withoutData } = target;
      const show = (next: RestoreView): void => {
        if (!visit.aborted) setView(next);
      };
      let last: LiveRestoreResult | null = null;
      latest.current.onBegin();
      /** A way on that does not come back to the file. */
      const withoutFile = (goOn?: () => void) => (): void => {
        giveUpFile(visit);
        goOn?.();
      };
      const actions: RestoreCallerActions = {
        continue: withoutFile(),
        retry: () => {
          // The screens were built anew: the one in front now asks again and shows how it goes.
          if (listed !== null && visit.aborted) {
            requestRestoreFollowUp({ kind: 'restore-listed', listed });
            return;
          }
          // Asked once already, and nothing was changed since.
          start(visit, target);
        },
        'pick-again': withoutFile(chooseAgain),
        'pick-other-copy': withoutFile(chooseAgain),
        'pick-other-file': withoutFile(chooseAgain),
        'empty-trash': withoutFile(() => router.push(TRASH_ROUTE)),
        'share-backups': withoutFile(() => requestRestoreFollowUp({ kind: 'show-backups' })),
        'share-support-data': withoutFile(() => {
          const state = supportStateOf(last);
          requestRestoreFollowUp(
            state === null ? { kind: 'show-backups' } : { kind: 'offer-support-data', state },
          );
        }),
        // A restore that ends before the exchange leaves every backup there, so this still holds then.
        // Without existing data each backup on the device may be the last copy, so the app proposes none.
        ...(!withoutData && latest.current.hasDeletionOffer(listed)
          ? {
              'delete-previous-backup': () => {
                visit.target = target;
                requestRestoreFollowUp({ kind: 'offer-deletion', listed });
              },
            }
          : {}),
        // Its presence also tells the message that it is a backup of the lists (#723).
        ...(listed === null
          ? {}
          : { 'pick-from-list': () => requestRestoreFollowUp({ kind: 'show-lists' }) }),
      };
      let hasRun = false;
      let restore: Promise<LiveRestoreResult | null> | null = null;
      try {
        restore = file.restore(
          (picked) => {
            hasRun = true;
            return withoutData
              ? service.startRestoreWithoutData({ picked }, actions)
              : service.startRestore({ picked, source: restoreSourceOf(listed) }, actions);
          },
          (result) => offersRetry({ result, withoutData }, textsOf(t)),
        );
      } catch (error) {
        if (error instanceof ListedBackupChangedError) {
          tellListedChanged(visit);
          return;
        }
        // Nothing started; the copy stays.
      }
      if (restore === null) {
        if (hasRun) {
          tellNotStarted(visit, target);
          return;
        }
        // Without a call the copy was given up: the restore before built the screens anew.
        visit.isRunning = false;
        void askToChooseAgain(ask, t);
        return;
      }
      visit.isRunning = true;
      show({ kind: 'running' });
      const ended = (result: LiveRestoreResult | null): void => {
        last = result;
        visit.isRunning = false;
        if (visit.aborted) return;
        setView(IDLE);
        latest.current.onEnded();
      };
      void restore.then(ended, () => ended(null));
    },
    [service, ask, t, tellNotStarted, tellListedChanged],
  );

  const confirmAndStart = useCallback(
    async (visit: Visit, target: Target): Promise<void> => {
      const show = (next: RestoreView): void => {
        if (!visit.aborted) setView(next);
      };
      show({ kind: 'confirming' });
      const { listed: backup } = target;
      const listed =
        backup === null
          ? null
          : {
              backup,
              nameIn: (safety: SafetyBackupList) => nameOfListedBackup(backup, safety, t),
              readKeptBackups: () => service.keptBackups(WITHOUT_SEARCH).catch(() => UNREADABLE),
            };
      const shared = { listed, ask, signal: visit, texts: textsOf(t) };
      const askToReplace = async (): Promise<RestoreWithoutDataChoice> => {
        const safety = safetyBackupOf(visit, latest.current, show);
        const isConfirmed = await confirmRestore({
          ...shared,
          source: restoreSourceOf(target.listed),
          readSafetyBackups: safety.read,
          shareSafetyBackup: safety.share,
          report: reportBackupInDevelopment,
        });
        return isConfirmed ? 'restore' : 'cancel';
      };
      let choice: RestoreWithoutDataChoice;
      try {
        choice = target.withoutData
          ? await confirmRestoreWithoutData({
              ...shared,
              readSafetyBackups: () => service.safetyBackups(),
            })
          : await askToReplace();
      } catch {
        tellNotStarted(visit, target);
        return;
      }
      if (visit.aborted) return;
      if (choice === 'restore') {
        start(visit, target);
        return;
      }
      cancel();
      // The ways to share stand there.
      if (choice === 'share') latest.current.onShowTop();
    },
    [service, ask, cancel, start, t, tellNotStarted],
  );

  const choose = useCallback((): void => {
    const visit = current.current;
    if (visit === null || visit.isRunning || latest.current.isBlocked()) return;
    const offered = offeredRestore(service);
    if (offered === null) return;
    const withoutData = offered === 'without-data';
    visit.isRunning = true;
    giveUpFile(visit);
    latest.current.onBegin();
    setSupportState(null);
    setView({ kind: 'choosing' });
    void (async () => {
      const chosen = await visit.choice.choose();
      if (visit.aborted) return;
      if (chosen.kind === 'chosen') {
        return confirmAndStart(visit, { file: chosen.file, listed: null, withoutData });
      }
      visit.isRunning = false;
      setView(chosen.kind === 'failed' ? { kind: 'not-picked', failure: chosen.failure } : IDLE);
    })();
  }, [service, confirmAndStart]);

  const restoreListed = useCallback(
    (listed: ListedBackup): void => {
      const before = current.current;
      if (before === null || before.isRunning || latest.current.isBlocked()) return;
      const offered = offeredRestore(service);
      if (offered === null) return;
      // The unencrypted copy of a file chosen before is not needed any more.
      end();
      const visit = begin();
      visit.isRunning = true;
      latest.current.onBegin();
      setSupportState(null);
      const target = takeListed(service, listed, offered === 'without-data');
      if (target === null) tellListedChanged(visit);
      else void confirmAndStart(visit, target);
    },
    [service, begin, end, confirmAndStart, tellListedChanged],
  );

  const retry = useCallback((): void => {
    const visit = current.current;
    const target = visit?.target ?? null;
    if (visit === null || target === null) return;
    if (visit.isRunning || latest.current.isBlocked()) return;
    visit.isRunning = true;
    void confirmAndStart(visit, target);
  }, [confirmAndStart]);

  // After the effect above, so there is a visit.
  useFocusEffect(
    useCallback(() => {
      const take = (): void => {
        const followUp = takeRestoreFollowUp();
        if (followUp === null) return;
        if (followUp.kind === 'choose-file') {
          choose();
          return;
        }
        if (followUp.kind === 'restore-listed') {
          restoreListed(followUp.listed);
          return;
        }
        if (followUp.kind === 'show-lists') {
          latest.current.onShowLists();
          return;
        }
        if (followUp.kind === 'offer-support-data') setSupportState(followUp.state);
        if (followUp.kind === 'offer-deletion') {
          const { listed } = followUp;
          const visit = current.current;
          // Only the visit that started the restore has a picked file; one of the lists is still there. Only
          // a restore that replaces data leads here.
          if (visit !== null && listed !== null)
            visit.target ??= takeListed(service, listed, false);
          const hasFile = (visit?.target ?? null) !== null;
          setView({ kind: 'storage-full', hasFile, listed });
        }
        latest.current.onShowTop();
      };
      take();
      return onRestoreFollowUp(take);
    }, [service, choose, restoreListed]),
  );

  const clear = useCallback((): void => {
    const visit = current.current;
    // While something runs, its view stays, and so does its file.
    if (visit !== null && !visit.isRunning) giveUpFile(visit);
    setSupportState(null);
    setView((shown) => (BUSY_KINDS.has(shown.kind) ? shown : IDLE));
  }, []);

  const isBusy = BUSY_KINDS.has(view.kind);
  return { view, isBusy, supportState, choose, restoreListed, retry, cancel, clear };
}

/**
 * No button leads to the file of `visit` any more, so its unencrypted copy goes, at once or when the restore
 * that reads it has ended. A backup of the lists has no copy and stays.
 */
function giveUpFile(visit: Visit): void {
  visit.target = null;
  visit.choice.giveUp();
}

/** A backup of the lists to restore, or null if it is gone, changed or cannot be read. */
function takeListed(
  service: RestoreService,
  listed: ListedBackup,
  withoutData: boolean,
): Target | null {
  try {
    const file = service.takeListedBackup(listed);
    return file === null ? null : { file, listed, withoutData };
  } catch {
    // A wiring error, whose text may hold a path.
    return null;
  }
}

const chooseAgain = (): void => requestRestoreFollowUp({ kind: 'choose-file' });

/** What the texts of a restore are built with. */
function textsOf(t: TFunction) {
  return {
    t,
    formatNumber: format.number,
    formatMoment: (ms: number): string => momentOf(ms, t),
  };
}

/** What support data is written for after `result`, or null if its failure has none. */
function supportStateOf(result: LiveRestoreResult | null): SupportDataState | null {
  if (result?.outcome.status !== 'failed') return null;
  const { code } = result.outcome.failure;
  return SUPPORT_DATA_STATES.find((state) => state === code) ?? null;
}

/** Says that the file has to be chosen again, and opens the file dialog if the user wants to. */
async function askToChooseAgain(ask: AskDialog, t: TFunction): Promise<void> {
  const choice = await ask({
    title: t('backup.restore.fileGone.title'),
    message: t('backup.restore.fileGone.message'),
    buttons: [
      { choice: 'cancel', label: t('backup.cancel'), style: 'cancel' },
      { choice: 'choose', label: t('backupFilePick.action.pickAgain'), style: 'default' },
    ],
    dismissChoice: 'cancel',
  });
  if (choice === 'choose') chooseAgain();
}

/**
 * The safety backups for one confirmation. It shares exactly the `safety.zip` that the question describes.
 * "Erneut teilen" shares the same copy: making a new one deletes the last, which the target app may still be
 * reading. Only a copy that cannot be shared any more is made anew.
 */
function safetyBackupOf(
  visit: Visit,
  { service, onSafetyCopy }: UseRestoreOptions,
  show: (view: RestoreView) => void,
): { readonly read: () => Promise<SafetyBackupList>; readonly share: () => Promise<void> } {
  let shown: SafetyBackupEntry | undefined;
  let copied: string | null = null;
  const noteCopy = (copy: SafetyBackupCopyOnDevice | null): void => {
    if (!visit.aborted) onSafetyCopy(copy);
  };
  const copy = async (): Promise<string | null> => {
    show({ kind: 'copying' });
    try {
      // The first steps block the JS thread, so the screen draws its busy state before them.
      await nextFrame();
      if (visit.aborted) return null;
      noteCopy(null);
      return await service.copySafetyBackup('safety', visit, shown);
    } finally {
      show({ kind: 'confirming' });
    }
  };
  return {
    read: async () => {
      const list = await service.safetyBackups();
      shown =
        list.status === 'read' ? list.entries.find(({ backup }) => backup === 'safety') : undefined;
      return list;
    },
    share: async () => {
      if (copied === null) {
        copied = await copy();
        if (copied === null) return;
        if (visit.aborted) {
          // Finished in the moment of "Abbrechen": nobody waits for it any more.
          void service.discardSafetyBackupCopy();
          return;
        }
        noteCopy({ shared: false });
      }
      try {
        await service.shareSafetyBackupCopy(copied, visit);
      } catch (error) {
        if (error instanceof ZipNotShareableError) copied = null;
        throw error;
      }
      noteCopy({ shared: true });
    },
  };
}
