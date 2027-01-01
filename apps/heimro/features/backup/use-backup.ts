/**
 * The backup screen's state (#284): one backup at a time, its phases, its cancel, how it ended, and
 * sharing it or a previous one. A tap while a backup or a share runs starts nothing.
 *
 * Leaving the screen, also for another tab or a screen on top, cancels a running backup, as its text
 * says: it holds the data lock, and deleting the unencrypted copies in the cache waits for that lock
 * (#322). A cancelled backup leaves the previous one as it was, and one that was already done stays.
 * The user sees which of the two it was after coming back; once the screen is closed, nothing changes
 * it any more.
 */
import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';

import type { RepairProblem } from '../../services/app-start/app-start';
import type { BackupArchiveFailure } from '../../services/backup/backup-archive';
import type { BackupStepsFailure } from '../../services/backup/backup-service';
import type {
  BackupPhase,
  BlockedBackup,
  CreateBackupOutcome,
  CreateBackupRequest,
  CreatedBackup,
  NoBackupReason,
} from '../../services/backup/manual-backup';
import type { SafetyBackup } from '../../services/backup/safety-backup-copy';
import { isPlausibleTime } from '../../services/backup/safety-backup-list';
import type { SupportDataState } from '../../services/backup/support-data';
import type { AskDialog } from '../../services/dialog';
import type { SupportDiagnosis } from '../../services/support/contact-support';
import { nextFrame } from './next-frame';
import type { CopiesBeforeRestoreDeletionService } from './use-copies-before-restore-deletion';
import type { CopiesBeforeRestoreListService } from './use-copies-before-restore-list';
import type { DataFolderDeletionService } from './use-data-folder-deletion';
import type { DataFolderListService } from './use-data-folder-list';
import type { DeletionService } from './use-deletion';
import type { KeptBackupsService } from './use-kept-backups';
import type { RestoreService } from './use-restore';
import type { SafetyBackupService } from './use-safety-backup';
import type { SafetyBackupListService } from './use-safety-backup-list';
import type { SafetyDeletionService } from './use-safety-deletion';
import type { SupportDataService } from './use-support-data';

/** What the screen needs from the device; must be stable. */
export interface BackupService
  extends
    SupportDataService,
    SafetyBackupService,
    SafetyBackupListService,
    SafetyDeletionService,
    KeptBackupsService,
    DeletionService,
    DataFolderListService,
    DataFolderDeletionService,
    CopiesBeforeRestoreListService,
    CopiesBeforeRestoreDeletionService,
    RestoreService {
  /** Why no backup can be made right now, or null if one can. */
  noBackupReason(): NoBackupReason | null;
  /** Creates a manual backup (`createManualBackup`). */
  create(request: CreateBackupRequest): Promise<CreateBackupOutcome>;
  /** Checks the finished manual backup at `zipPath` and opens the share dialog; rejects if it cannot. */
  share(zipPath: string): Promise<void>;
  /**
   * What the app has to say about the start repair, or null: whether only a restart helps, and the
   * step it last failed at, for the email draft.
   */
  repairProblem(): RepairProblem | null;
  /** Opens the email draft; never rejects. */
  contactSupport(diagnosis?: SupportDiagnosis): Promise<void>;
  /**
   * Opens the device's storage settings; false if nothing opened, never rejects. Null where the
   * platform has no way to open them (iOS).
   */
  readonly openStorageSettings: (() => Promise<boolean>) | null;
}

/** Sharing the backups of the message and of the list, one at a time. */
export interface ShareProgress {
  /** Not running, running, or the last try failed. */
  readonly state: 'ready' | 'sharing' | 'failed';
  /** The ZIP of the last try, or null before the first. */
  readonly zipPath: string | null;
  /** The ZIPs whose share dialog opened and closed at least once, so an app may still read them. */
  readonly shared: readonly string[];
}

/** An intact safety backup, as found when the backup failed or could not begin. */
export interface FoundSafetyBackup {
  readonly backup: SafetyBackup;
  /**
   * When it was set aside, ms UTC. Null if it was not, or if its name gives a time that cannot be true, by
   * the rule of the list (`isPlausibleTime`).
   */
  readonly setAsideAt: number | null;
}

/** What the screen shows. */
export type BackupView =
  | { readonly kind: 'idle' }
  | { readonly kind: 'busy'; readonly phase: BackupPhase; readonly cancelling: boolean }
  | { readonly kind: 'cancelled' }
  | {
      readonly kind: 'created';
      readonly backup: CreatedBackup;
    }
  | {
      readonly kind: 'failed';
      readonly failure: BackupStepsFailure;
      /**
       * The intact safety backups for the ways out, each shared as a one-time copy (ADR-0044). Those the
       * list of the screen shares are offered only there (#514).
       */
      readonly safetyBackups: readonly FoundSafetyBackup[];
    }
  | {
      readonly kind: 'blocked';
      readonly blocked: BlockedBackup;
      readonly safetyBackups: readonly FoundSafetyBackup[];
    }
  /** The app could not open the data at its start, but what is left on the device can be shared. */
  | {
      readonly kind: 'start-failed';
      readonly state: StartFailedState;
      /** With the state `restore-recovery-failed`: the problem of the repair. */
      readonly repair: RepairProblem | null;
      readonly safetyBackups: readonly FoundSafetyBackup[];
    }
  | {
      readonly kind: 'unavailable';
      readonly reason: Exclude<NoBackupReason, StartFailedState>;
      /**
       * That of an unfinished restore can be the only copy here too, and no list has it (#702). None while an
       * operation hangs: the copy would wait for its data lock, and a hanging restore may still write the ZIP.
       */
      readonly safetyBackups: readonly FoundSafetyBackup[];
    };

/** The failed starts whose ways out the screen offers at once (ADR-0051). */
export type StartFailedState = Extract<NoBackupReason, SupportDataState>;

/** The state and what the screen's buttons do. */
export interface BackupState {
  readonly view: BackupView;
  readonly progress: ShareProgress;
  readonly create: () => void;
  readonly cancel: () => void;
  /** Drops the message about a created backup: it also names earlier ones, and one was deleted now. */
  readonly forgetCreated: () => void;
  /** Shows that a backup or restore hangs, once a share could not get its copy because of that (#709). */
  readonly showStuck: () => void;
  /** Asks again whether a backup is possible, after a restore that can have closed the database (#516). */
  readonly reload: () => void;
  /** Shares the backup at `zipPath`, one that `view` or the list of backups offers. */
  readonly share: (zipPath: string) => void;
}

/**
 * How a backup that threw is shown: `create` only throws for a bug in a port, after the partial
 * files were deleted, so it gets the general message with a retry and the ways out.
 */
const UNEXPECTED_FAILURE: BackupArchiveFailure = Object.freeze({
  code: 'archive-failed',
  step: 'B8',
  reason: 'error',
});

const NOT_SHARED: ShareProgress = Object.freeze({ state: 'ready', zipPath: null, shared: [] });

const WORKING: BackupView = Object.freeze({ kind: 'busy', phase: 'working', cancelling: false });

function initialView(service: BackupService): BackupView {
  const reason = service.noBackupReason();
  return reason === null ? { kind: 'idle' } : unavailableView(reason, service);
}

function unavailableView(reason: NoBackupReason, service: BackupService): BackupView {
  if (reason !== 'data-folder-unexpected' && reason !== 'restore-recovery-failed') {
    return {
      kind: 'unavailable',
      reason,
      safetyBackups: reason === 'check-stuck' ? [] : foundSafetyBackups(service),
    };
  }
  return {
    kind: 'start-failed',
    state: reason,
    repair: reason === 'restore-recovery-failed' ? service.repairProblem() : null,
    safetyBackups: foundSafetyBackups(service),
  };
}

function foundSafetyBackups(service: BackupService): readonly FoundSafetyBackup[] {
  const now = Date.now();
  return service.finishedSafetyBackups().map((backup) => ({
    backup,
    setAsideAt:
      typeof backup === 'object' && isPlausibleTime(backup.keptAt, now) ? backup.keptAt : null,
  }));
}

function viewOf(outcome: CreateBackupOutcome, service: BackupService): BackupView {
  switch (outcome.status) {
    case 'created':
      return { kind: 'created', backup: outcome.backup };
    case 'cancelled':
      return { kind: 'cancelled' };
    case 'failed': {
      const safetyBackups = foundSafetyBackups(service);
      return { kind: 'failed', failure: outcome.failure, safetyBackups };
    }
    case 'unavailable':
      return unavailableView(outcome.reason, service);
    case 'restart-required':
    case 'cleanup-failed':
      return { kind: 'blocked', blocked: outcome, safetyBackups: foundSafetyBackups(service) };
  }
}

export function useBackup(service: BackupService, ask: AskDialog): BackupState {
  const [view, setView] = useState<BackupView>(() => initialView(service));
  const [progress, setProgress] = useState<ShareProgress>(NOT_SHARED);
  /** The cancel signal of the running backup, or null; a ref, so a second tap sees it at once. */
  const running = useRef<{ aborted: boolean } | null>(null);
  const sharing = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (running.current !== null) running.current.aborted = true;
      running.current = null;
    };
  }, []);

  const create = useCallback(() => {
    if (running.current !== null || sharing.current) return;
    const signal = { aborted: false };
    running.current = signal;
    const isCurrent = (): boolean => running.current === signal;
    const end = (next: BackupView): void => {
      if (!isCurrent()) return;
      running.current = null;
      setView(next);
      // An app may still read what was shared before, as long as that backup is there. A new one can
      // leave it, so the list decides, which shows what is left.
      setProgress(({ shared }) => ({ ...NOT_SHARED, shared }));
    };
    setView(WORKING);
    const request: CreateBackupRequest = {
      signal,
      ask,
      onPhase: (phase) => {
        if (isCurrent()) setView({ kind: 'busy', phase, cancelling: signal.aborted });
      },
      onStuck: () => end(unavailableView('check-stuck', service)),
    };
    // The first steps block the JS thread, so the screen draws its busy state before them.
    void nextFrame()
      .then(() => service.create(request))
      .then(
        (outcome) => outcome,
        (): CreateBackupOutcome => ({ status: 'failed', failure: UNEXPECTED_FAILURE }),
      )
      .then((outcome) => {
        if (isCurrent()) end(viewOf(outcome, service));
      });
  }, [service, ask]);

  const cancel = useCallback(() => {
    if (running.current === null) return;
    running.current.aborted = true;
    setView((shown) => (shown.kind === 'busy' ? { ...shown, cancelling: true } : shown));
  }, []);
  // The cleanup runs when the screen loses the focus.
  useFocusEffect(useCallback(() => cancel, [cancel]));

  const share = useCallback(
    (zipPath: string) => {
      if (sharing.current || running.current !== null) return;
      sharing.current = true;
      const show = (state: ShareProgress['state']): void => {
        if (!mounted.current) return;
        setProgress(({ shared }) => ({
          state,
          zipPath,
          shared: state === 'ready' ? [...shared, zipPath] : shared,
        }));
      };
      show('sharing');
      void service
        .share(zipPath)
        .then(
          () => show('ready'),
          () => show('failed'),
        )
        .finally(() => {
          sharing.current = false;
        });
    },
    [service],
  );

  const forgetCreated = useCallback(() => {
    setView((shown) => (shown.kind === 'created' ? { kind: 'idle' } : shown));
  }, []);

  const showStuck = useCallback(() => setView(unavailableView('check-stuck', service)), [service]);

  const reload = useCallback(() => setView(initialView(service)), [service]);

  return { view, progress, create, cancel, forgetCreated, showStuck, reload, share };
}
