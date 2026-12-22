/**
 * "Daten für den Support teilen" of the backup screen (#284, ADR-0012 §6 and §9): asks with the
 * note on what the file is, writes it, and opens the share dialog. The file is an unencrypted full
 * copy, so it is deleted as soon as the user leaves the screen, also for another tab or a screen on
 * top. A write still running then is not interrupted, but its file is deleted right after it and
 * never shared.
 */
import { useFocusEffect } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { CancelSignal } from '../../services/backup/backup-service';
import {
  SupportDataError,
  type SupportDataFailure,
  type SupportDataState,
} from '../../services/backup/support-data';
import type { AskDialog } from '../../services/dialog';
import { nextFrame } from './next-frame';

/** What sharing support data needs from the device; must be stable. */
export interface SupportDataService {
  /**
   * Writes the support data for the dead end `state` and resolves with the path of its ZIP. The
   * previous one is deleted first.
   *
   * @throws {SupportDataError} if it could not be written; nothing of it stays then.
   */
  writeSupportData(state: SupportDataState): Promise<string>;
  /**
   * Checks the ZIP at `zipPath` and opens the share dialog, unless `signal` is aborted by then;
   * rejects if it cannot.
   */
  shareSupportData(zipPath: string, signal: CancelSignal): Promise<void>;
  /** Deletes the support data, after a write still running; never rejects. */
  discardSupportData(): Promise<void>;
}

/** How far sharing the support data is. */
export type SupportDataProgress =
  | { readonly kind: 'none' }
  | { readonly kind: 'writing' }
  | { readonly kind: 'sharing' }
  /** The dialog opened and closed, so an app may still be reading the file. */
  | { readonly kind: 'shared' }
  | { readonly kind: 'not-written'; readonly failure: SupportDataFailure }
  | { readonly kind: 'not-shared' };

/** The progress and what the button does. */
export interface SupportDataSharing {
  readonly progress: SupportDataProgress;
  /** Asks, writes and shares; a tap while one runs starts nothing. */
  readonly share: (state: SupportDataState) => void;
}

/** One stay of the user on the screen. Whatever outlives it changes nothing any more. */
interface Visit {
  aborted: boolean;
  running: boolean;
  /** Whether a file may exist, so leaving has something to delete. */
  wrote: boolean;
  /** The finished file and the dead end its manifest names, or null. */
  file: { readonly state: SupportDataState; readonly zipPath: string } | null;
}

const NONE: SupportDataProgress = Object.freeze({ kind: 'none' });

/** How an error that is no `SupportDataError` is shown: only a bug in the wiring throws one. */
const UNEXPECTED_FAILURE: SupportDataFailure = Object.freeze({
  code: 'support-data-failed',
  reason: 'error',
});

export function useSupportData(service: SupportDataService, ask: AskDialog): SupportDataSharing {
  const { t } = useTranslation();
  const [progress, setProgress] = useState<SupportDataProgress>(NONE);
  const current = useRef<Visit | null>(null);

  useFocusEffect(
    useCallback(() => {
      const visit: Visit = { aborted: false, running: false, wrote: false, file: null };
      current.current = visit;
      return () => {
        visit.aborted = true;
        current.current = null;
        setProgress(NONE);
        if (visit.wrote) void service.discardSupportData();
      };
    }, [service]),
  );

  const share = useCallback(
    (state: SupportDataState) => {
      const visit = current.current;
      if (visit === null || visit.running) return;
      const show = (next: SupportDataProgress): void => {
        if (!visit.aborted) setProgress(next);
      };

      const writtenFile = async (): Promise<string | null> => {
        // Shared again as it is: the target of the first share may still be reading it.
        if (visit.file?.state === state) return visit.file.zipPath;
        show({ kind: 'writing' });
        // The first steps block the JS thread, so the screen draws its busy state before them.
        await nextFrame();
        if (visit.aborted) return null;
        visit.wrote = true;
        try {
          const zipPath = await service.writeSupportData(state);
          visit.file = { state, zipPath };
          return zipPath;
        } catch (error) {
          visit.file = null;
          const failure = error instanceof SupportDataError ? error.detail : UNEXPECTED_FAILURE;
          show({ kind: 'not-written', failure });
          return null;
        }
      };

      const run = async (): Promise<void> => {
        const choice = await ask({
          title: t('supportData.confirm.title'),
          message: t('supportData.confirm.message'),
          buttons: [
            { choice: 'cancel', label: t('supportData.confirm.cancel'), style: 'cancel' },
            { choice: 'share', label: t('supportData.confirm.share'), style: 'default' },
          ],
          dismissChoice: 'cancel',
        });
        if (choice !== 'share' || visit.aborted) return;
        const zipPath = await writtenFile();
        if (zipPath === null || visit.aborted) return;
        show({ kind: 'sharing' });
        try {
          await service.shareSupportData(zipPath, visit);
          show({ kind: 'shared' });
        } catch {
          // The next try writes a new file, in case this one cannot be read.
          visit.file = null;
          show({ kind: 'not-shared' });
        }
      };

      visit.running = true;
      void run().finally(() => {
        visit.running = false;
      });
    },
    [service, ask, t],
  );

  return { progress, share };
}
