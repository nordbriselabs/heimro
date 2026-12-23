/**
 * The ID of this device (ADR-0011, point 9), stored once in `device_local` and written into
 * every `change_log` entry (spec → "`change_log` format").
 */
import { and, eq, sql } from 'drizzle-orm';
import { DatabaseError } from '../database/errors';
import type { MigratedDatabase, SyncDatabase } from '../database/types';
import { deviceLocal } from '../schema/device-local';
import type { IdGenerator } from '../sync';
import { isLowercaseUuidV7 } from '../uuid';
import { begin, commit, errorAfterRollback } from './sql-transaction';
import { writeFailed } from './write-error';

/**
 * The `device_local` key of the device ID. Permanent, like its value format: a UUID v7 (ADR-0007)
 * in lowercase text form, e.g. `017f22e2-79b0-7cc3-98c4-dc0c0c07398f`.
 */
export const DEVICE_ID_KEY = 'device_id';

/** The brand of `DeviceId`; exists only in the type system, never at runtime. */
declare const deviceIdBrand: unique symbol;

/**
 * The ID of this device, as `ensureDeviceId` read it: a lowercase UUID v7. The brand keeps any
 * other string from ending up in `change_log.device_id`.
 */
export type DeviceId = string & { readonly [deviceIdBrand]: true };

const isDeviceId = (value: unknown): value is DeviceId => isLowercaseUuidV7(value);

/**
 * The injected `newId` returned something that is not a lowercase UUID v7, such as
 * `expo-crypto`'s v4 `randomUUID` (ADR-0007). A wiring error, not user input: it is thrown before
 * anything is written and stays out of the public API. `message` holds no value.
 */
export class InvalidGeneratedDeviceIdError extends Error {
  override readonly name = 'InvalidGeneratedDeviceIdError';
  readonly code = 'invalidGeneratedDeviceId';

  constructor() {
    super('newId must return a lowercase UUID v7 for the device ID');
  }
}

/**
 * Returns this device's ID, creating it on the first open and replacing an invalid one.
 *
 * - Missing row: it is inserted with `newId()` (`INSERT … ON CONFLICT DO NOTHING`, so a row
 *   another connection wrote first wins) and read back.
 * - Valid stored ID (a lowercase UUID v7): returned unchanged; `newId` is not called. A valid ID
 *   is never changed.
 * - Invalid stored value (wrong case, another UUID version, no UUID, empty, a BLOB): it is
 *   replaced by `newId()` in one `BEGIN IMMEDIATE` transaction of its own (founder decision F1 on
 *   #47) that reads the value again and updates the row only while it still holds that invalid
 *   value, then read back. If another connection stored a valid ID first, that ID wins. If the row
 *   vanished in between, nothing is inserted and `device-id-invalid` is thrown; home-core never
 *   deletes it, so that case is theoretical. Founder-delegated decision (c) on #50: in v1.0
 *   nothing is synced, so no other device knows the old value. No `change_log` entry carries it
 *   either: before this rule, an invalid ID made `ensureDeviceId` throw, so `writeTransaction`
 *   never got one. No other table is touched, and nothing is logged (`device_local` is never in
 *   `change_log`, ADR-0011 point 9).
 *
 * The app's start path calls it on the live database, after `setUpConnection()` and
 * `runMigrations()` and before any repository. Never on a staged backup copy: a restore carries
 * the live device's rows over itself (ADR-0012, R7), and a new ID there would replace them.
 *
 * @throws {DatabaseError} `device-id-invalid` if the row is missing or invalid after the insert or
 *   the replacement (e.g. it vanished in between).
 * @throws {DatabaseError} `write-failed` with `entity` null, classified as `storage-full` when
 *   SQLite reports `SQLITE_FULL`, else `error`:
 *   - step `statement` if the driver throws while inserting the row, while reading or updating it
 *     inside the replacement, or on a SELECT of it outside, although that writes nothing;
 *   - step `begin` if the replacement's `BEGIN IMMEDIATE` fails; nothing is written;
 *   - step `commit` if its `COMMIT` fails; it is rolled back.
 *   A failed replacement keeps the old value. The driver's error is the hidden `cause`; neither
 *   `message` nor `detail` carries the ID.
 * @throws {DatabaseError} `rollback-failed` if the replacement failed and its ROLLBACK failed too,
 *   with the first error as `cause` and the ROLLBACK's as `cleanupError` (as in
 *   `writeTransaction`): the transaction may still be open, so the app restarts.
 * @throws {InvalidGeneratedDeviceIdError} if `newId()` returns no lowercase UUID v7; nothing is
 *   written then.
 */
export function ensureDeviceId(db: MigratedDatabase, newId: IdGenerator): DeviceId {
  const stored = readStoredValue(db);
  if (stored === undefined) return createDeviceId(db, newId);
  if (isDeviceId(stored)) return stored;
  return replaceInvalidDeviceId(db, newId);
}

/**
 * The device ID stored in `db`, or null if the row is missing or holds no valid ID. It only reads,
 * so it also serves a database that safe mode never writes, whatever its schema version: the table
 * and the key are permanent. The app recognises by it which backups were made from this database
 * (ADR-0054).
 *
 * @throws {DatabaseError} `read-failed` with `entity` null if the row cannot be read, also when
 *   there is no `device_local` table. The driver's error is the hidden `cause`.
 */
export function readDeviceId(db: SyncDatabase): DeviceId | null {
  let stored: unknown;
  try {
    stored = selectStoredValue(db);
  } catch (error) {
    throw new DatabaseError({ code: 'read-failed', entity: null }, { cause: error });
  }
  return isDeviceId(stored) ? stored : null;
}

/** Inserts the missing `device_id` row with a new ID, unless another connection wrote one first. */
function createDeviceId(db: MigratedDatabase, newId: IdGenerator): DeviceId {
  const created = generatedDeviceId(newId);
  asStatement(() =>
    db
      .insert(deviceLocal)
      .values({ key: DEVICE_ID_KEY, value: created })
      .onConflictDoNothing({ target: deviceLocal.key })
      .run(),
  );
  return checkedDeviceId(readStoredValue(db));
}

/**
 * Replaces an invalid stored value with a new ID (see `ensureDeviceId`), in one transaction of
 * its own `BEGIN IMMEDIATE` / `COMMIT` (founder decision F1 on #47), like `writeTransaction`. The
 * write lock is held from the start, so the value read inside the transaction is the one the
 * UPDATE sees. Not `writeTransaction` itself: that one needs a device ID and is for synced tables
 * with their `change_log` entries, while `device_local` is never logged (ADR-0011, point 9).
 */
function replaceInvalidDeviceId(db: MigratedDatabase, newId: IdGenerator): DeviceId {
  const replacement = generatedDeviceId(newId);
  begin(db);
  try {
    asStatement(() => replaceIfStillInvalid(db, replacement));
  } catch (error) {
    throw errorAfterRollback(db, error);
  }
  commit(db);
  return checkedDeviceId(readStoredValue(db));
}

/** Inside the open transaction: re-reads the value and replaces it only while it is invalid. */
function replaceIfStillInvalid(db: MigratedDatabase, replacement: DeviceId): void {
  const current = selectStoredValue(db);
  if (current === undefined || isDeviceId(current)) return;
  // `current` is bound as it was read: a BLOB stays a BLOB and still matches.
  db.update(deviceLocal)
    .set({ value: replacement })
    .where(and(eq(deviceLocal.key, DEVICE_ID_KEY), sql`${deviceLocal.value} = ${current}`))
    .run();
}

/** `newId()`, checked before anything is written. */
function generatedDeviceId(newId: IdGenerator): DeviceId {
  const generated = newId();
  if (!isDeviceId(generated)) throw new InvalidGeneratedDeviceIdError();
  return generated;
}

/**
 * The stored value of the `device_id` row, or undefined if there is none. `unknown`, not the
 * column's `string`: SQLite's loose typing lets a BLOB into the TEXT column.
 */
function readStoredValue(db: SyncDatabase): unknown {
  return asStatement(() => selectStoredValue(db));
}

/** The SELECT of `readStoredValue`, unwrapped, for use inside the replacement transaction. */
function selectStoredValue(db: SyncDatabase): unknown {
  const [row] = db
    .select({ value: deviceLocal.value })
    .from(deviceLocal)
    .where(eq(deviceLocal.key, DEVICE_ID_KEY))
    .all();
  return row?.value;
}

/**
 * Runs one statement on `device_local`; a driver error becomes `write-failed` with `entity` null,
 * since `device_local` is no entity table.
 */
function asStatement<T>(statement: () => T): T {
  try {
    return statement();
  } catch (error) {
    throw writeFailed({ step: 'statement', entity: null, error });
  }
}

function checkedDeviceId(value: unknown): DeviceId {
  if (!isDeviceId(value)) throw new DatabaseError({ code: 'device-id-invalid' });
  return value;
}
