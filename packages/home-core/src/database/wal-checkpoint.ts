/**
 * The WAL checkpoint of ADR-0028 §2: `PRAGMA wal_checkpoint(TRUNCATE)` with a typed outcome.
 *
 * With `secure_delete` on, a delete zeroes the freed bytes in the new page version, but the old
 * version stays in `home.db` and older frames stay in `-wal` until a checkpoint copies the new
 * pages back and the log is emptied. `TRUNCATE` does both and truncates the log to 0 bytes.
 */
import { sql } from 'drizzle-orm';
import { DatabaseError } from './errors';
import type { SyncDatabase } from './types';

/**
 * What `checkpointWal` reports (ADR-0028 §2):
 * - `truncated`: every frame was checkpointed and the write-ahead log is 0 bytes long;
 * - `blocked`: another connection is reading the same database file or is running a checkpoint
 *   itself, so the log was not truncated. The app has no such connection on its live database
 *   (ADR-0012 amendment 1), so this is a defensive outcome;
 * - `not-wal`: the database has no write-ahead log (an in-memory test database).
 */
export type WalCheckpointOutcome = 'truncated' | 'blocked' | 'not-wal';

/**
 * Runs `PRAGMA wal_checkpoint(TRUNCATE)` on `db`. Call it outside a transaction (ADR-0016) and
 * with no statement of the connection still active (#127). It reads the pragma with `all`, so it
 * leaves no statement active itself, and it writes no row. A checkpoint loses no committed
 * transaction: SQLite truncates the log only after a successful checkpoint.
 *
 * SQLite answers with one row `(busy, log, checkpointed)`. `busy` 1 is `blocked`: with counts
 * (`0 ≤ checkpointed ≤ log`) when another connection is reading, or with `log` and `checkpointed`
 * -1 when another connection runs a checkpoint and holds its lock (`SQLITE_BUSY` before any
 * frame was counted). `busy` 0 with `log` and `checkpointed` -1 is `not-wal`; `busy` 0 with
 * counts is `truncated`.
 *
 * @throws {DatabaseError} `checkpoint-failed` for everything else, with the original error as the
 *   hidden `cause` where there is one: a statement still active on the same connection (a
 *   `TypeError` on better-sqlite3), an open transaction that has read (`SQLITE_LOCKED`), an I/O
 *   error, any error that is no SQLite error, and a result that is not exactly one row of that
 *   shape (no `cause`). Such a case is never reported as `blocked`.
 */
export function checkpointWal(db: SyncDatabase): WalCheckpointOutcome {
  let rows: unknown;
  try {
    rows = db.all(sql`PRAGMA wal_checkpoint(TRUNCATE)`);
  } catch (error) {
    throw new DatabaseError({ code: 'checkpoint-failed' }, { cause: error });
  }
  const outcome = outcomeOf(rows);
  if (outcome === null) throw new DatabaseError({ code: 'checkpoint-failed' });
  return outcome;
}

/** The outcome the pragma's `rows` stand for, or null when they have another shape. */
function outcomeOf(rows: unknown): WalCheckpointOutcome | null {
  if (!Array.isArray(rows) || rows.length !== 1) return null;
  const [row] = rows as unknown[];
  if (typeof row !== 'object' || row === null) return null;
  const { busy, log, checkpointed } = row as Readonly<Record<string, unknown>>;
  if (!isFrameCount(log) || !isFrameCount(checkpointed)) return null;
  const noCounts = log === -1 && checkpointed === -1;
  const counts = checkpointed >= 0 && checkpointed <= log;
  if (busy === 1) return noCounts || counts ? 'blocked' : null;
  if (busy === 0 && noCounts) return 'not-wal';
  if (busy === 0 && counts) return 'truncated';
  return null;
}

/** A frame count of the pragma: an integer of at least -1 (-1 without a write-ahead log). */
const isFrameCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= -1;
