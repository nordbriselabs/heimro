/**
 * A list of the backup screen that is read from the device: when the screen opens, when the user comes back
 * to it and after each backup and delete. While a backup runs it reads nothing: the backup and its cleanup
 * change the files. A later read calls off an earlier one that still runs, and so do leaving the screen and
 * a backup (#698).
 */
import { useFocusEffect } from 'expo-router';
import { useCallback, useRef, useState } from 'react';

import type { CancelSignal } from '../../services/backup/backup-service';

/** What `useDeviceList` needs; both functions must be stable. */
export interface DeviceListOptions<Result> {
  /** Reads the list; must not reject. Once `signal` is aborted, its result no longer counts. */
  readonly read: (signal: CancelSignal) => Promise<Result>;
  /** Whether something in `result` could not be read. */
  readonly isIncomplete: (result: Result) => boolean;
  readonly isBackupRunning: boolean;
}

/** The list and how to read it again. */
export interface DeviceList<Result> {
  /** The last result, or null before the first one. It stays while a new read runs. */
  readonly result: Result | null;
  /** Whether "Erneut versuchen" failed too, and nothing could be read completely since then. */
  readonly retryFailed: boolean;
  /** False while a read or a backup runs: then `result` may no longer be true. */
  readonly canRetry: boolean;
  /** "Erneut versuchen"; does nothing while a backup runs. */
  readonly retry: () => void;
  /** Reads again after a delete; it does not count as "Erneut versuchen". */
  readonly refresh: () => void;
}

export function useDeviceList<Result>({
  read,
  isIncomplete,
  isBackupRunning,
}: DeviceListOptions<Result>): DeviceList<Result> {
  const [{ result, reading, retryFailed }, setState] = useState<{
    readonly result: Result | null;
    readonly reading: boolean;
    readonly retryFailed: boolean;
  }>({ result: null, reading: true, retryFailed: false });
  /** The signal of the last read; that of every earlier one is aborted. */
  const lastRead = useRef({ aborted: false });

  const start = useCallback(
    (isRetry: boolean): void => {
      lastRead.current.aborted = true;
      const signal = { aborted: false };
      lastRead.current = signal;
      setState((shown) => ({ ...shown, reading: true }));
      void read(signal).then((next) => {
        if (signal.aborted) return;
        setState((shown) => ({
          result: next,
          reading: false,
          retryFailed: isIncomplete(next) && (isRetry || shown.retryFailed),
        }));
      });
    },
    [read, isIncomplete],
  );
  useFocusEffect(
    useCallback(() => {
      if (isBackupRunning) return undefined;
      start(false);
      return () => {
        lastRead.current.aborted = true;
        // Already now, so the old list does not count as read for a moment once the next read is due.
        setState((shown) => ({ ...shown, reading: true }));
      };
    }, [isBackupRunning, start]),
  );

  const retry = useCallback(() => {
    if (!isBackupRunning) start(true);
  }, [isBackupRunning, start]);
  const refresh = useCallback(() => start(false), [start]);
  return { result, retryFailed, canRetry: !reading && !isBackupRunning, retry, refresh };
}
