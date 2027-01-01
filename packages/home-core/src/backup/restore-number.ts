/**
 * The number of a passed restore (ADR-0055 §1, §2): the `created_at` of `restore.json` in the
 * header of the restored database. It says "the restore with this `created_at` passed its check",
 * so a start can tell restored data from old data without SQLite.
 *
 * Stored format, permanent: `application_id` holds `floor(created_at / 2^32)`, `user_version` the
 * lower 32 bits as a signed number. Both 0 means "no number". No other code may use the two fields.
 * No backup carries a number: B3 resets both fields in the working copy (`check-copy.ts`).
 */
import {
  readHeaderFields,
  setCheckpointFullFsync,
  writeHeaderFields,
  type HeaderFields,
} from '../database/connection';
import { DatabaseError, type RestoreNumberStep } from '../database/errors';
import type { SyncDatabase } from '../database/types';
import { checkpointWal } from '../database/wal-checkpoint';
import { TIMESTAMP_LIMIT } from '../schema/timestamp-columns';
import { begin, commit, errorAfterRollback } from '../store/sql-transaction';
import { APPLICATION_ID_OFFSET, isSqliteHeader, USER_VERSION_OFFSET } from './checks/header';

/** The values of 32 bits: what one step of `application_id` stands for. */
const LOWER_PART_RANGE = 2 ** 32;

/**
 * The number in `header`, the first 100 bytes of a database file, or null for "no number": other
 * bytes than exactly 100 with SQLite's magic, both fields 0, or a value above 8.64e15, which no
 * restore writes. Pure; opens nothing.
 *
 * The bytes show only what a checkpoint brought into the file, never what is still in `-wal`.
 */
export function restoreNumberOf(header: Uint8Array): number | null {
  if (!isSqliteHeader(header)) return null;
  const fields = new DataView(header.buffer, header.byteOffset, header.byteLength);
  // Read unsigned, so a negative `application_id` ends far above the limit. A sum too large to be
  // exact does too.
  const number =
    fields.getUint32(APPLICATION_ID_OFFSET) * LOWER_PART_RANGE +
    fields.getUint32(USER_VERSION_OFFSET);
  return isRestoreNumber(number) ? number : null;
}

/**
 * What the number fields of `header` hold, the first 100 bytes of a database file, or null for bytes
 * that are no SQLite header. Unlike `restoreNumberOf` it tells "no number" from values no restore
 * writes, which the app needs to tell the copies from before a restore from its own (ADR-0061 §1).
 * Pure; opens nothing.
 *
 * The bytes show only what a checkpoint brought into the file, never what is still in `-wal`.
 */
export function storedRestoreNumberOf(header: Uint8Array): StoredRestoreNumber | null {
  if (!isSqliteHeader(header)) return null;
  const fields = new DataView(header.buffer, header.byteOffset, header.byteLength);
  return storedNumberIn({
    applicationId: fields.getInt32(APPLICATION_ID_OFFSET),
    userVersion: fields.getInt32(USER_VERSION_OFFSET),
  });
}

/** What the two header fields of a database hold. */
export type StoredRestoreNumber =
  /** The restore with this `created_at` passed its check. */
  | { readonly status: 'number'; readonly number: number }
  /** Both fields are 0: the data was never restored. */
  | { readonly status: 'none' }
  /** Values no restore writes: nothing is known about the restores of this data. */
  | { readonly status: 'invalid' };

/**
 * The number in the header of the open database `db`, also while only `-wal` holds it. The app names
 * by it the data a manual backup was made from (ADR-0054, addendum point 1), so unlike
 * `restoreNumberOf` it tells "no number" from values no restore writes. It only reads.
 *
 * @throws {DatabaseError} `read-failed` with `entity` null, the driver's error as hidden `cause`.
 */
export function readStoredRestoreNumber(db: SyncDatabase): StoredRestoreNumber {
  let fields: HeaderFields | null;
  try {
    fields = readHeaderFields(db);
  } catch (error) {
    throw new DatabaseError({ code: 'read-failed', entity: null }, { cause: error });
  }
  return fields === null ? { status: 'invalid' } : storedNumberIn(fields);
}

/** What the two fields say, both read as signed 32-bit integers. */
function storedNumberIn({ applicationId, userVersion }: HeaderFields): StoredRestoreNumber {
  if (applicationId === 0 && userVersion === 0) return { status: 'none' };
  // `>>> 0` reads the lower 32 bits unsigned. A negative high part ends below 1.
  const number = applicationId * LOWER_PART_RANGE + (userVersion >>> 0);
  return isRestoreNumber(number) ? { status: 'number', number } : { status: 'invalid' };
}

/**
 * Writes `number` into the header of `db` and brings it into the file, synced (ADR-0055 §1). Call
 * it outside a transaction, on the connection of R12, after the check of the restored data passed
 * and before P1. In this order:
 * 1. `PRAGMA checkpoint_fullfsync = ON`, read back. The connection setup asks for it too, but goes on
 *    without it, and the number may not be written then. First, because the COMMIT can start a
 *    checkpoint by itself, and step 3 would then have nothing left to sync;
 * 2. one transaction sets both fields and reads both back;
 * 3. `checkpointWal`, which must end as `truncated`.
 *
 * After a failure the commit may have landed all the same. So the caller closes the connection and
 * then reads the header (`restoreNumberOf`) and the size of `-wal` to decide. The pragma stays on, so
 * that close and every later checkpoint of the connection sync fully too.
 *
 * @throws {DatabaseError} `restore-number-failed` with the step, the error behind it as the hidden
 *   `cause`. With step `number`, nothing ran on `db`.
 */
export function writeRestoreNumber(db: SyncDatabase, number: number): void {
  if (!isRestoreNumber(number)) throw restoreNumberFailed('number');
  runStep('full-sync-on', () => setCheckpointFullFsync(db));
  runStep('write', () => writeInTransaction(db, headerFieldsOf(number)));
  const outcome = runStep('checkpoint', () => checkpointWal(db));
  if (outcome !== 'truncated') throw restoreNumberFailed('checkpoint');
}

/** True for a whole number from 1 to `TIMESTAMP_LIMIT`, the only ones a restore writes. */
const isRestoreNumber = (number: number): boolean =>
  Number.isSafeInteger(number) && number >= 1 && number <= TIMESTAMP_LIMIT;

/** `number` as the two header fields. `| 0` takes the lower 32 bits as a signed number. */
const headerFieldsOf = (number: number): HeaderFields => ({
  applicationId: Math.floor(number / LOWER_PART_RANGE),
  userVersion: number | 0,
});

function writeInTransaction(db: SyncDatabase, fields: HeaderFields): void {
  begin(db);
  try {
    writeHeaderFields(db, fields);
  } catch (error) {
    throw errorAfterRollback(db, error);
  }
  commit(db);
}

/** `run()`; whatever it throws becomes the `cause` of `restore-number-failed` at `step`. */
function runStep<T>(step: RestoreNumberStep, run: () => T): T {
  try {
    return run();
  } catch (error) {
    throw restoreNumberFailed(step, { cause: error });
  }
}

const restoreNumberFailed = (
  step: RestoreNumberStep,
  options?: { readonly cause: unknown },
): DatabaseError => new DatabaseError({ code: 'restore-number-failed', step }, options);
