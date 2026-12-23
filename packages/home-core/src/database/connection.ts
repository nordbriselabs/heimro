/**
 * The connection setup of ADR-0011 (point 5), as amended by ADR-0012 (amendment 8) and ADR-0028
 * (§1, the fifth step: `secure_delete`).
 *
 * The SQL is fixed text run as strings. `packages/home-core/CLAUDE.md` allows that in this file,
 * besides the migration runner and tests. No part of it comes from input.
 */
import { sqliteErrorCode } from './driver-error';
import { DatabaseError, type ConnectionSetupFailure, type DatabaseErrorOptions } from './errors';
import type { SyncDatabase } from './types';

/**
 * The oldest SQLite the setup accepts, 3.35.0, as SQLite's version number (major × 1,000,000 +
 * minor × 1,000 + patch, like `SQLITE_VERSION_NUMBER`). `RETURNING` needs it (ADR-0011, point 5).
 */
const MINIMUM_SQLITE_VERSION_NUMBER = 3_035_000;

/**
 * `major.minor` with an optional `.patch`. Minor and patch have at most three digits, the most
 * `SQLITE_VERSION_NUMBER` can hold, so no other text is misread as a version.
 */
const SQLITE_VERSION_FORMAT = /^(\d+)\.(\d{1,3})(?:\.(\d{1,3}))?$/;

/** `PRAGMA foreign_keys` reads back 1 when foreign keys are enforced. */
const FOREIGN_KEYS_ON = 1;

/** `PRAGMA synchronous` reads FULL back as 2 (0 OFF, 1 NORMAL, 2 FULL, 3 EXTRA). */
const SYNCHRONOUS_FULL = 2;

/**
 * `PRAGMA secure_delete` reads ON back as 1 (0 OFF, 2 FAST). FAST leaves values larger than a
 * page on the freelist, so only ON is accepted (ADR-0028 §1).
 */
const SECURE_DELETE_ON = 1;

/** The journal mode of a database file after the setup. */
const WAL_JOURNAL = 'wal';

/** An in-memory database cannot use WAL and keeps this mode; the setup accepts it. */
const IN_MEMORY_JOURNAL = 'memory';

/**
 * True if `version`, the text of `sqlite_version()`, is 3.35.0 or newer. Any other format is
 * false, so the setup fails closed.
 */
export function isSupportedSqliteVersion(version: string): boolean {
  const match = SQLITE_VERSION_FORMAT.exec(version);
  if (match === null) return false;
  const [, major, minor, patch = '0'] = match;
  const versionNumber = Number(major) * 1_000_000 + Number(minor) * 1_000 + Number(patch);
  return versionNumber >= MINIMUM_SQLITE_VERSION_NUMBER;
}

/**
 * Sets up `db` before anything else runs on it. Run it first on every connection, outside a
 * transaction; it is idempotent, so running it again on a set-up connection changes nothing.
 *
 * In this order, each value read back:
 * 1. `sqlite_version()` at least 3.35.0. It comes first, so a connection the app cannot use is
 *    refused before any pragma changes.
 * 2. `PRAGMA foreign_keys = ON`, read back as 1.
 * 3. `PRAGMA journal_mode = WAL`, which returns the mode in effect: `wal`, or `memory` for an
 *    in-memory database. On a file the mode persists in its header.
 * 4. `PRAGMA synchronous = FULL`, read back as 2.
 * 5. `PRAGMA secure_delete = ON`, read back as 1 (ADR-0028 §1): SQLite overwrites deleted content
 *    with zeros, so a purged row does not stay in the file's free space. The pragma answers with
 *    a row, so it is read with `all`, never `run` (#127). The setting belongs to the connection,
 *    not to the file, so every connection sets it again. B3 sets it once more on the check copy
 *    (ADR-0013), with the same value.
 *
 * It never touches `trusted_schema` or `cell_size_check`: the app sets them first on a backup
 * copy it checks (ADR-0012, amendment 8). It opens no transaction and writes no row.
 *
 * Inside a transaction it always refuses the connection: `foreign_keys` does nothing there, and
 * the WAL switch (on a file) or `synchronous` throws. So it fails with `reason: 'foreign-keys'`
 * when foreign keys were off, otherwise with `reason: 'error'`; the transaction stays open.
 *
 * @throws {DatabaseError} `connection-setup-failed` with the `reason` and the `actual` value
 *   read back; with `reason: 'error'`, the primary `resultCode` (`SQLITE_FULL` for full storage) or
 *   null, and the driver's error as `cause` when the driver throws.
 */
export function setUpConnection(db: SyncDatabase): void {
  try {
    requireSupportedSqliteVersion(db);
    enableForeignKeys(db);
    enableWriteAheadLog(db);
    setSynchronousFull(db);
    enableSecureDelete(db);
  } catch (error) {
    if (error instanceof DatabaseError) throw error;
    throw setupFailed({ reason: 'error', resultCode: sqliteErrorCode(error) }, { cause: error });
  }
}

function requireSupportedSqliteVersion(db: SyncDatabase): void {
  const actual = stringOrNull(readColumn(db, 'SELECT sqlite_version() AS version', 'version'));
  if (actual === null || !isSupportedSqliteVersion(actual)) {
    throw setupFailed({ reason: 'sqlite-version', actual });
  }
}

function enableForeignKeys(db: SyncDatabase): void {
  db.run('PRAGMA foreign_keys = ON');
  const actual = numberOrNull(readColumn(db, 'PRAGMA foreign_keys', 'foreign_keys'));
  if (actual !== FOREIGN_KEYS_ON) throw setupFailed({ reason: 'foreign-keys', actual });
}

function enableWriteAheadLog(db: SyncDatabase): void {
  const actual = stringOrNull(readColumn(db, 'PRAGMA journal_mode = WAL', 'journal_mode'));
  if (actual !== WAL_JOURNAL && actual !== IN_MEMORY_JOURNAL) {
    throw setupFailed({ reason: 'journal-mode', actual });
  }
}

function setSynchronousFull(db: SyncDatabase): void {
  db.run('PRAGMA synchronous = FULL');
  const actual = numberOrNull(readColumn(db, 'PRAGMA synchronous', 'synchronous'));
  if (actual !== SYNCHRONOUS_FULL) throw setupFailed({ reason: 'synchronous', actual });
}

function enableSecureDelete(db: SyncDatabase): void {
  const actual = numberOrNull(readColumn(db, 'PRAGMA secure_delete = ON', 'secure_delete'));
  if (actual !== SECURE_DELETE_ON) throw setupFailed({ reason: 'secure-delete', actual });
}

/**
 * `column` of the first row that the fixed SQL text `sql` returns; undefined when it returns no
 * row. How home-core reads a single value with SQL as a string: the connection setup here and
 * `readNumber` of the migration runner. Not exported from `src/index.ts`.
 *
 * Read with `all`, which steps the statement to its end. On expo-sqlite, Drizzle's `db.get` steps
 * it once and leaves it active (#127): an active statement fails `VACUUM INTO`, and an active
 * `PRAGMA journal_mode = WAL` every later `COMMIT`.
 */
export function readColumn(db: SyncDatabase, sql: string, column: string): unknown {
  const [row] = db.all<Readonly<Record<string, unknown>>>(sql);
  return row?.[column];
}

const numberOrNull = (value: unknown): number | null => (typeof value === 'number' ? value : null);

const stringOrNull = (value: unknown): string | null => (typeof value === 'string' ? value : null);

const setupFailed = (
  failure: ConnectionSetupFailure,
  options?: DatabaseErrorOptions,
): DatabaseError => new DatabaseError({ code: 'connection-setup-failed', ...failure }, options);
