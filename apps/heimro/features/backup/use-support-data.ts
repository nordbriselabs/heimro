/**
 * "Daten für den Support teilen" of the backup screen (#284, ADR-0012 §6 and §9): asks with the
 * note on what the file is, writes it, and opens the share dialog. The file is an unencrypted full
 * copy, so it is deleted as soon as the user leaves the screen, also for another tab or a screen on
 * top. A write still running then is not interrupted, but its file is deleted right after it and
 * never shared. If sharing fails, it is deleted right away, unless it was shared before (#748).
 * The screen names a file until it is known to be gone. After a failed write it also deletes what may be left,
 * and names that if the delete fails, even if it named no file before (#767).
 *
 * The section of the copies from before a restore shares them the same way (#736, ADR-0061 §3). There is one
 * file at a time for both, since writing one deletes the previous one.
 */
import { useFocusEffect } from 'expo-router';
import type { TFunction } from 'i18next';
import { useCallback, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { CancelSignal } from '../../services/backup/backup-service';
import { CheckStuckError } from '../../services/backup/stuck-check';
import {
  SupportDataError,
  type SupportDataFailure,
  type SupportDataState,
  type WrittenSupportData,
} from '../../services/backup/support-data';
import type { MissingSupportData } from '../../services/backup/support-data-gaps';
import type { AskDialog } from '../../services/dialog';
import { nextFrame } from './next-frame';

/** What sharing support data needs from the device; must be stable. */
export interface SupportDataService {
  /**
   * Writes the support data for `state` and resolves with its ZIP and what that lacks.
   * The previous one is deleted first.
   *
   * @throws {SupportDataError} if it could not be written. A part of it, or the previous one, can still be there
   *   if deleting failed too; only `discardSupportData` tells.
   * @throws {CheckStuckError} if a backup or restore hangs, also while the write waits for it.
   */
  writeSupportData(state: SupportDataState): Promise<WrittenSupportData>;
  /**
   * Checks the ZIP at `zipPath` and opens the share dialog, unless `signal` is aborted by then;
   * rejects if it cannot.
   */
  shareSupportData(zipPath: string, signal: CancelSignal): Promise<void>;
  /**
   * Deletes the support data, after a write still running and before one asked for later. Resolves with
   * whether it is gone; never rejects.
   */
  discardSupportData(): Promise<boolean>;
}

/** How far sharing the support data is. */
export type SupportDataProgress =
  | { readonly kind: 'none' }
  | { readonly kind: 'writing' }
  | { readonly kind: 'sharing' }
  | { readonly kind: 'not-written'; readonly failure: SupportDataFailure }
  | { readonly kind: 'not-shared' };

/**
 * A support data file in the cache, until the user leaves the screen or it is known to be gone. It is finished,
 * but with `not-deleted` it can also be a part of one.
 */
export interface SupportDataOnDevice {
  /** What it was written for. After a failed write, `copies-before-restore` if it may hold those copies. */
  readonly state: SupportDataState;
  /**
   * `shared`: a share dialog opened and closed for it, so an app may still be reading it.
   * `not-deleted`: deleting it failed or cannot run, so it may still be there.
   */
  readonly status: 'written' | 'shared' | 'not-deleted';
  /** What the file lacks (ADR-0050). */
  readonly missing: MissingSupportData;
}

/** How sharing went, and the file it left. */
export interface SupportDataShare {
  readonly progress: SupportDataProgress;
  /** The file on the device, or null; it outlives a retry of the backup. */
  readonly file: SupportDataOnDevice | null;
}

/** The progress, the file and what the button does. */
export interface SupportDataSharing extends SupportDataShare {
  /** What `progress` is about, or null before the first yes of this visit; `file` has its own. */
  readonly state: SupportDataState | null;
  /**
   * Asks, writes and shares; a tap while one runs starts nothing. `content`: changes when a new file would
   * hold something else. The file is shared again only as long as it is the same.
   */
  readonly share: (state: SupportDataState, content?: string) => void;
  /** Forgets that the last try failed, for a new backup; a running one goes on. */
  readonly clearFailure: () => void;
}

/** One stay of the user on the screen. Whatever outlives it changes nothing any more. */
interface Visit {
  aborted: boolean;
  running: boolean;
  /** The file to share again and what it was written for, or null to write a new one. */
  file: VisitFile | null;
  /** The file the screen names. */
  onDevice: SupportDataOnDevice | null;
  /** What the screen names if the delete now running or waiting fails, or null without one. */
  deleting: SupportDataOnDevice | null;
}

interface VisitFile {
  readonly content: string;
  readonly path: string;
  readonly onDevice: SupportDataOnDevice;
}

const NONE: SupportDataProgress = Object.freeze({ kind: 'none' });

/** What the section of the copies from before a restore tells, and what the rest of the screen tells. */
export function sharesBySection({ state, progress, file }: SupportDataSharing): {
  readonly copies: SupportDataShare;
  readonly data: SupportDataShare;
} {
  const isAboutCopies = state === 'copies-before-restore';
  // While the next file is written, and if that fails, the file can be that of the other section.
  const holdsCopies = file?.state === 'copies-before-restore';
  return {
    copies: { progress: isAboutCopies ? progress : NONE, file: holdsCopies ? file : null },
    data: { progress: isAboutCopies ? NONE : progress, file: holdsCopies ? null : file },
  };
}

const NOTHING_KNOWN_MISSING: MissingSupportData = Object.freeze({
  databaseFiles: 0,
  walFiles: 0,
  storedFiles: 0,
  folders: 0,
});

/**
 * What may be left after the write for `state` failed: a part of its file, or `previous`. The error does not
 * tell which, so if one of them holds the copies from before a restore, it counts as theirs: the result of
 * their delete must name it.
 */
function leftAfterFailedWrite(
  state: SupportDataState,
  previous: SupportDataOnDevice | null,
): SupportDataOnDevice {
  if (
    previous === null ||
    (state === 'copies-before-restore' && previous.state !== 'copies-before-restore')
  ) {
    return { state, status: 'not-deleted', missing: NOTHING_KNOWN_MISSING };
  }
  return { ...previous, status: 'not-deleted' };
}

/** How an error that is no `SupportDataError` is shown: only a bug in the wiring throws one. */
const UNEXPECTED_FAILURE: SupportDataFailure = Object.freeze({
  code: 'support-data-failed',
  reason: 'error',
});

/** What the file is and holds, as far as the app can know it in `state`. */
function confirmTexts(
  state: SupportDataState,
  t: TFunction,
): { readonly title: string; readonly message: string } {
  const title = t('supportData.confirm.title');
  switch (state) {
    case 'copies-before-restore':
      return {
        title: t('supportData.confirm.titleCopies'),
        message: t('supportData.confirm.messageCopies'),
      };
    case 'data-folder-unexpected':
      // `data/` may be lost, so the file may hold no photo at all.
      return { title, message: t('supportData.confirm.messageStartFailed') };
    case 'restore-recovery-failed':
      return { title, message: t('supportData.confirm.messageRepairFailed') };
    default:
      return { title, message: t('supportData.confirm.message') };
  }
}

/**
 * `onStuck`: called if there is no file because a backup or restore hangs; the caller says so. Must be
 * stable.
 */
export function useSupportData(
  service: SupportDataService,
  ask: AskDialog,
  onStuck: () => void,
): SupportDataSharing {
  const { t } = useTranslation();
  const [progress, setProgress] = useState<SupportDataProgress>(NONE);
  const [file, setFile] = useState<SupportDataOnDevice | null>(null);
  const [shownState, setShownState] = useState<SupportDataState | null>(null);
  const current = useRef<Visit | null>(null);

  useFocusEffect(
    useCallback(() => {
      const visit: Visit = {
        aborted: false,
        running: false,
        file: null,
        onDevice: null,
        deleting: null,
      };
      current.current = visit;
      return () => {
        visit.aborted = true;
        current.current = null;
        setProgress(NONE);
        setFile(null);
        setShownState(null);
        // Also without a file of this visit: deleting one of an earlier visit may have failed.
        void service.discardSupportData();
      };
    }, [service]),
  );

  const share = useCallback(
    (state: SupportDataState, content = '') => {
      const visit = current.current;
      if (visit === null || visit.running) return;
      const show = (next: SupportDataProgress): void => {
        if (!visit.aborted) setProgress(next);
      };
      const showFile = (next: SupportDataOnDevice | null): void => {
        if (visit.aborted) return;
        visit.onDevice = next;
        setFile(next);
      };

      /**
       * Deletes what is on the device, and names `left` if that fails. Nothing waits for it: a new write queues
       * behind it.
       */
      const discard = async (left: SupportDataOnDevice): Promise<void> => {
        // Leaving has deleted it already. One more delete could hit the file of the next visit.
        if (visit.aborted) return;
        visit.deleting = left;
        const isGone = await service.discardSupportData();
        // By now the next try may have written a newer file, or started a delete of its own.
        if (visit.deleting !== left) return;
        visit.deleting = null;
        showFile(isGone ? null : left);
      };

      const writtenFile = async (): Promise<VisitFile | null> => {
        // Shared again as it is: the target of the first share may still be reading it.
        if (visit.file?.onDevice.state === state && visit.file.content === content)
          return visit.file;
        show({ kind: 'writing' });
        // The first steps block the JS thread, so the screen draws its busy state before them.
        await nextFrame();
        if (visit.aborted) return null;
        try {
          const { path, missing } = await service.writeSupportData(state);
          const written: VisitFile = {
            content,
            path,
            onDevice: { state, status: 'written', missing },
          };
          visit.file = written;
          visit.deleting = null;
          // Only now is the previous file known to be gone: writing deletes it first.
          showFile(written.onDevice);
          return written;
        } catch (error) {
          visit.file = null;
          if (error instanceof CheckStuckError) {
            show(NONE);
            // Nothing was deleted, and a delete still waiting for the data lock never runs.
            if (visit.deleting !== null) showFile(visit.deleting);
            if (!visit.aborted) onStuck();
            return null;
          }
          const failure = error instanceof SupportDataError ? error.detail : UNEXPECTED_FAILURE;
          show({ kind: 'not-written', failure });
          // The error does not tell whether the previous file and every part of this one are gone.
          void discard(leftAfterFailedWrite(state, visit.deleting ?? visit.onDevice));
          return null;
        }
      };

      const run = async (): Promise<void> => {
        const choice = await ask({
          ...confirmTexts(state, t),
          buttons: [
            { choice: 'cancel', label: t('supportData.confirm.cancel'), style: 'cancel' },
            { choice: 'share', label: t('supportData.confirm.share'), style: 'default' },
          ],
          dismissChoice: 'cancel',
        });
        if (choice !== 'share' || visit.aborted) return;
        setShownState(state);
        const written = await writtenFile();
        if (written === null || visit.aborted) return;
        show({ kind: 'sharing' });
        try {
          await service.shareSupportData(written.path, visit);
          const onDevice: SupportDataOnDevice = { ...written.onDevice, status: 'shared' };
          visit.file = { ...written, onDevice };
          show(NONE);
          showFile(onDevice);
        } catch {
          // The next try writes a new file, in case this one cannot be read.
          visit.file = null;
          show({ kind: 'not-shared' });
          // Once shared, the target may still be reading it, and the screen says that it is there.
          if (written.onDevice.status === 'written') {
            void discard({ ...written.onDevice, status: 'not-deleted' });
          }
        }
      };

      visit.running = true;
      void run().finally(() => {
        visit.running = false;
      });
    },
    [service, ask, onStuck, t],
  );

  const clearFailure = useCallback(() => {
    setProgress((shown) =>
      shown.kind === 'not-written' || shown.kind === 'not-shared' ? NONE : shown,
    );
  }, []);

  return { state: shownState, progress, file, share, clearFailure };
}
