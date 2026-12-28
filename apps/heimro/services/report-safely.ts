/** An error reporter, for logs in development builds only (`reportInDevelopment`). */
export type ReportError = (error: unknown) => void;

/**
 * Wraps `reportError` so that a throwing reporter (a broken logger, for example) can never cut a
 * flow short: the wrapper never throws. What the reporter throws is dropped on purpose, because
 * the only place to report it is the reporter that just failed. Callers still report last, after
 * they settled what they hold (a connection, a slot, a guard file), and let their outcome tell
 * the screen what happened.
 */
export function reportingThatNeverThrows<E = unknown>(
  reportError: (error: E) => void,
): (error: E) => void {
  return (error) => {
    try {
      reportError(error);
    } catch {
      // Nothing left to report to; the caller's outcome already records the failure.
    }
  };
}
