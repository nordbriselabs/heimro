/**
 * The 90-day truncation of the `change_log` in v1.0 (spec → "`change_log` format": "In v1.0 the
 * log is truncated after 90 days"). From v1.2 on, entries are kept until the partner's device has
 * confirmed them instead; that rule comes with the partner sharing ADR.
 *
 * `change_log` is no entity: it has no sync fields and no trash, so the rule "no hard deletes"
 * (ADR-0004) does not apply to it. Its entries describe changes; the rows they describe stay
 * untouched.
 */
import { lt } from 'drizzle-orm';
import { changeLog } from '../schema/change-log';
import type { Timestamp } from '../sync';
import { writeTransaction, type WriteContext } from './transaction';

/** One day in ms (ADR-0007: timestamps are ms UTC). */
const DAY_MS = 86_400_000;

/** How long a `change_log` entry is kept in v1.0: 90 days, in ms. */
export const CHANGE_LOG_RETENTION_MS = 90 * DAY_MS;

/**
 * Deletes every `change_log` entry whose `changed_at` is more than 90 days before now (cutoff =
 * now − `CHANGE_LOG_RETENTION_MS`, `changed_at < cutoff`), in one write transaction. An entry
 * exactly 90 days old stays ("more than" is strict).
 *
 * The time comes from `writeTransaction`: the clock is read once, and a time out of range is
 * refused before `BEGIN`, so nothing is deleted then. The one statement is a `DELETE` on
 * `change_log` bound to `changed_at < cutoff` (served by `change_log_changed_at_idx`); it never
 * runs without that condition and touches no other table. If it fails, the transaction rolls
 * back and the log is as before.
 *
 * It applies no clock guard itself. ADR-0026 lets the housekeeping round on start skip the
 * truncation whenever it skips the automatic purge (a clock jumped forward); that decision is
 * the caller's, made before it calls this function. Running the truncation as the round's last
 * step is the caller's as well. That is why it stays out of the public API (`src/index.ts`):
 * only the housekeeping round inside home-core calls it, after its guard.
 *
 * @param context The database, clock and device ID, as every repository gets them. The device
 *   ID is checked by `writeTransaction` but not written: a truncation writes no entry.
 * @throws {DatabaseError} `write-failed` (step `begin`, `statement` with `entity` `change_log`,
 *   or `commit`) or `rollback-failed`; the log is unchanged unless the latter.
 * @throws {InvalidWriteTimeError} (internal) if the clock returns a time out of range; nothing is
 *   deleted.
 * @throws {InvalidWriteDeviceIdError} (internal) if the device ID is no lowercase UUID v7;
 *   nothing is deleted.
 */
export function truncateChangeLog(context: WriteContext): void {
  writeTransaction(context, (writer) => {
    const cutoff = retentionCutoff(writer.now);
    writer.run('change_log', (db) =>
      db.delete(changeLog).where(lt(changeLog.changedAt, cutoff)).run(),
    );
  });
}

/**
 * The oldest `changed_at` that is kept at `now`. Below 0 while `now` is within the first 90 days
 * after 1970, so nothing is deleted then.
 */
function retentionCutoff(now: Timestamp): Timestamp {
  return now - CHANGE_LOG_RETENTION_MS;
}
