/**
 * The live connection a WAL checkpoint may run on (ADR-0028 §2, "Before the support data"): one
 * that is open and whose setup (`setUpConnection`) ran. The support data asks for it under the data
 * lock, so a retry of safe mode or a restore cannot swap the held start in between.
 */
import type {
  DatabaseStatus,
  StartedDatabase,
  StartFailureReason,
  SyncDatabase,
} from './start-database';

/**
 * For every failed start: true only if the failure can arise solely after `setUpConnection`
 * returned, so the setup ran. An allow list: a `Record`, so a new `StartFailureReason` fails the
 * type check until it is classified, and a reason this table does not hold as `true` counts as
 * "the setup may not have run" (fail closed).
 *
 * True: what `runMigrations` throws (`database-newer-than-app`, `migration-history-mismatch`,
 * `migration-failed`, `snapshot-failed`) and what `ensureDeviceId` throws (`device-id-invalid`,
 * `write-failed`, `rollback-failed`); both run only after the setup (`start-database.ts`,
 * `setUpAndMigrate` and `finishStart`). False: `connection-setup-failed` is the setup itself,
 * `data-folder-unexpected` opens nothing, `restore-recovery-failed` may name a connection that
 * could not be shown closed, `unexpected` can come from before the setup (a wiring error), and the
 * start path throws none of the other codes, so nothing proves the setup ran.
 */
const SETUP_RAN: Readonly<Record<StartFailureReason, boolean>> = {
  'database-newer-than-app': true,
  'migration-history-mismatch': true,
  'migration-failed': true,
  'snapshot-failed': true,
  'device-id-invalid': true,
  'write-failed': true,
  'rollback-failed': true,
  'connection-setup-failed': false,
  'data-folder-unexpected': false,
  'restore-recovery-failed': false,
  unexpected: false,
  'snapshot-damaged': false,
  'unknown-enum-value': false,
  'invalid-stored-value': false,
  'entity-not-found': false,
  'entity-deleted': false,
  'entity-exists': false,
  'order-mismatch': false,
  'assignment-mismatch': false,
  'read-failed': false,
  'purge-blocked': false,
  'restore-blocked': false,
  'checkpoint-failed': false,
  'restore-number-failed': false,
};

/**
 * True only for a reason the allow list holds as `true`. An own-property check, so a value outside
 * the type (or a prototype key such as `toString`) fails closed.
 */
function setupRan(reason: StartFailureReason): boolean {
  return Object.prototype.hasOwnProperty.call(SETUP_RAN, reason) && SETUP_RAN[reason] === true;
}

/**
 * Whether a start with `status` surely opened `data/home.db` and set its connection up, whatever
 * failed after that. False in doubt.
 */
export function setupRanAtStart(status: DatabaseStatus): boolean {
  return status.kind === 'ready' || setupRan(status.reason);
}

/**
 * The connection of `started` to checkpoint, or null: before the first start, without an open
 * connection, when the setup may not have run, and after a failed ROLLBACK (`restartRequired`),
 * where the connection may still be inside a transaction and nothing touches it before a restart.
 */
export function checkpointConnection(started: StartedDatabase | undefined): SyncDatabase | null {
  if (started === undefined || started.connection === null) return null;
  const { status } = started;
  if (status.kind === 'failed') {
    if (status.restartRequired || !setupRan(status.reason)) return null;
  }
  return started.connection.database;
}
