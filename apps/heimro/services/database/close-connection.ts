/** How `tryClose` ended; `error` is what `close()` threw. */
export type CloseResult =
  { readonly closed: true } | { readonly closed: false; readonly error: unknown };

/** The `CloseResult` of a close that worked, or of a start without a connection to close. */
export const CLOSED: CloseResult = Object.freeze({ closed: true });

/**
 * Closes `connection` and says whether that worked. Never throws and reports nothing: the caller
 * reports last, after it settled what it holds.
 */
export function tryClose(connection: { close(): void }): CloseResult {
  try {
    connection.close();
    return CLOSED;
  } catch (error) {
    return { closed: false, error };
  }
}
