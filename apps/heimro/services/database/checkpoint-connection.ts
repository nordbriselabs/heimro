/**
 * The live connection a WAL checkpoint may run on (ADR-0028 §2, "Before the support data"): one
 * that is open and whose setup (`setUpConnection`) ran. The support data asks for it under the data
 * lock, so a retry of safe mode or a restore cannot swap the held start in between.
 */
import type { StartedDatabase, StartFailureReason, SyncDatabase } from './start-database';

/**
 * Failures after which the setup may not have run: `connection-setup-failed` is the setup itself,
 * `data-folder-unexpected` opens nothing, and `unexpected` can come from before the setup (a
 * wiring error). Every other failed start comes from `runMigrations` or `ensureDeviceId`, which run
 * only after `setUpConnection` returned (`start-database.ts`, `migrate`).
 */
const SET_UP_MAY_NOT_HAVE_RUN: ReadonlySet<StartFailureReason> = new Set([
  'connection-setup-failed',
  'data-folder-unexpected',
  'unexpected',
]);

/**
 * The connection of `started` to checkpoint, or null: before the first start, without an open
 * connection, when the setup may not have run, and after a failed ROLLBACK (`restartRequired`),
 * where the connection may still be inside a transaction and nothing touches it before a restart.
 */
export function checkpointConnection(started: StartedDatabase | undefined): SyncDatabase | null {
  if (started === undefined || started.connection === null) return null;
  const { status } = started;
  if (status.kind === 'failed') {
    if (status.restartRequired || SET_UP_MAY_NOT_HAVE_RUN.has(status.reason)) return null;
  }
  return started.connection.database;
}
