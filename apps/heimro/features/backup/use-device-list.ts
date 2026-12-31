/**
 * A list of the backup screen that is read from the device: when the screen opens, when the user comes back
 * to it and after each backup and delete. While a backup runs it reads nothing: the backup and its cleanup
 * change the files. A later read replaces an earlier one that still runs.
 */
import { useFocusEffect } from 'expo-router';
import { useCallback, useRef, useState } from 'react';

/** What `useDeviceList` needs; both functions must be stable. */
export interface DeviceListOptions<Result> {
  /** Reads the list; must not reject. */
  readonly read: () => Promise<Result>;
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
  /** False while a read or a backup runs. */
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
  /** The number of the last read; the result of any other one no longer counts. */
  const lastRead = useRef(0);

  const start = useCallback(
    (isRetry: boolean): void => {
      lastRead.current += 1;
      const thisRead = lastRead.current;
      setState((shown) => ({ ...shown, reading: true }));
      void read().then((next) => {
        if (lastRead.current !== thisRead) return;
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
        lastRead.current += 1;
      };
    }, [isBackupRunning, start]),
  );

  const retry = useCallback(() => {
    if (!isBackupRunning) start(true);
  }, [isBackupRunning, start]);
  const refresh = useCallback(() => start(false), [start]);
  return { result, retryFailed, canRetry: !reading && !isBackupRunning, retry, refresh };
}
