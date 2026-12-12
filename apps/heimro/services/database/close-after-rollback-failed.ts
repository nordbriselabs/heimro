/**
 * What the app does with its connection after a repository call threw `rollback-failed` (#403):
 * home-core asks it to close the connection, never retry or write on it, and ask for a full
 * restart (`DatabaseErrorDetail` `rollback-failed`). The guard of the data access refuses every
 * later call (`guarded-repositories.ts`); this closes the held connection and marks the slot, so
 * nothing builds repositories over it again and the retry of safe mode refuses to reopen
 * `home.db` (`retry-database-start.ts`). Only a full restart of the app, a new runtime with an
 * empty slot, opens it again.
 *
 * Closing also ends the transaction the connection may still be inside: SQLite rolls back a
 * transaction that is open when its connection is closed.
 */
import type { MigratedDatabase } from '@nordbrise/home-core';

import { reportingThatNeverThrows, type ReportError } from '../report-safely';
import { CLOSED, tryClose } from './close-connection';
import { heldDatabase, holdDatabase, releaseDatabase, type SlotScope } from './live-database-slot';
import type { DatabaseStatus } from './start-database';

/** What `closeAfterRollbackFailed` needs. */
export interface CloseAfterRollbackFailedDeps {
  /** Receives a failed close, for logs in development builds only. */
  readonly reportError: ReportError;
  /** Where the slot lives; `globalThis` in the app. */
  readonly scope?: SlotScope;
}

/**
 * The status the slot holds afterwards: the same as a start whose ROLLBACK failed
 * (`start-database.ts`), so safe mode asks for a restart and its retry starts nothing.
 */
const ROLLBACK_FAILED_STATUS: DatabaseStatus = Object.freeze({
  kind: 'failed',
  reason: 'rollback-failed',
  restartRequired: true,
  storageFull: false,
  bytesNeeded: null,
} as const);

/**
 * Closes the connection of `database`, whose ROLLBACK failed, and holds the status
 * `rollback-failed` with `restartRequired` in its place, in one synchronous step. Without the
 * connection if it closed; with it if `close()` threw, as the start does, so the slot still names
 * the handle that may be open and `home.db` is never opened twice (ADR-0012, amendment 1).
 *
 * Does nothing unless the slot holds `database` as `ready`: a second call, or a call for a
 * connection a retry already replaced, must not close another one. Never throws: a failed close
 * goes to `reportError` after the slot is updated, and an error `reportError` throws is dropped.
 */
export function closeAfterRollbackFailed(
  database: MigratedDatabase,
  deps: CloseAfterRollbackFailedDeps,
): void {
  const scope = deps.scope ?? globalThis;
  const held = heldDatabase(scope);
  if (held?.status.kind !== 'ready' || held.status.database !== database) return;

  const close = held.connection === null ? CLOSED : tryClose(held.connection);
  releaseDatabase(scope);
  holdDatabase(
    {
      status: ROLLBACK_FAILED_STATUS,
      connection: close.closed ? null : held.connection,
      dataFolder: held.dataFolder,
    },
    scope,
  );
  if (!close.closed) reportingThatNeverThrows(deps.reportError)(close.error);
}
