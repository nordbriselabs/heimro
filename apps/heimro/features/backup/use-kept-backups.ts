/**
 * The list of the backup screen (#509): reads the backups on the device when the screen opens, when the
 * user comes back to it and after each backup. While a backup runs it reads nothing: the unfinished new
 * one would look like a further copy. A later read replaces an earlier one that still runs.
 */
import { useFocusEffect } from 'expo-router';
import { useCallback, useRef, useState } from 'react';

import type { KeptManualBackups } from '../../services/backup/kept-manual-backups';

/** What the list needs from the device; must be stable. */
export interface KeptBackupsService {
  /** Every manual backup and further copy on the device, also without an open database. */
  keptBackups(): Promise<KeptManualBackups>;
}

/** What the list shows. */
export interface KeptBackupsState {
  /** The last result, or null before the first one. It stays while a new read runs. */
  readonly kept: KeptManualBackups | null;
  readonly reading: boolean;
  /** Whether "Erneut versuchen" failed too, and nothing could be read completely since then. */
  readonly retryFailed: boolean;
  /** "Erneut versuchen". */
  readonly retry: () => void;
}

const UNREADABLE: KeptManualBackups = Object.freeze({ status: 'unreadable' });

function isIncomplete(kept: KeptManualBackups): boolean {
  return kept.status === 'unreadable' || kept.mayHideCopies;
}

export function useKeptBackups(
  service: KeptBackupsService,
  isBackupRunning: boolean,
): KeptBackupsState {
  const [state, setState] = useState<Omit<KeptBackupsState, 'retry'>>({
    kept: null,
    reading: true,
    retryFailed: false,
  });
  /** The number of the last read; the result of any other one no longer counts. */
  const lastRead = useRef(0);

  const read = useCallback(
    (isRetry: boolean): void => {
      lastRead.current += 1;
      const thisRead = lastRead.current;
      setState((shown) => ({ ...shown, reading: true }));
      void service
        .keptBackups()
        .catch(() => UNREADABLE)
        .then((kept) => {
          if (lastRead.current !== thisRead) return;
          setState((shown) => ({
            kept,
            reading: false,
            retryFailed: isIncomplete(kept) && (isRetry || shown.retryFailed),
          }));
        });
    },
    [service],
  );
  useFocusEffect(
    useCallback(() => {
      if (isBackupRunning) return undefined;
      read(false);
      return () => {
        lastRead.current += 1;
      };
    }, [isBackupRunning, read]),
  );

  const retry = useCallback(() => read(true), [read]);
  return { ...state, retry };
}
