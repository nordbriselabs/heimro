/**
 * Sharing a safety backup from the backup screen (#284, ADR-0044): makes a verified one-time copy and
 * opens the share dialog for it. The copy is an unencrypted full backup, so it is deleted as soon as
 * the user leaves the screen, also for another tab or a screen on top. A copy still being made then
 * stops, and nothing is shared any more.
 */
import { useFocusEffect } from 'expo-router';
import { useCallback, useRef, useState } from 'react';

import type { CancelSignal } from '../../services/backup/backup-service';
import type { ShownZip } from '../../services/backup/expo-safety-backup-copy';
import {
  SafetyBackupCopyError,
  type SafetyBackup,
  type SafetyBackupCopyFailure,
} from '../../services/backup/safety-backup-copy';
import { CheckStuckError } from '../../services/backup/stuck-check';
import { nextFrame } from './next-frame';

/** What sharing a safety backup needs from the device; must be stable. */
export interface SafetyBackupService {
  /** The safety backups on the device whose ZIP is intact; never throws. */
  finishedSafetyBackups(): readonly SafetyBackup[];
  /**
   * Makes a new copy of `backup`, after deleting the previous one, and resolves with its path, or with
   * null if `signal` was aborted before. With `shown`, only of the very ZIP the screen showed.
   *
   * @throws {SafetyBackupCopyError} if there is no copy; nothing of it stays then.
   * @throws {CheckStuckError} if a backup or restore hangs, also while the copy waits for it.
   */
  copySafetyBackup(
    backup: SafetyBackup,
    signal: CancelSignal,
    shown?: ShownZip,
  ): Promise<string | null>;
  /**
   * Checks the copy at `zipPath` and opens the share dialog, unless `signal` is aborted by then;
   * rejects if it cannot.
   */
  shareSafetyBackupCopy(zipPath: string, signal: CancelSignal): Promise<void>;
  /** Deletes the copy, after one still being made; never rejects. */
  discardSafetyBackupCopy(): Promise<void>;
}

/** How far sharing a safety backup is. */
export type SafetyBackupProgress =
  | { readonly kind: 'none' }
  | { readonly kind: 'copying' }
  | { readonly kind: 'sharing' }
  | { readonly kind: 'not-copied'; readonly failure: SafetyBackupCopyFailure }
  | { readonly kind: 'not-shared' };

/** A finished copy that lies in the cache until the user leaves the screen. */
export interface SafetyBackupCopyOnDevice {
  /** Whether a share dialog opened and closed for it, so an app may still be reading it. */
  readonly shared: boolean;
}

/** The progress, the copy and what the buttons do. */
export interface SafetyBackupSharing {
  readonly progress: SafetyBackupProgress;
  /** The copy on the device, or null; it outlives a retry of the backup. */
  readonly copy: SafetyBackupCopyOnDevice | null;
  /** The one shared last, so the screen says there how it went; null before the first. */
  readonly last: SafetyBackup | null;
  /**
   * Copies and shares; a tap while one runs starts nothing. `shown`: what the screen shows of it, if it
   * shows a date. If another ZIP has its name by then, nothing is shared.
   */
  readonly share: (backup: SafetyBackup, shown?: ShownZip) => void;
  /** Forgets that the last try failed, for a new backup; a running one goes on. */
  readonly clearFailure: () => void;
  /**
   * A restore made the copy of `safety.zip` before it starts (`use-restore.ts`), or is deleting the last
   * one for that (null): leaving the screen deletes that copy as well, so the screen says the same of it.
   */
  readonly noteCopy: (copy: SafetyBackupCopyOnDevice | null) => void;
}

/** One stay of the user on the screen. Whatever outlives it changes nothing any more. */
interface Visit {
  aborted: boolean;
  running: boolean;
}

const NONE: SafetyBackupProgress = Object.freeze({ kind: 'none' });

/** How an error that is no `SafetyBackupCopyError` is shown: only a bug in the wiring throws one. */
const UNEXPECTED_FAILURE: SafetyBackupCopyFailure = Object.freeze({ code: 'copy-failed' });

/**
 * `onNotCopied`: called after a copy that failed, since the backup may have changed. `onStuck`: called
 * instead if there is no copy because a backup or restore hangs; the caller says so. Both must be stable.
 */
export function useSafetyBackup(
  service: SafetyBackupService,
  onNotCopied: () => void,
  onStuck: () => void,
): SafetyBackupSharing {
  const [progress, setProgress] = useState<SafetyBackupProgress>(NONE);
  const [copy, setCopy] = useState<SafetyBackupCopyOnDevice | null>(null);
  const [last, setLast] = useState<SafetyBackup | null>(null);
  const current = useRef<Visit | null>(null);

  useFocusEffect(
    useCallback(() => {
      const visit: Visit = { aborted: false, running: false };
      current.current = visit;
      return () => {
        visit.aborted = true;
        current.current = null;
        setProgress(NONE);
        setCopy(null);
        // Also without a copy of this visit: deleting one of an earlier visit may have failed.
        void service.discardSafetyBackupCopy();
      };
    }, [service]),
  );

  const share = useCallback(
    (backup: SafetyBackup, shown?: ShownZip) => {
      const visit = current.current;
      if (visit === null || visit.running) return;
      const show = (next: SafetyBackupProgress): void => {
        if (!visit.aborted) setProgress(next);
      };
      const showCopy = (next: SafetyBackupCopyOnDevice | null): void => {
        if (!visit.aborted) setCopy(next);
      };

      const run = async (): Promise<void> => {
        show({ kind: 'copying' });
        // The first steps block the JS thread, so the screen draws its busy state before them.
        await nextFrame();
        if (visit.aborted) return;
        // Copying deletes the previous copy first.
        showCopy(null);
        let zipPath: string | null;
        try {
          zipPath = await service.copySafetyBackup(backup, visit, shown);
        } catch (error) {
          if (error instanceof CheckStuckError) {
            show(NONE);
            if (!visit.aborted) onStuck();
            return;
          }
          const failure =
            error instanceof SafetyBackupCopyError ? error.detail : UNEXPECTED_FAILURE;
          show({ kind: 'not-copied', failure });
          if (!visit.aborted) onNotCopied();
          return;
        }
        if (zipPath === null || visit.aborted) {
          show(NONE);
          return;
        }
        showCopy({ shared: false });
        show({ kind: 'sharing' });
        try {
          await service.shareSafetyBackupCopy(zipPath, visit);
          show(NONE);
          showCopy({ shared: true });
        } catch {
          show({ kind: 'not-shared' });
        }
      };

      visit.running = true;
      setLast(backup);
      void run().finally(() => {
        visit.running = false;
      });
    },
    [service, onNotCopied, onStuck],
  );

  const clearFailure = useCallback(() => {
    setProgress((shown) =>
      shown.kind === 'not-copied' || shown.kind === 'not-shared' ? NONE : shown,
    );
  }, []);

  const noteCopy = useCallback((next: SafetyBackupCopyOnDevice | null) => {
    setLast('safety');
    setProgress(NONE);
    setCopy(next);
  }, []);

  return { progress, copy, last, share, clearFailure, noteCopy };
}
