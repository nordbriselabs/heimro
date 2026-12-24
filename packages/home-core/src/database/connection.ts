/**
 * The connection setup of ADR-0011 (point 5), as amended by ADR-0012 (amendment 8) and ADR-0028
 * (§1: `secure_delete`) and ADR-0054 (addendum of #438: `checkpoint_fullfsync`), and the pragmas of
 * the number of a passed restore (ADR-0055 §1). Also the journal of a restore's staged copy
 * (ADR-0053, addendum of #421).
 *
 * The SQL is text run as strings. `packages/home-core/CLAUDE.md` allows that in this file, besides
 * the migration runner and tests. It is fixed text, except the two numbers of `writeHeaderFields`,
 * which are checked as integers first: a pragma takes no bound parameter.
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
 * In this order, each value read back, and each but step 2 refuses the connection if it is wrong:
 * 1. `sqlite_version()` at least 3.35.0. It comes first, so a connection the app cannot use is
 *    refused before any pragma changes.
 * 2. `PRAGMA checkpoint_fullfsync = ON` (ADR-0054, addendum of #438), for every checkpoint of this
 *    connection, also the one of its close after a later step failed. Without it the data is still
 *    there, so a refusal would only lock the user out. A backup asks `hasCheckpointFullFsync` and
 *    then replaces no earlier one.
 * 3. `PRAGMA foreign_keys = ON`, read back as 1.
 * 4. `PRAGMA journal_mode = WAL`, which returns the mode in effect: `wal`, or `memory` for an
 *    in-memory database. On a file the mode persists in its header.
 * 5. `PRAGMA synchronous = FULL`, read back as 2.
 * 6. `PRAGMA secure_delete = ON`, read back as 1 (ADR-0028 §1): SQLite overwrites deleted content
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
  asSetupFailure(() => {
    requireSupportedSqliteVersion(db);
    requestCheckpointFullFsync(db);
    enableForeignKeys(db);
    enableWriteAheadLog(db);
    setSynchronousFull(db);
    enableSecureDelete(db);
  });
}

/**
 * Switches `db`, which `setUpConnection` set up, from WAL to a rollback journal in memory, and reads
 * the mode back. From then on its writes go straight into the file: nothing is ever in `-wal`, and
 * there is no `-journal` file. Only for the staged copy of a restore (ADR-0053, addendum of #421):
 * if the app ends during a write, the file can be damaged beyond repair, so never call it on data of
 * the user. Rolling back still works while the app runs. Call it outside a transaction, with no
 * other connection on the file.
 *
 * @throws {DatabaseError} `connection-setup-failed`, as `setUpConnection` does.
 */
export function switchToMemoryJournal(db: SyncDatabase): void {
  asSetupFailure(() => {
    const actual = stringOrNull(readColumn(db, 'PRAGMA journal_mode = MEMORY', 'journal_mode'));
    if (actual !== IN_MEMORY_JOURNAL) throw setupFailed({ reason: 'journal-mode', actual });
  });
}

/**
 * Undoes `switchToMemoryJournal`: `db` is in WAL mode again, as every database the app opens. It
 * writes only the header, and without a `-journal` file: one whose delete a power loss undoes would
 * be rolled back into the database at a later open.
 *
 * @throws {DatabaseError} `connection-setup-failed`, as `setUpConnection` does.
 */
export function switchToWriteAheadLog(db: SyncDatabase): void {
  asSetupFailure(() => enableWriteAheadLog(db));
}

/** `run()`; an error of the driver becomes `connection-setup-failed`. */
function asSetupFailure(run: () => void): void {
  try {
    run();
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

/** Step 2 of the setup. Never throws: `hasCheckpointFullFsync` tells whether it is in effect. */
function requestCheckpointFullFsync(db: SyncDatabase): void {
  try {
    setCheckpointFullFsync(db);
  } catch {
    // Stays off; the setup goes on.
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

/** Two fields of the database header SQLite itself does not use, each a signed 32-bit integer. */
export interface HeaderFields {
  readonly applicationId: number;
  readonly userVersion: number;
}

/** A pragma whose failed read-back is a `PragmaNotSetError`. */
export type ReadBackPragma = 'application_id' | 'user_version' | 'checkpoint_fullfsync';

/**
 * A pragma reads back another value than was just set. A problem of the build or the driver, never
 * damage of the data. Kept out of the public API; it names the pragma, never a value.
 */
export class PragmaNotSetError extends Error {
  override readonly name = 'PragmaNotSetError';
  readonly code = 'pragmaNotSet';
  readonly pragma: ReadBackPragma;

  constructor(pragma: ReadBackPragma) {
    super(`${pragma} reads back another value than was set`);
    this.pragma = pragma;
  }
}

/**
 * Sets both header fields of `db` and reads both back. It opens no transaction; inside one, both
 * change together with it. The setters answer with no row, so `run` leaves nothing active.
 *
 * @throws {RangeError} before any SQL, if a field is no signed 32-bit integer.
 * @throws {PragmaNotSetError} if a field reads back another value.
 */
export function writeHeaderFields(db: SyncDatabase, fields: HeaderFields): void {
  const { applicationId, userVersion } = fields;
  if (!isInt32(applicationId) || !isInt32(userVersion)) {
    throw new RangeError('a header field is no signed 32-bit integer');
  }
  db.run(`PRAGMA application_id = ${applicationId}`);
  db.run(`PRAGMA user_version = ${userVersion}`);
  requireReadBack(db, 'application_id', applicationId);
  requireReadBack(db, 'user_version', userVersion);
}

/**
 * Both header fields of `db`, or null if one does not read as a signed 32-bit integer. Unlike the
 * bytes of the file, the pragmas also see what is still in `-wal`. It writes nothing.
 */
export function readHeaderFields(db: SyncDatabase): HeaderFields | null {
  const applicationId = readColumn(db, 'PRAGMA application_id', 'application_id');
  const userVersion = readColumn(db, 'PRAGMA user_version', 'user_version');
  if (typeof applicationId !== 'number' || typeof userVersion !== 'number') return null;
  return isInt32(applicationId) && isInt32(userVersion) ? { applicationId, userVersion } : null;
}

/**
 * Turns `F_FULLFSYNC` for the checkpoints of this connection on and reads it back. SQLite accepts the
 * pragma on every platform; it has an effect only where the system has that call (iOS). There a
 * checkpoint then makes the drive store the copied pages before the log is given up, so a power loss
 * cannot keep the emptied log and lose the pages. No code turns it off again.
 *
 * @throws {PragmaNotSetError} if it does not read back as on.
 */
export function setCheckpointFullFsync(db: SyncDatabase): void {
  db.run('PRAGMA checkpoint_fullfsync = ON');
  requireReadBack(db, 'checkpoint_fullfsync', 1);
}

/**
 * Whether the checkpoints of `db` ask for `F_FULLFSYNC`; false if that cannot be read. True does not
 * show a device that refuses it: SQLite falls back to `fsync` without an error.
 */
export function hasCheckpointFullFsync(db: SyncDatabase): boolean {
  try {
    return readColumn(db, 'PRAGMA checkpoint_fullfsync', 'checkpoint_fullfsync') === 1;
  } catch {
    return false;
  }
}

function requireReadBack(db: SyncDatabase, pragma: ReadBackPragma, expected: number): void {
  if (readColumn(db, `PRAGMA ${pragma}`, pragma) !== expected) throw new PragmaNotSetError(pragma);
}

/** True for a signed 32-bit integer: `| 0` changes every other value. */
const isInt32 = (value: number): boolean => (value | 0) === value;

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
