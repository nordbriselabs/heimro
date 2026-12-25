/**
 * A call that opens or closes a database connection and may never end (#366). While it runs, the backup
 * or restore holds the data lock. So after a fixed time the user is asked to close the app
 * (`onStuck`), and the call then stays pending for good: nothing goes on behind that message, and the
 * lock is never released next to a connection nobody can judge.
 */

/**
 * How long opening or closing a connection may take, in ms. Both usually take milliseconds; the close
 * of a copy that was just migrated also writes its log into the file. A minute leaves a slow device
 * ample room, since a false alarm costs the user a restart of the app.
 */
export const CONNECTION_CALL_TIMEOUT_MS = 60_000;

/** What `orStuck` needs besides the call. */
export interface StuckCallOptions<T> {
  /** Called at most once per `orStuck`, after the timeout. What it throws is dropped. */
  readonly onStuck: () => void;
  /**
   * Gets the value of a call that ended after `onStuck`: closes the connection, so it does not stay
   * open until the app ends. A failure of it has no one left to report to and is dropped.
   */
  readonly onLate?: (value: T) => void | Promise<void>;
}

/**
 * Runs `call` and settles as it does, unless it takes longer than `CONNECTION_CALL_TIMEOUT_MS`: then
 * `onStuck` is called and the returned promise stays pending, whatever `call` does later.
 */
export function orStuck<T>(
  call: () => Promise<T>,
  { onStuck, onLate }: StuckCallOptions<T>,
): Promise<T> {
  return new Promise((resolve, reject) => {
    let isStuck = false;
    const timer = setTimeout(() => {
      isStuck = true;
      atMostOnce(onStuck)();
    }, CONNECTION_CALL_TIMEOUT_MS);
    const run = async (): Promise<void> => {
      try {
        const value = await call();
        if (isStuck) await onLate?.(value);
        else resolve(value);
      } catch (error) {
        // Once the call is stuck, nothing waits for its error or that of `onLate` any more.
        if (!isStuck) reject(error);
      } finally {
        clearTimeout(timer);
      }
    };
    void run();
  });
}

/**
 * `onStuck`, called the first time only. What it throws is dropped on purpose: it runs from a timer,
 * where the error would be uncaught, and the call it speaks of has no one left to reject to.
 */
export function atMostOnce(onStuck: () => void): () => void {
  let isTold = false;
  return () => {
    if (isTold) return;
    isTold = true;
    try {
      onStuck();
    } catch {
      // Dropped, see above.
    }
  };
}
