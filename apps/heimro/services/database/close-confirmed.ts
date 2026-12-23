/**
 * The confirmed close of ADR-0012 R10, for every connection to `data/home.db`: the live one
 * (`live-database.ts`) and R12's (`../backup/expo-restored-database.ts`). Loads no native module.
 */
import type { SQLiteDatabase } from 'expo-sqlite';

/**
 * A connection to `data/home.db`, the live one or R12's, could not be shown closed:
 * `isInTransactionSync()` still answered after `closeSync()`, or closing threw. Only a restart of
 * the app closes it for sure. `message` holds no path and no driver text.
 */
export class RestoredConnectionNotClosedError extends Error {
  override readonly name = 'RestoredConnectionNotClosedError';
  readonly code = 'restoredConnectionNotClosed';

  constructor(options?: { readonly cause: unknown }) {
    super('the database connection could not be shown closed', options);
  }
}

/**
 * Closes `client` and confirms it: `isInTransactionSync()` must throw afterwards. If it does not, a
 * second handle kept the native connection open, since closing then only lowers expo-sqlite's count.
 *
 * @throws {RestoredConnectionNotClosedError} if closing threw, or the connection still answers.
 */
export function closeConfirmed(
  client: Pick<SQLiteDatabase, 'closeSync' | 'isInTransactionSync'>,
): void {
  try {
    client.closeSync();
  } catch (error) {
    throw new RestoredConnectionNotClosedError({ cause: error });
  }
  if (answersAfterClose(client)) throw new RestoredConnectionNotClosedError();
}

/** True if `isInTransactionSync()` returns; on a closed native connection it throws. */
function answersAfterClose(client: Pick<SQLiteDatabase, 'isInTransactionSync'>): boolean {
  try {
    client.isInTransactionSync();
    return true;
  } catch (closedError) {
    // The throw is the confirmation R10 asks for, not a failure: the connection is closed.
    void closedError;
    return false;
  }
}
