/**
 * The plain-SQL transaction steps shared by `writeTransaction`, the device ID replacement and
 * `writeRestoreNumber`: `BEGIN IMMEDIATE`, `COMMIT` and `ROLLBACK` as `sql` templates rather than
 * Drizzle's `db.transaction` (founder decision F1 on #47). Every driver runs the same code, and an
 * error of the ROLLBACK never replaces the first error. They need no schema, so they take any
 * `SyncDatabase`. Internal: not exported from `src/index.ts`.
 */
import { sql } from 'drizzle-orm';
import { DatabaseError } from '../database/errors';
import type { SyncDatabase } from '../database/types';
import { writeFailed } from './write-error';

/** `BEGIN IMMEDIATE`; no ROLLBACK on failure, since no transaction of this call is open. */
export function begin(db: SyncDatabase): void {
  try {
    db.run(sql`BEGIN IMMEDIATE`);
  } catch (error) {
    throw writeFailed({ step: 'begin', entity: null, error });
  }
}

/**
 * `COMMIT`. If it throws: ROLLBACK, then `write-failed` at step `commit` (or `rollback-failed`, see
 * `errorAfterRollback`).
 */
export function commit(db: SyncDatabase): void {
  try {
    db.run(sql`COMMIT`);
  } catch (error) {
    throw errorAfterRollback(db, writeFailed({ step: 'commit', entity: null, error }));
  }
}

/**
 * Rolls the transaction back and returns the error to throw: `firstError` itself, or
 * `rollback-failed` with `firstError` as its cause if the transaction may still be open. Never
 * throws.
 *
 * After some errors, such as `SQLITE_FULL`, SQLite may already have rolled the whole transaction
 * back on its own, and the ROLLBACK then fails with "no transaction is active". That is no
 * `rollback-failed`: the database is as before. `isOutsideTransaction` tells the two apart.
 */
export function errorAfterRollback(db: SyncDatabase, firstError: unknown): unknown {
  try {
    db.run(sql`ROLLBACK`);
    return firstError;
  } catch (rollbackError) {
    if (isOutsideTransaction(db)) return firstError;
    return new DatabaseError(
      { code: 'rollback-failed' },
      { cause: firstError, cleanupError: rollbackError },
    );
  }
}

/**
 * True only if the connection is provably outside any transaction: a deferred `BEGIN` succeeds
 * there and fails inside one. The probe takes no lock and is rolled back at once. If the probe
 * itself fails in any other way, the answer is false, so the caller assumes the worst.
 *
 * Plain SQL rather than the driver's own flag (better-sqlite3's `inTransaction`), so it works the
 * same on every driver.
 */
function isOutsideTransaction(db: SyncDatabase): boolean {
  try {
    db.run(sql`BEGIN`);
  } catch {
    // Expected inside an open transaction ("cannot start a transaction within a transaction").
    return false;
  }
  try {
    db.run(sql`ROLLBACK`);
    return true;
  } catch {
    // The probe's own transaction could not be closed: the connection is inside one again.
    return false;
  }
}
