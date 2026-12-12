/**
 * Facade: the data access of the app on the device, over the started database
 * (`startLiveDatabase`), the app's clock and ID generator, and the app's data lock. After a
 * `rollback-failed` it closes the live connection (`closeLiveDatabaseAfterRollbackFailed`).
 */
import { appDataLock } from '../backup/data-lock';
import {
  closeLiveDatabaseAfterRollbackFailed,
  createLiveDatabaseStartRetry,
  liveSyncDeps,
  startLiveDatabase,
} from '../database/live-database';
import type {
  DatabaseStartRetry,
  DatabaseStartRetryOutcome,
} from '../database/retry-database-start';
import { dataAccessFor, type DataAccess } from './data-access';

/**
 * The data access for the database of this runtime. Starts the database if no start ran yet;
 * otherwise uses the held status, so `home.db` is never opened twice (ADR-0012, amendment 1).
 */
export function liveDataAccess(): DataAccess {
  return dataAccessFor(startLiveDatabase(), {
    syncDeps: liveSyncDeps,
    gate: appDataLock(),
    onRollbackFailed: closeLiveDatabaseAfterRollbackFailed,
  });
}

/** What a retry from safe mode returns: how it ended and the data access after it. */
export interface DataAccessRetry {
  /** How the retry ended, with the failure safe mode now shows (`safeModeMessageKeys`). */
  readonly outcome: DatabaseStartRetryOutcome;
  /** `ready` once the retry started the database; `unavailable` while safe mode stays. */
  readonly dataAccess: DataAccess;
}

/**
 * The retry of this module. A module variable is enough: after Fast Refresh a new one only loses
 * the joining of a running retry, while the data lock still runs the two one after the other.
 */
let liveStartRetry: DatabaseStartRetry | undefined;

/**
 * "Erneut versuchen" of safe mode: retries the database start (`retry-database-start.ts`) and
 * returns its outcome with the data access for the status the slot holds afterwards.
 */
export async function retryLiveDataAccess(): Promise<DataAccessRetry> {
  liveStartRetry ??= createLiveDatabaseStartRetry(appDataLock());
  const outcome = await liveStartRetry();
  // `not-in-safe-mode` with an empty slot: no start ran yet, so `liveDataAccess` runs the first.
  return { outcome, dataAccess: liveDataAccess() };
}
