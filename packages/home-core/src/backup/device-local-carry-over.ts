/**
 * R7 of a restore (ADR-0012 §4, as amended by ADR-0014 §1, §2): the staged copy takes over the
 * live device's `device_local` rows, so the device keeps its `device_id` whatever the backup
 * brings. Internal: `checkStagedBackup` runs it after R6 passed, on the same staged connection.
 *
 * R7 is never the file's (ADR-0014 §2), so it never reports `backup-corrupted`:
 * - reading the live rows fails in any way but `SQLITE_FULL`, the rows break the storage rules of
 *   R6, or there is no live handle: no row is inserted, and the start path creates a new
 *   `device_id` (ADR-0012 R7);
 * - an insert rejected with `SQLITE_CONSTRAINT`: rolled back, then the transaction runs again
 *   with no rows, as if the live rows were unreadable;
 * - `SQLITE_FULL` anywhere: `insufficient-storage`;
 * - every other failure of the transaction, also of its second run: `restore-check-failed` with
 *   step `R7`, after the rollback.
 *
 * The live database is only read, with one `SELECT`; every write goes to the staged connection,
 * with bound parameters. Each statement is built by the query builder and handed whole to the
 * database's `run` or `all`, as the checks of R4 and R6 run theirs: so every statement reads to its
 * end on expo-sqlite, and a test can fail each one on its own (`failingWhen`).
 */
import { sql } from 'drizzle-orm';
import { sqliteErrorCode } from '../database/driver-error';
import type { SyncDatabase } from '../database/types';
import { deviceLocal } from '../schema/device-local';
import { exceedsTextValueLimit } from '../schema/text-value-limit';
import { BackupError } from './errors';
import { toolingFailure, type RestoreFailureSite } from './restore-failure';
import { reportsStorageFull } from './snapshot-failure';

/** One `device_local` row, as R7 carries it over. */
interface DeviceLocalRow {
  readonly key: string;
  readonly value: string;
}

/** The result code of an insert the migrated schema rejects (ADR-0014 §2). */
const SQLITE_CONSTRAINT = 'SQLITE_CONSTRAINT';

/**
 * An insert of R7 failed with `SQLITE_CONSTRAINT`, and its transaction was rolled back. Internal
 * to this module: `carryOverDeviceLocal` runs the transaction again without rows.
 */
class RejectedInsertError extends Error {
  override readonly name = 'RejectedInsertError';
  /** The driver's error of the rejected insert. */
  readonly driverError: unknown;

  constructor(driverError: unknown) {
    super('the staged copy rejected a device_local row of the live database');
    this.driverError = driverError;
  }
}

/**
 * Template Method: R7 on `staged`, in this order:
 * 1. the live rows, read on `live` (`readLiveRows`); none without a live handle;
 * 2. one transaction on `staged`: delete every `device_local` row, insert the live rows, commit;
 * 3. if an insert was rejected with `SQLITE_CONSTRAINT`, step 2 again with no rows.
 *
 * It does not close `staged`.
 *
 * @returns how many live rows the staged copy holds now; 0 when none were carried over, so the
 *   start path creates a new `device_id`.
 * @throws {BackupError} `insufficient-storage` or `restore-check-failed` with step `R7`, as the
 *   module comment says; nothing else.
 */
export function carryOverDeviceLocal(
  staged: SyncDatabase,
  live: SyncDatabase | null,
  bytesNeeded: number,
): number {
  const site: RestoreFailureSite = { step: 'R7', bytesNeeded };
  const rows = live === null ? [] : readLiveRows(live, site);
  try {
    replaceDeviceLocalRows(staged, rows, site);
    return rows.length;
  } catch (error) {
    if (!(error instanceof RejectedInsertError)) throw error;
  }
  replaceDeviceLocalRows(staged, [], site);
  return 0;
}

/**
 * Step 1: every `device_local` row of `live`, or none if they cannot be read. A row whose key or
 * value is no text, or text beyond `TEXT_VALUE_MAX_BYTES`, counts as unreadable, and so do all
 * rows then: such a value would break R6 in the staged copy and fail every later backup.
 *
 * @throws {BackupError} `insufficient-storage` for `SQLITE_FULL`; nothing else.
 */
function readLiveRows(live: SyncDatabase, site: RestoreFailureSite): readonly DeviceLocalRow[] {
  let rows: readonly { readonly key: unknown; readonly value: unknown }[];
  try {
    rows = live.all(
      live.select({ key: deviceLocal.key, value: deviceLocal.value }).from(deviceLocal),
    );
  } catch (error) {
    if (reportsStorageFull(error)) throw toolingFailure(error, site);
    // A broken or missing live database is the case the restore exists for (ADR-0014 §2).
    return [];
  }
  return rows.every(isStorableRow) ? rows : [];
}

/** True if both texts of `row` keep to R6's storage rules: TEXT, at most 1 MiB in UTF-8. */
function isStorableRow(row: {
  readonly key: unknown;
  readonly value: unknown;
}): row is DeviceLocalRow {
  return isStorableText(row.key) && isStorableText(row.value);
}

const isStorableText = (value: unknown): value is string =>
  typeof value === 'string' && !exceedsTextValueLimit(value);

/**
 * Step 2: deletes every `device_local` row of `staged` and inserts `rows`, in one
 * `BEGIN IMMEDIATE` transaction. On any failure it rolls back first.
 *
 * @throws {RejectedInsertError} after the rollback, when an insert failed with `SQLITE_CONSTRAINT`.
 * @throws {BackupError} after the rollback, for every other failure (`toolingFailure`); a failing
 *   rollback joins it as `cleanupError`.
 */
function replaceDeviceLocalRows(
  staged: SyncDatabase,
  rows: readonly DeviceLocalRow[],
  site: RestoreFailureSite,
): void {
  try {
    staged.run(sql`BEGIN IMMEDIATE`);
  } catch (error) {
    // No transaction of this call is open, so there is nothing to roll back.
    throw toolingFailure(error, site);
  }
  try {
    staged.run(staged.delete(deviceLocal));
    insertRows(staged, rows);
    staged.run(sql`COMMIT`);
  } catch (error) {
    throw errorAfterRollback(staged, error, site);
  }
}

/** Inserts `rows` one by one, each value a bound parameter. */
function insertRows(staged: SyncDatabase, rows: readonly DeviceLocalRow[]): void {
  for (const row of rows) {
    try {
      staged.run(staged.insert(deviceLocal).values({ key: row.key, value: row.value }));
    } catch (error) {
      if (sqliteErrorCode(error) === SQLITE_CONSTRAINT) throw new RejectedInsertError(error);
      throw error;
    }
  }
}

/**
 * Rolls the transaction back and returns what to throw: `RejectedInsertError` as it is, every
 * other error mapped (`toolingFailure`). If the ROLLBACK fails, the transaction may still be open,
 * so a rejected insert is not run again either: the first error is mapped, with the ROLLBACK's as
 * `cleanupError`. The staged connection is closed next, which ends the transaction. (After
 * `SQLITE_FULL`, SQLite may have rolled back already, and the ROLLBACK fails harmlessly.)
 */
function errorAfterRollback(staged: SyncDatabase, error: unknown, site: RestoreFailureSite): Error {
  const rollbackError = rollBack(staged);
  if (rollbackError === null) {
    return error instanceof RejectedInsertError ? error : toolingFailure(error, site);
  }
  const firstError = error instanceof RejectedInsertError ? error.driverError : error;
  const mapped = toolingFailure(firstError, site);
  return new BackupError(mapped.detail, { cause: firstError, cleanupError: rollbackError });
}

/** Runs `ROLLBACK`; returns its error, or null once it ran. */
function rollBack(staged: SyncDatabase): unknown {
  try {
    staged.run(sql`ROLLBACK`);
    return null;
  } catch (error) {
    // `null` itself as a thrown value still says the ROLLBACK failed.
    return error ?? new Error('ROLLBACK threw without a reason');
  }
}
