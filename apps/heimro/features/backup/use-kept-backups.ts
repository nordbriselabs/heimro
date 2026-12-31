/**
 * The list of the backup screen (#509): reads the backups on the device when the screen opens, when the
 * user comes back to it and after each backup and delete. While a backup runs it reads nothing: the
 * unfinished new one would look like a further copy. A later read replaces an earlier one that still runs.
 */
import { useFocusEffect } from 'expo-router';
import { useCallback, useRef, useState } from 'react';

import type { KeptManualBackups } from '../../services/backup/kept-manual-backups';

/** What the list needs from the device; must be stable. */
export interface KeptBackupsService {
  /** Every manual backup and further copy on the device, also without an open database. */
  keptBackups(): Promise<KeptManualBackups>;
  /** Whether the app has its data open right now; false in safe mode, also with a connection. */
  isDataOpen(): boolean;
}

/** What the list shows. */
export interface KeptBackupsState {
  /** The last result, or null before the first one. It stays while a new read runs. */
  readonly kept: KeptManualBackups | null;
  /** Whether "Erneut versuchen" failed too, and nothing could be read completely since then. */
  readonly retryFailed: boolean;
  /** Whether the data was open when the last read ended; false before the first one. */
  readonly isDataOpen: boolean;
  /** False while a read or a backup runs. */
  readonly canRetry: boolean;
  /** "Erneut versuchen"; does nothing while a backup runs. */
  readonly retry: () => void;
  /** Reads again after a delete; it does not count as "Erneut versuchen". */
  readonly refresh: () => void;
}

/** The part of the state that a read changes. */
interface ReadState extends Pick<KeptBackupsState, 'kept' | 'retryFailed' | 'isDataOpen'> {
  readonly reading: boolean;
}

const UNREADABLE: KeptManualBackups = Object.freeze({ status: 'unreadable' });

function isIncomplete(kept: KeptManualBackups): boolean {
  return kept.status === 'unreadable' || kept.mayHideCopies;
}

export function useKeptBackups(
  service: KeptBackupsService,
  isBackupRunning: boolean,
): KeptBackupsState {
  const [{ kept, reading, retryFailed, isDataOpen }, setState] = useState<ReadState>({
    kept: null,
    reading: true,
    retryFailed: false,
    isDataOpen: false,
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
        .then((result) => {
          if (lastRead.current !== thisRead) return;
          const isOpenNow = service.isDataOpen();
          setState((shown) => ({
            kept: result,
            reading: false,
            retryFailed: isIncomplete(result) && (isRetry || shown.retryFailed),
            isDataOpen: isOpenNow,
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

  const retry = useCallback(() => {
    if (!isBackupRunning) read(true);
  }, [isBackupRunning, read]);
  const refresh = useCallback(() => read(false), [read]);
  const canRetry = !reading && !isBackupRunning;
  return { kept, retryFailed, isDataOpen, canRetry, retry, refresh };
}
