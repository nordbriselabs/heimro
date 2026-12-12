/**
 * The synchronous write transaction (ADR-0011, point 2): writes that belong together – an entity
 * row and its `change_log` entry, a cascade of soft deletes – commit together or not at all.
 *
 * It runs its own `BEGIN IMMEDIATE` / `COMMIT` / `ROLLBACK` as `sql` templates
 * (`./sql-transaction`), like the migration runner, instead of Drizzle's `db.transaction`
 * (founder decision F1 on #47). That keeps the intent of ADR-0011, point 2 – one synchronous
 * transaction no `await` can leave – while tests and the app run through the same code on every
 * driver, and the first error is never replaced by an error of the ROLLBACK.
 */
import { DatabaseError } from '../database/errors';
import type { MigratedDatabase } from '../database/types';
import { TIMESTAMP_LIMIT } from '../schema/timestamp-columns';
import type { Clock, Timestamp } from '../sync';
import { isLowercaseUuidV7 } from '../uuid';
import type { DeviceId } from './device-id';
import { begin, commit, errorAfterRollback } from './sql-transaction';
import { writeFailed, type WriteFailedOptions } from './write-error';

/** What a write transaction needs; the app builds it once per connection. */
export interface WriteContext {
  /** The migrated database to write to. */
  readonly db: MigratedDatabase;
  /** Read once per transaction, for every timestamp it writes. */
  readonly clock: Clock;
  /** This device's ID from `ensureDeviceId`, for the `change_log` entries. */
  readonly deviceId: DeviceId;
}

/**
 * What the callback of `writeTransaction` writes with. Every write of one transaction uses the
 * same `now`, so an entity's `updated_at` and its `change_log.changed_at` are equal by
 * construction (spec → "`change_log` format").
 *
 * The Writer hands out no database: every statement of the transaction, reads included, goes
 * through `run`. A read accessor would hand out the same Drizzle database, which can write too,
 * so one method for both keeps writes possible only where they are checked.
 *
 * The Writer is sticky: once a statement failed, it refuses every later one. After some errors,
 * such as `SQLITE_FULL`, SQLite ends the transaction itself; a callback that caught the error and
 * wrote on would otherwise commit each later write on its own (autocommit). For the same reason
 * it refuses every statement once `writeTransaction` returned or threw, such as one after an
 * `await`.
 */
export interface Writer {
  /** The transaction's time, ms UTC (ADR-0007), read from the clock once before `BEGIN`. */
  readonly now: Timestamp;
  /** This device's ID. */
  readonly deviceId: DeviceId;
  /**
   * Runs one statement inside the open transaction and returns its result.
   *
   * Repositories never write a synced table through it: they write through `insertEntity`,
   * `updateEntity` and `softDeleteEntity` (`./entity-writes.ts`), which pair every row with its
   * `change_log` entry. They do read through it inside a transaction, e.g. the siblings of a
   * reorder.
   *
   * `statement` runs the statement on the database it is given and nothing else: it keeps no
   * reference to `db` and returns no query builder, and runs no `BEGIN`, `COMMIT`, `ROLLBACK` or
   * `SAVEPOINT`, which would end the transaction without the Writer noticing. Whatever it throws
   * counts as a driver error.
   *
   * A Drizzle query builder is a thenable that runs only when executed (`.run()` or `.all()`;
   * home-core never uses `.get()`, #127) or awaited. Returned unexecuted, it would have written
   * nothing while the rest of the transaction commits, or it would run later, outside the
   * transaction, in autocommit. So the type refuses a thenable result, and at runtime `run` fails
   * the Writer and throws, without handing the builder back: the callback cannot run it after the
   * transaction ended. Only a `statement` that breaks the rule above and keeps its own reference
   * still could.
   *
   * @param entity The table of the statement, for the error (see the `write-failed` detail).
   * @throws {DatabaseError} `write-failed` (step `statement`) if `statement` throws, with its
   *   error as the hidden `cause`. The Writer is failed from then on, and `writeTransaction`
   *   rolls back and throws this error, even if the callback catches it and returns normally.
   * @throws {ThenableStatementResultError} if `statement` returns a thenable, such as an
   *   unexecuted query builder. The Writer is failed from then on, as for `write-failed`.
   * @throws {WriterRefusedError} without running `statement`, if an earlier statement failed
   *   (`writerFailed`) or `writeTransaction` has returned or thrown (`writerClosed`).
   */
  run<R>(
    entity: WriteFailedOptions['entity'],
    statement: (db: MigratedDatabase) => SyncResult<R>,
  ): SyncResult<R>;
}

/** Why a `Writer` refused a statement (see `WriterRefusedError`). */
export type WriterRefusal = 'writerFailed' | 'writerClosed';

/**
 * `Writer.run` was called after an earlier statement of the transaction failed (`writerFailed`),
 * or after `writeTransaction` returned or threw (`writerClosed`). A programmer error: the call
 * did not touch the database. Kept out of the public API. `message` is for logs only.
 */
export class WriterRefusedError extends Error {
  override readonly name = 'WriterRefusedError';
  readonly code: WriterRefusal;

  constructor(code: WriterRefusal) {
    super(
      code === 'writerFailed'
        ? 'a statement of this write transaction failed, so the Writer refuses every later one'
        : 'the write transaction has ended, so its Writer refuses every statement',
    );
    this.code = code;
  }
}

/**
 * The callback's result, or `never` for a promise or any other thenable: code after an `await`
 * would run after the COMMIT or ROLLBACK, outside the transaction, so the type refuses it.
 */
export type SyncResult<T> = T extends PromiseLike<unknown> ? never : T;

/**
 * The clock returned a time before 1970, an invalid `Date`, or a time that is no safe integer or
 * lies after `TIMESTAMP_LIMIT` (8.64e15, ADR-0012 R6). A real `Date` holds whole milliseconds up
 * to that bound only, so the last two need a fake `Clock`. A programmer or platform error, not
 * user input: thrown before `BEGIN`, so nothing is written, and kept out of the public API.
 * `message` is for logs only.
 */
export class InvalidWriteTimeError extends Error {
  override readonly name = 'InvalidWriteTimeError';
  readonly code = 'invalidWriteTime';
  /** The rejected value of `clock.now().getTime()`. */
  readonly timestamp: number;

  constructor(timestamp: number) {
    super(
      `a write needs a valid time from 1970 to TIMESTAMP_LIMIT (8.64e15 ms), the clock returned ${timestamp}`,
    );
    this.timestamp = timestamp;
  }
}

/**
 * The `deviceId` of the write context is no lowercase UUID v7, the only form `ensureDeviceId`
 * returns (ADR-0007): e.g. a string an untyped caller put into the public `RepositoryContext`, or
 * a Drizzle `SQL` object. Every `change_log` entry of the transaction would carry it for good. A
 * programmer or wiring error, not user input: thrown before `BEGIN`, so nothing is written, and
 * kept out of the public API. `message` holds no value.
 */
export class InvalidWriteDeviceIdError extends Error {
  override readonly name = 'InvalidWriteDeviceIdError';
  readonly code = 'invalidWriteDeviceId';

  constructor() {
    super('a write needs the device ID from ensureDeviceId, a lowercase UUID v7');
  }
}

/**
 * A statement given to `Writer.run` returned a promise or another thenable, such as a Drizzle
 * query builder that was never executed (`db.insert(t).values(x)` without `.run()`). A programmer
 * error that the type of `run` already refuses; at runtime the Writer is failed and
 * `writeTransaction` rolls back. Kept out of the public API. `message` is for logs only.
 */
export class ThenableStatementResultError extends Error {
  override readonly name = 'ThenableStatementResultError';
  readonly code = 'thenableStatementResult';

  constructor() {
    super('a statement of Writer.run must execute its query and must not return a query builder');
  }
}

/** What fails a Writer: a statement's `write-failed`, or a statement that returned a thenable. */
type WriterFailure = DatabaseError | ThenableStatementResultError;

/**
 * The callback returned a promise or another thenable. A programmer error that the type of
 * `writeTransaction` already refuses; at runtime the transaction is rolled back, so nothing the
 * callback wrote before its first `await` stays. Kept out of the public API.
 */
export class AsyncTransactionCallbackError extends Error {
  override readonly name = 'AsyncTransactionCallbackError';
  readonly code = 'asyncTransactionCallback';

  constructor() {
    super('the callback of writeTransaction must be synchronous and must not return a promise');
  }
}

/**
 * Runs `write` in one `BEGIN IMMEDIATE` transaction and commits it; returns what `write` returned.
 *
 * 1. Check the device ID (`InvalidWriteDeviceIdError`), then read the clock once (a time out of
 *    range throws `InvalidWriteTimeError`), both before `BEGIN`.
 * 2. `BEGIN IMMEDIATE`, which takes the write lock now rather than at the first write. Nesting is
 *    not supported: a second `BEGIN` inside an open transaction fails at step `begin`.
 * 3. `write(writer)`, whose statements all go through `writer.run`. If a statement failed, even
 *    one whose error the callback caught: ROLLBACK, then throw that statement's `write-failed`
 *    (or `ThenableStatementResultError`), the first error of the transaction. Else, if `write` throws, or returns a thenable
 *    (`AsyncTransactionCallbackError`): ROLLBACK, then rethrow that error unchanged, the same
 *    object.
 * 4. `COMMIT`. If it throws: ROLLBACK, then `write-failed` at step `commit`.
 * 5. Close the Writer, whatever happened: it refuses every later statement (`writerClosed`), so
 *    code after an `await` in the callback writes nothing.
 *
 * Only the first error is thrown. If the ROLLBACK fails too, `rollback-failed` is thrown instead,
 * with the error step 3 or 4 would have thrown as its `cause` and the ROLLBACK's as its
 * `cleanupError`. After some errors, such as `SQLITE_FULL`, SQLite ends the transaction itself;
 * the ROLLBACK then finds none, which is no `rollback-failed`, so the first error is thrown.
 *
 * Every write made through `writer.run` commits with the others or not at all: after a failed
 * statement the Writer runs no other (see `Writer`), so none can land outside the transaction.
 * A write that bypasses `writer.run` has no such guarantee.
 *
 * @throws {DatabaseError} `write-failed` (step `begin`, `statement` or `commit`) or
 *   `rollback-failed`.
 * @throws {InvalidWriteDeviceIdError} if `context.deviceId` is no lowercase UUID v7; nothing is
 *   read or written.
 * @throws {InvalidWriteTimeError} if the clock returns a time out of range; nothing is written.
 * @throws {AsyncTransactionCallbackError} if `write` returns a thenable.
 * Whatever `write` throws is rethrown unchanged, unless a statement failed before.
 */
export function writeTransaction<T>(
  context: WriteContext,
  write: (writer: Writer) => SyncResult<T>,
): SyncResult<T> {
  const deviceId = checkedDeviceId(context.deviceId);
  const now = readWriteTime(context.clock);
  begin(context.db);
  const session = openWriter({ db: context.db, now, deviceId });
  try {
    return runAndCommit(context.db, session, write);
  } finally {
    session.close();
  }
}

/** Steps 3 and 4 of `writeTransaction`; the transaction is open when it starts. */
function runAndCommit<T>(
  db: MigratedDatabase,
  session: WriterSession,
  write: (writer: Writer) => SyncResult<T>,
): SyncResult<T> {
  let result: SyncResult<T>;
  try {
    result = write(session.writer);
    if (isThenable(result)) throw new AsyncTransactionCallbackError();
  } catch (error) {
    throw errorAfterRollback(db, session.failure() ?? error);
  }
  const failure = session.failure();
  // The callback caught a statement's error and returned: refuse to commit what came before it.
  if (failure !== undefined) throw errorAfterRollback(db, failure);
  commit(db);
  return result;
}

/** The Writer of one transaction, and its state for `writeTransaction`. */
interface WriterSession {
  readonly writer: Writer;
  /** The error of the first failed statement; undefined while none failed. */
  failure(): WriterFailure | undefined;
  /** Makes the Writer refuse every later statement. */
  close(): void;
}

/** What `openWriter` needs. */
interface WriterOptions {
  readonly db: MigratedDatabase;
  readonly now: Timestamp;
  readonly deviceId: DeviceId;
}

/** A Writer for the transaction open on `db` (see `Writer` for its rules). */
function openWriter({ db, now, deviceId }: WriterOptions): WriterSession {
  let failure: WriterFailure | undefined;
  let closed = false;
  /** Fails the Writer with `error`, unless a statement failed before (a nested `run`). */
  const fail = (error: WriterFailure): WriterFailure => {
    failure ??= error;
    return failure;
  };
  /** Runs `statement`; whatever it throws fails the Writer as `write-failed`. */
  const execute = <R>(entity: WriteFailedOptions['entity'], statement: () => R): R => {
    try {
      return statement();
    } catch (error) {
      throw fail(writeFailed({ step: 'statement', entity, error }));
    }
  };
  const writer: Writer = {
    now,
    deviceId,
    run(entity, statement) {
      if (closed) throw new WriterRefusedError('writerClosed');
      if (failure !== undefined) throw new WriterRefusedError('writerFailed');
      const result = execute(entity, () => statement(db));
      if (isThenable(result)) throw fail(new ThenableStatementResultError());
      return result;
    },
  };
  // Frozen, so no callback can swap `now` after `readWriteTime` checked it, or `deviceId`.
  Object.freeze(writer);
  return {
    writer,
    failure: () => failure,
    close: () => {
      closed = true;
    },
  };
}

/**
 * The clock's time for one transaction: a safe integer from 0 to `TIMESTAMP_LIMIT`, so every
 * timestamp the helpers stamp with it keeps ADR-0012 R6. Also the `now` of a purge run
 * (`./trash-purge.ts`), which decides before its transactions whether groups are due.
 *
 * @throws {InvalidWriteTimeError} if the clock returns a time out of range.
 */
export function readWriteTime(clock: Clock): Timestamp {
  const now = clock.now().getTime();
  if (!Number.isSafeInteger(now) || now < 0 || now > TIMESTAMP_LIMIT) {
    throw new InvalidWriteTimeError(now);
  }
  return now;
}

/**
 * The context's device ID, checked at runtime: its `DeviceId` brand holds only for typed callers,
 * and the value goes unchanged into `change_log.device_id`.
 */
function checkedDeviceId(deviceId: DeviceId): DeviceId {
  if (!isLowercaseUuidV7(deviceId)) throw new InvalidWriteDeviceIdError();
  return deviceId;
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
  if ((typeof value !== 'object' && typeof value !== 'function') || value === null) return false;
  return 'then' in value && typeof value.then === 'function';
}
