/**
 * The time of the last verified manual backup (ADR-0012 §3, B8), stored in `device_local` under
 * `last_backup_at`. It only feeds the 30-day backup reminder; the backup screen takes its date
 * from the backup's `<ms>` folder instead (ADR-0012 §6).
 */
import type { MigratedDatabase } from '../database/types';
import { deviceLocal } from '../schema/device-local';
import { TIMESTAMP_LIMIT } from '../schema/timestamp-columns';
import type { Timestamp } from '../sync';
import { writeFailed } from './write-error';

/**
 * The `device_local` key of the last backup time. Permanent, like its value format (ADR-0012
 * §12): ms UTC (ADR-0007) as decimal text without sign, exponent or leading zeros, e.g.
 * `1795107600000` for 2026-11-19T17:00:00.000Z.
 */
export const LAST_BACKUP_AT_KEY = 'last_backup_at';

/**
 * The time given to `recordLastBackupAt` is no safe integer from 0 to `TIMESTAMP_LIMIT`: negative,
 * a fraction, `NaN`, infinite or beyond the range of a `Date` (e.g. from an invalid `Date`). A
 * programmer or platform error, not user input: thrown before anything is written, and kept out
 * of the public API. `message` holds no value.
 */
export class InvalidLastBackupTimeError extends Error {
  override readonly name = 'InvalidLastBackupTimeError';
  readonly code = 'invalidLastBackupTime';

  constructor() {
    super('last_backup_at needs whole milliseconds from 0 to TIMESTAMP_LIMIT (8.64e15)');
  }
}

/**
 * Stores `backedUpAt` as this device's last backup time, replacing an earlier one.
 *
 * The write is one statement, `INSERT … ON CONFLICT (key) DO UPDATE`, never a read followed by a
 * write: outside a transaction SQLite commits it on its own, so the row holds either the old or
 * the new value. Nothing goes into `change_log`: `device_local` is never logged or synced
 * (ADR-0011, point 9).
 *
 * The backup service calls it at most once per manual backup, after B8 verified and renamed the ZIP
 * and its end read back intact (ADR-0020, addendum), and never in safe mode, in which the live
 * database is never written (ADR-0012 §3). Those rules are the caller's; this function does not
 * know the mode.
 *
 * @param backedUpAt When the backup was made, in ms UTC (ADR-0007).
 * @throws {InvalidLastBackupTimeError} if `backedUpAt` is no safe integer from 0 to
 *   `TIMESTAMP_LIMIT`; nothing is written then.
 * @throws {DatabaseError} `write-failed` with step `statement` and `entity` null, classified as
 *   `storage-full` when SQLite reports `SQLITE_FULL`, else `error`. The stored value is unchanged.
 *   The driver's error is the hidden `cause`; neither `message` nor `detail` carries the value.
 */
export function recordLastBackupAt(db: MigratedDatabase, backedUpAt: Timestamp): void {
  const value = storedLastBackupAt(backedUpAt);
  try {
    db.insert(deviceLocal)
      .values({ key: LAST_BACKUP_AT_KEY, value })
      .onConflictDoUpdate({ target: deviceLocal.key, set: { value } })
      .run();
  } catch (error) {
    throw writeFailed({ step: 'statement', entity: null, error });
  }
}

/** `backedUpAt` in its stored format, checked before anything is written. */
function storedLastBackupAt(backedUpAt: Timestamp): string {
  if (!Number.isSafeInteger(backedUpAt) || backedUpAt < 0 || backedUpAt > TIMESTAMP_LIMIT) {
    throw new InvalidLastBackupTimeError();
  }
  // A safe integer below 1e21 prints as plain digits; `-0` passes the check and prints as `0`.
  return String(backedUpAt);
}
