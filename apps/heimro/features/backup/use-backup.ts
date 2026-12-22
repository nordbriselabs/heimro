/**
 * The backup screen's state (#284): one backup at a time, its phases, its cancel, how it ended, and
 * sharing the finished one. A tap while a backup or a share runs starts nothing. Leaving the screen
 * cancels a running backup, and whatever ends after that changes nothing any more.
 */
import { useCallback, useEffect, useRef, useState } from 'react';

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
import type { AskDialog } from '../../services/dialog';
import type { SupportDiagnosis } from '../../services/support/contact-support';

/** What the screen needs from the device; must be stable. */
export interface BackupService {
  /** Why no backup can be made right now, or null if one can. */
  noBackupReason(): NoBackupReason | null;
  /** Creates a manual backup (`createManualBackup`). */
  create(request: CreateBackupRequest): Promise<CreateBackupOutcome>;
  /** Checks the finished backup at `zipPath` and opens the share dialog; rejects if it cannot. */
  share(zipPath: string): Promise<void>;
  /** Opens the email draft; never rejects. */
  contactSupport(diagnosis?: SupportDiagnosis): Promise<void>;
  /**
   * Opens the device's storage settings; false if nothing opened, never rejects. Null where the
   * platform has no way to open them (iOS).
   */
  readonly openStorageSettings: (() => Promise<boolean>) | null;
}

/** Sharing the finished backup: not running, running, or the last try failed. */
export type ShareState = 'ready' | 'sharing' | 'failed';

/** What the screen shows. */
export type BackupView =
  | { readonly kind: 'idle' }
  | { readonly kind: 'busy'; readonly phase: BackupPhase; readonly cancelling: boolean }
  | { readonly kind: 'cancelled' }
  | {
      readonly kind: 'created';
      readonly backup: CreatedBackup;
      readonly share: ShareState;
      /** The share dialog opened and closed at least once, so an app may still read the ZIP. */
      readonly shared: boolean;
    }
  | { readonly kind: 'failed'; readonly failure: BackupStepsFailure }
  | { readonly kind: 'blocked'; readonly blocked: BlockedBackup }
  | { readonly kind: 'unavailable'; readonly reason: NoBackupReason };

/** The state and what the screen's buttons do. */
export interface BackupState {
  readonly view: BackupView;
  readonly create: () => void;
  readonly cancel: () => void;
  readonly share: () => void;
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

const WORKING: BackupView = Object.freeze({ kind: 'busy', phase: 'working', cancelling: false });

/** Resolves on the next macrotask, after React had the chance to draw. */
function nextFrame(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function initialView(service: BackupService): BackupView {
  const reason = service.noBackupReason();
  return reason === null ? { kind: 'idle' } : { kind: 'unavailable', reason };
}

function viewOf(outcome: CreateBackupOutcome): BackupView {
  switch (outcome.status) {
    case 'created':
      return { kind: 'created', backup: outcome.backup, share: 'ready', shared: false };
    case 'cancelled':
      return { kind: 'cancelled' };
    case 'failed':
      return { kind: 'failed', failure: outcome.failure };
    case 'unavailable':
      return { kind: 'unavailable', reason: outcome.reason };
    case 'restart-required':
    case 'cleanup-failed':
      return { kind: 'blocked', blocked: outcome };
  }
}

export function useBackup(service: BackupService, ask: AskDialog): BackupState {
  const [view, setView] = useState<BackupView>(() => initialView(service));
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
    };
    setView(WORKING);
    const request: CreateBackupRequest = {
      signal,
      ask,
      onPhase: (phase) => {
        if (isCurrent()) setView({ kind: 'busy', phase, cancelling: signal.aborted });
      },
      onStuck: () => end({ kind: 'unavailable', reason: 'check-stuck' }),
    };
    // The first steps block the JS thread, so the screen draws its busy state before them.
    void nextFrame()
      .then(() => service.create(request))
      .then(
        (outcome) => end(viewOf(outcome)),
        () => end({ kind: 'failed', failure: UNEXPECTED_FAILURE }),
      );
  }, [service, ask]);

  const cancel = useCallback(() => {
    if (running.current === null) return;
    running.current.aborted = true;
    setView((shown) => (shown.kind === 'busy' ? { ...shown, cancelling: true } : shown));
  }, []);

  const zipPath = view.kind === 'created' ? view.backup.zipPath : null;
  const share = useCallback(() => {
    if (zipPath === null || sharing.current || running.current !== null) return;
    sharing.current = true;
    const show = (state: ShareState): void => {
      if (!mounted.current) return;
      setView((shown) =>
        shown.kind === 'created'
          ? { ...shown, share: state, shared: shown.shared || state === 'ready' }
          : shown,
      );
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
  }, [service, zipPath]);

  return { view, create, cancel, share };
}
