/**
 * Facade: the data access of the app on the device, over the started database
 * (`startLiveDatabase`), the app's clock and ID generator, and the app's data lock. After a
 * `rollback-failed` it closes the live connection (`closeLiveDatabaseAfterRollbackFailed`).
 */
import type { MigratedDatabase } from '@nordbrise/home-core';

import { appDataLock } from '../backup/data-lock';
import {
  closeLiveDatabaseAfterRollbackFailed,
  createLiveDatabaseStartRetry,
  liveSyncDeps,
  startLiveDatabase,
} from '../database/live-database';
import { heldDatabase } from '../database/live-database-slot';
import type {
  DatabaseStartRetry,
  DatabaseStartRetryOutcome,
} from '../database/retry-database-start';
import { dataAccessFor, type DataAccess } from './data-access';
import { heldDataAccess, renewDataAccess } from './data-access-slot';
import type { ConnectionState } from './guarded-repositories';

/**
 * The data access of this runtime: the held one, also after Fast Refresh and after a renewal.
 * Without one it is built here, and the database started if no start ran yet; otherwise the held
 * status is used, so `home.db` is never opened twice (ADR-0012, amendment 1).
 */
export function liveDataAccess(): DataAccess {
  return heldDataAccess() ?? renewLiveDataAccess();
}

/**
 * Hands every screen a data access over the database the slot holds now (#304). Call it once the
 * slot holds the new start: after the repair of an interrupted restore, after a restore while the
 * app runs (#287) – both also when the old data came back over a new connection – and after a retry
 * of the start. Every screen is then built anew: it reads again, and nothing of the old database
 * stays, unsaved input included (`DataAccessProvider`). So ask the user before such an operation
 * starts, not here.
 *
 * Does nothing if the slot still holds the start of the current data access, for example after a
 * restore that was refused before it changed anything: no screen loses its input then.
 *
 * The old repositories do not wait for this call: they refuse every call as soon as the slot holds
 * another start (`liveConnectionState`).
 */
export function renewLiveDataAccess(): DataAccess {
  return renewDataAccess(startLiveDatabase(), (status) =>
    dataAccessFor(status, {
      syncDeps: liveSyncDeps,
      gate: appDataLock(),
      connectionState: liveConnectionState,
      onRollbackFailed: closeLiveDatabaseAfterRollbackFailed,
    }),
  );
}

/** What the database slot says about `database`, read anew on every call. */
function liveConnectionState(database: MigratedDatabase): ConnectionState {
  const status = heldDatabase()?.status;
  if (status?.kind === 'failed' && status.restartRequired) return 'restart-required';
  return status?.kind === 'ready' && status.database === database ? 'current' : 'replaced';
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
 * returns its outcome with the data access for the status the slot holds afterwards, which every
 * screen gets as well.
 */
export async function retryLiveDataAccess(): Promise<DataAccessRetry> {
  liveStartRetry ??= createLiveDatabaseStartRetry(appDataLock());
  const outcome = await liveStartRetry();
  // `not-in-safe-mode` with an empty slot: no start ran yet, so the renewal runs the first.
  return { outcome, dataAccess: renewLiveDataAccess() };
}
