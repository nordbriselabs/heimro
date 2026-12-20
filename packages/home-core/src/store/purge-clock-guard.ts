/**
 * The clock guard of the automatic purge (ADR-0026, point 3, "Clock guard"; #338): a run whose
 * clock lies far ahead of every time stored on the device deletes nothing for good, since a clock
 * jumped forward would make the whole trash due at once. The same guard holds back the 90-day
 * `change_log` truncation (#308), so such a clock cannot remove deletion markers early either.
 *
 * The skips are counted on the device only (point 4, "Counters"): how many, when the last one
 * happened and why – never an ID. `PurgeSkipCounter` and `createInMemoryPurgeSkipCounter` are in
 * the public API (`src/index.ts`) with `runAutomaticPurge` (#112), and so is `readNewestStoredTime`
 * with `NewestStoredTime` (#192), for the app's read when it requests the round at start; the
 * guard's verdict itself is not.
 */
import { sql } from 'drizzle-orm';
import type { MigratedDatabase } from '../database/types';
import { changeLog } from '../schema/change-log';
import { SYNCED_ENTITIES, type SyncedEntity, type Timestamp } from '../sync';
import { SYNCED_TABLES } from './synced-tables';

/** One day in ms (ADR-0007: timestamps are ms UTC). */
const DAY_MS = 86_400_000;

/**
 * How far a run's `now` may lie after the newest stored time and still purge: 14 days, in ms
 * (founder choice 2c in ADR-0026). Exactly 14 days still purges; one millisecond more skips.
 */
export const CLOCK_GUARD_THRESHOLD_MS = 14 * DAY_MS;

/**
 * Why a run skipped the automatic purge: `clock` – its `now` lies more than
 * `CLOCK_GUARD_THRESHOLD_MS` after the newest stored time; `unreadable` – that time could not be
 * read, or no row and no `change_log` entry exists.
 */
export type PurgeSkipReason = 'clock' | 'unreadable';

/** What the guard decided for one run. */
export type ClockGuardVerdict =
  { readonly purge: true } | { readonly purge: false; readonly reason: PurgeSkipReason };

/**
 * The newest time stored on the device, or why it is unreadable. `cause` is the driver's error
 * when a statement failed, else undefined (no row and no entry, or damaged data). Like the `cause`
 * of a `DatabaseError` it is for dev-build logs only (ADR-0012 §11): it can name stored values.
 */
export type NewestStoredTime =
  | { readonly readable: true; readonly newest: Timestamp }
  | { readonly readable: false; readonly cause: unknown };

/**
 * Reads the newest time stored on the device: the largest `updated_at` of every synced table,
 * trashed rows included, and `changed_at` of `change_log` (ADR-0026, point 3). Unreadable if a
 * statement fails, if the largest value is no safe integer (damaged data), or if no row and no
 * entry exists. Reads only: the run reads it before it writes anything, so it cannot lift its own
 * guard.
 */
export function readNewestStoredTime(db: MigratedDatabase): NewestStoredTime {
  let largest: unknown[];
  try {
    largest = [
      ...SYNCED_ENTITIES.map((entity) => readLargestUpdatedAt(db, entity)),
      readLargestChangedAt(db),
    ];
  } catch (error) {
    // Not rethrown: an unreadable time is a guard result (ADR-0026: skip), not a failed run. The
    // error goes to the caller as `cause`.
    return { readable: false, cause: error };
  }
  const newest = newestOf(largest);
  return newest === null ? { readable: false, cause: undefined } : { readable: true, newest };
}

/**
 * The earlier of the newest stored time `read` now and the one read `before` (if given), for the
 * clock guard: a row written in between under a clock jumped forward cannot lift the guard then
 * (#192). Unreadable if either is, keeping that value and its `cause` (`read` first): in doubt the
 * run skips. Two readable values give the smaller one.
 */
export function earlierStoredTime(
  read: NewestStoredTime,
  before: NewestStoredTime | undefined,
): NewestStoredTime {
  if (before === undefined || !read.readable) return read;
  if (!before.readable) return before;
  return before.newest < read.newest ? before : read;
}

/**
 * Whether a run at `now` may purge: not if the newest stored time is unreadable (`unreadable`),
 * nor if `now` lies strictly more than `CLOCK_GUARD_THRESHOLD_MS` after it (`clock`). A `now`
 * before it (a clock moved back) purges: the due check of each group covers that side.
 */
export function clockGuardVerdict(now: Timestamp, stored: NewestStoredTime): ClockGuardVerdict {
  if (!stored.readable) return { purge: false, reason: 'unreadable' };
  if (now - stored.newest > CLOCK_GUARD_THRESHOLD_MS) return { purge: false, reason: 'clock' };
  return { purge: true };
}

/** The skip counts of the clock guard: no IDs, no paths (ADR-0026, point 4, "Counters"). */
export interface PurgeSkipCounts {
  /** How many runs skipped the automatic purge. */
  readonly count: number;
  /** The `now` of the last skipped run, or null before the first skip. */
  readonly lastSkippedAt: Timestamp | null;
  /** Why the last run skipped, or null before the first skip. */
  readonly lastReason: PurgeSkipReason | null;
}

/**
 * Where the automatic purge counts its skips; the support data reads it. Injected, so the place
 * the counts live can change without touching the purge.
 */
export interface PurgeSkipCounter {
  /** Counts one skipped run at `at` for `reason`. */
  record(reason: PurgeSkipReason, at: Timestamp): void;
  /** The counts so far. */
  read(): PurgeSkipCounts;
}

/**
 * A `PurgeSkipCounter` in memory, for the session (ADR-0026, point 4 allows memory or
 * `device_local`). Not `device_local`: a backup copies `device_local` (ADR-0012, "No table holds
 * secrets"), and point 4 keeps the counters out of every backup. A lost count loses only a line of
 * support data, never data.
 */
export function createInMemoryPurgeSkipCounter(): PurgeSkipCounter {
  let counts: PurgeSkipCounts = { count: 0, lastSkippedAt: null, lastReason: null };
  return {
    record(reason, at) {
      counts = { count: counts.count + 1, lastSkippedAt: at, lastReason: reason };
    },
    read: () => counts,
  };
}

/** The largest `updated_at` of `entity`, as stored; undefined for an empty table. */
function readLargestUpdatedAt(db: MigratedDatabase, entity: SyncedEntity): unknown {
  const table = SYNCED_TABLES[entity];
  const [row] = db
    .select({ largest: sql<unknown>`max(${table.updatedAt})` })
    .from(table)
    .all();
  return row?.largest;
}

/** The largest `changed_at` of `change_log`, as stored; undefined without an entry. */
function readLargestChangedAt(db: MigratedDatabase): unknown {
  const [row] = db
    .select({ largest: sql<unknown>`max(${changeLog.changedAt})` })
    .from(changeLog)
    .all();
  return row?.largest;
}

/**
 * The largest of `values`, ignoring empty ones (null, undefined); null if all are empty or one is
 * neither empty nor a safe integer.
 */
function newestOf(values: readonly unknown[]): Timestamp | null {
  let newest: Timestamp | null = null;
  for (const value of values) {
    if (value === null || value === undefined) continue;
    if (!Number.isSafeInteger(value)) return null;
    newest = Math.max(newest ?? Number.MIN_SAFE_INTEGER, value as Timestamp);
  }
  return newest;
}
