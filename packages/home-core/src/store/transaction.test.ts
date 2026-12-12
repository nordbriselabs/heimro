import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sql, type SQL, type SQLWrapper } from 'drizzle-orm';
import { SQLiteSyncDialect } from 'drizzle-orm/sqlite-core';
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import { DatabaseError } from '../database/errors';
import type { MigratedDatabase, SyncDatabase } from '../database/types';
import { runMigrations } from '../migrations/runner';
import { changeLog } from '../schema/change-log';
import { floor, property } from '../schema/tables';
import { TIMESTAMP_LIMIT } from '../schema/timestamp-columns';
import type { Clock } from '../sync';
import { openFileDatabase, type TestDatabase } from '../testing/file-database';
import { openMigratedDatabase, type MigratedTestDatabase } from '../testing/migrated-database';
import { ensureDeviceId, type DeviceId } from './device-id';
import {
  AsyncTransactionCallbackError,
  InvalidWriteDeviceIdError,
  InvalidWriteTimeError,
  ThenableStatementResultError,
  WriterRefusedError,
  writeTransaction,
  type WriteContext,
  type Writer,
} from './transaction';

// Synthetic data only.
const NOW = 1_795_107_600_000;
const PROPERTY_ID = '019a8f3c-5e2b-7d41-9c3a-000000000001';
const MISSING_PROPERTY_ID = '019a8f3c-5e2b-7d41-9c3a-0000000000ff';
const FLOOR_ID = '019a8f3c-5e2b-7d41-9c3a-000000000002';

const fixedClock: Clock = { now: () => new Date(NOW) };

/** Writes one property row and its `change_log` entry by hand, as `insertEntity` does. */
function writePropertyWithLog(writer: Writer, name = 'Synthetic house'): void {
  writer.run('property', (db) =>
    db
      .insert(property)
      .values({
        id: PROPERTY_ID,
        name,
        createdAt: writer.now,
        updatedAt: writer.now,
        deletedAt: null,
      })
      .run(),
  );
  writer.run('change_log', (db) =>
    db
      .insert(changeLog)
      .values({
        entity: 'property',
        entityId: PROPERTY_ID,
        op: 'insert',
        changedAt: writer.now,
        deviceId: writer.deviceId,
      })
      .run(),
  );
}

/** Inserts a floor of a property that does not exist, which the foreign key refuses. */
function writeDanglingFloor(writer: Writer): void {
  writer.run('floor', (db) =>
    db
      .insert(floor)
      .values({
        id: FLOOR_ID,
        propertyId: MISSING_PROPERTY_ID,
        name: 'Synthetic floor',
        sortOrder: 0,
        createdAt: writer.now,
        updatedAt: writer.now,
      })
      .run(),
  );
}

/** A property insert that is built but never executed: no `.run()`. */
const unexecutedPropertyInsert = (db: MigratedDatabase) =>
  db.insert(property).values(propertyRow());

/** The same statement as plain JavaScript could pass it to `run`, past the type that refuses it. */
const unexecutedStatement = unexecutedPropertyInsert as unknown as (db: MigratedDatabase) => never;

const contents = (db: SyncDatabase) => ({
  properties: db.select().from(property).all(),
  floors: db.select().from(floor).all(),
  changeLog: db.select().from(changeLog).all(),
});

const EMPTY = { properties: [], floors: [], changeLog: [] };

/** The error `run` throws; fails the test if it returns. */
function thrownBy(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error('expected a throw');
}

/** The `DatabaseError` `run` throws; fails the test on anything else. */
function databaseErrorOf(run: () => unknown): DatabaseError {
  const error = thrownBy(run);
  if (error instanceof DatabaseError) return error;
  throw new Error(`expected a DatabaseError, got ${String(error)}`);
}

const dialect = new SQLiteSyncDialect();

/** The SQL text of what `db.run` was given. */
const sqlText = (query: SQLWrapper | string): string =>
  typeof query === 'string' ? query : dialect.sqlToQuery(query.getSQL()).sql;

/** `db`, whose `run` throws `error` for the statement `statement` and runs everything else. */
function failingOn(db: MigratedDatabase, statement: string, error: unknown): MigratedDatabase {
  const run = (query: SQL | string): unknown => {
    if (sqlText(query) === statement) throw error;
    return db.run(query);
  };
  return new Proxy(db, {
    get: (target, key, receiver) => (key === 'run' ? run : Reflect.get(target, key, receiver)),
  });
}

describe('writeTransaction', () => {
  let opened: MigratedTestDatabase;
  let context: WriteContext;

  beforeEach(() => {
    opened = openMigratedDatabase();
    context = { db: opened.database, clock: fixedClock, deviceId: opened.deviceId };
  });

  afterEach(() => {
    if (opened.client.open) opened.client.close();
  });

  it('commits every write of the callback and returns its result', () => {
    const result = writeTransaction(context, (writer) => {
      writePropertyWithLog(writer);
      return 'written';
    });

    expect(result).toBe('written');
    expect(opened.client.inTransaction).toBe(false);
    const { properties, changeLog: entries } = contents(opened.database);
    expect(properties).toEqual([
      expect.objectContaining({ id: PROPERTY_ID, createdAt: NOW, updatedAt: NOW }),
    ]);
    expect(entries).toEqual([
      expect.objectContaining({ entityId: PROPERTY_ID, changedAt: NOW, deviceId: opened.deviceId }),
    ]);
  });

  it('hands the callback the time and the device ID, and runs statements inside the transaction', () => {
    const seen = writeTransaction(context, (writer) => ({
      now: writer.now,
      deviceId: writer.deviceId,
      statement: writer.run(null, (db) => ({
        db,
        inTransaction: opened.client.inTransaction,
      })),
    }));

    expect(seen).toEqual({
      now: NOW,
      deviceId: opened.deviceId,
      statement: { db: opened.database, inTransaction: true },
    });
  });

  it('hands out no database outside run', () => {
    const keys = writeTransaction(context, (writer) => Object.keys(writer).sort());

    expect(keys).toEqual(['deviceId', 'now', 'run']);
  });

  it('reads the clock exactly once, before BEGIN, for every write', () => {
    let tick = NOW;
    const clock = { now: vi.fn(() => new Date(tick++)) };
    const times: number[] = [];

    writeTransaction({ ...context, clock }, (writer) => {
      times.push(writer.now);
      writePropertyWithLog(writer);
      times.push(writer.now);
    });

    expect(clock.now).toHaveBeenCalledOnce();
    expect(times).toEqual([NOW, NOW]);
    const { properties, changeLog: entries } = contents(opened.database);
    expect(properties[0]?.updatedAt).toBe(entries[0]?.changedAt);
  });

  it('rolls everything back and rethrows the same error when the callback throws', () => {
    const callbackError = new Error('synthetic failure after the entity write');

    const error = thrownBy(() =>
      writeTransaction(context, (writer) => {
        writePropertyWithLog(writer);
        throw callbackError;
      }),
    );

    expect(error).toBe(callbackError);
    expect(contents(opened.database)).toEqual(EMPTY);
    expect(opened.client.inTransaction).toBe(false);
  });

  it('rethrows a non-Error value unchanged', () => {
    const thrown = { synthetic: 'not an Error' };

    expect(
      thrownBy(() =>
        writeTransaction(context, () => {
          throw thrown;
        }),
      ),
    ).toBe(thrown);
  });

  it('throws write-failed at step statement for a driver error and rolls back earlier writes', () => {
    const error = databaseErrorOf(() =>
      writeTransaction(context, (writer) => {
        writePropertyWithLog(writer);
        writeDanglingFloor(writer);
      }),
    );

    expect(error.detail).toEqual({
      code: 'write-failed',
      step: 'statement',
      reason: 'error',
      entity: 'floor',
    });
    expect(error.cause).toMatchObject({ code: 'SQLITE_CONSTRAINT_FOREIGNKEY' });
    expect(contents(opened.database)).toEqual(EMPTY);
    expect(opened.client.inTransaction).toBe(false);
  });

  it('commits nothing when the callback swallows a constraint error and returns', () => {
    let caught: unknown;

    const error = databaseErrorOf(() =>
      writeTransaction(context, (writer) => {
        writePropertyWithLog(writer);
        try {
          // The same primary key again: SQLite aborts only this statement, the transaction stays.
          writer.run('property', (db) => db.insert(property).values(propertyRow()).run());
        } catch (swallowed) {
          caught = swallowed;
        }
        return 'returned normally';
      }),
    );

    expect(error).toBe(caught);
    expect(error.detail).toEqual({
      code: 'write-failed',
      step: 'statement',
      reason: 'error',
      entity: 'property',
    });
    expect(error.cause).toMatchObject({ code: 'SQLITE_CONSTRAINT_PRIMARYKEY' });
    expect(contents(opened.database)).toEqual(EMPTY);
    expect(opened.client.inTransaction).toBe(false);
  });

  it('refuses every statement after a failed one, without running it', () => {
    const later = vi.fn();
    let refusal: unknown;

    const error = databaseErrorOf(() =>
      writeTransaction(context, (writer) => {
        thrownBy(() => writeDanglingFloor(writer));
        refusal = thrownBy(() => writer.run('property', later));
      }),
    );

    expect(refusal).toBeInstanceOf(WriterRefusedError);
    expect(refusal).toMatchObject({ code: 'writerFailed' });
    expect(later).not.toHaveBeenCalled();
    expect(error.detail).toMatchObject({ code: 'write-failed', entity: 'floor' });
  });

  it('keeps the first error when a nested run fails inside a statement', () => {
    let inner: unknown;

    const error = databaseErrorOf(() =>
      writeTransaction(context, (writer) => {
        writer.run('property', () => {
          inner = thrownBy(() => writeDanglingFloor(writer));
          throw inner;
        });
      }),
    );

    expect(error).toBe(inner);
    expect(error.detail).toMatchObject({
      code: 'write-failed',
      step: 'statement',
      entity: 'floor',
    });
    expect(contents(opened.database)).toEqual(EMPTY);
  });

  it('rejects an unexecuted query builder, rolls back and writes nothing', () => {
    let refusal: unknown;

    const error = thrownBy(() =>
      writeTransaction(context, (writer) => {
        writer.run('change_log', (db) =>
          db
            .insert(changeLog)
            .values({
              entity: 'property',
              entityId: PROPERTY_ID,
              op: 'insert',
              changedAt: writer.now,
              deviceId: writer.deviceId,
            })
            .run(),
        );
        writer.run('property', unexecutedStatement);
        refusal = thrownBy(() => writer.run('property', (db) => db.select().from(property).all()));
      }),
    );

    expect(error).toBeInstanceOf(ThenableStatementResultError);
    expect(error).toMatchObject({ code: 'thenableStatementResult' });
    expect(refusal).toBeUndefined();
    expect(contents(opened.database)).toEqual(EMPTY);
    expect(opened.client.inTransaction).toBe(false);
  });

  it('fails the Writer on an unexecuted query builder even when the callback catches it', async () => {
    let returned: unknown = 'not set';
    let caught: unknown;
    let refusal: unknown;

    const error = thrownBy(() =>
      writeTransaction(context, (writer) => {
        try {
          returned = writer.run('property', unexecutedStatement);
        } catch (thrown) {
          caught = thrown;
        }
        refusal = thrownBy(() => writePropertyWithLog(writer));
      }),
    );
    // Give a builder that ran later, such as one awaited, the time to land.
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(error).toBe(caught);
    expect(error).toBeInstanceOf(ThenableStatementResultError);
    // `run` never handed the builder back, so the callback cannot run it after the transaction.
    expect(returned).toBe('not set');
    expect(refusal).toMatchObject({ code: 'writerFailed' });
    expect(contents(opened.database)).toEqual(EMPTY);
    expect(opened.client.inTransaction).toBe(false);
  });

  it('throws the failed statement error, not a later one the callback throws', () => {
    let first: unknown;

    const error = thrownBy(() =>
      writeTransaction(context, (writer) => {
        first = thrownBy(() => writeDanglingFloor(writer));
        throw new Error('synthetic error after the swallowed one');
      }),
    );

    expect(error).toBe(first);
    expect(contents(opened.database)).toEqual(EMPTY);
  });

  it('throws rollback-failed with the failed statement error as cause when the ROLLBACK fails', () => {
    const rollbackError = new Error('synthetic rollback error');
    const db = failingOn(opened.database, 'ROLLBACK', rollbackError);
    let first: unknown;

    const error = databaseErrorOf(() =>
      writeTransaction({ ...context, db }, (writer) => {
        first = thrownBy(() => writeDanglingFloor(writer));
      }),
    );

    expect(error.detail).toEqual({ code: 'rollback-failed' });
    expect(error.cause).toBe(first);
    expect(error.cleanupError).toBe(rollbackError);
    opened.database.run(sql`ROLLBACK`);
  });

  it.each([
    ['returned', () => undefined],
    [
      'thrown',
      () => {
        throw new Error('synthetic');
      },
    ],
  ])('refuses every statement once writeTransaction has %s', (_, end) => {
    let kept: Writer | undefined;
    thrownBy(() => {
      writeTransaction(context, (writer) => {
        kept = writer;
        end();
      });
      throw new Error('ended');
    });
    const statement = vi.fn();

    const refusal = thrownBy(() => kept?.run('property', statement));

    expect(refusal).toBeInstanceOf(WriterRefusedError);
    expect(refusal).toMatchObject({ code: 'writerClosed' });
    expect(statement).not.toHaveBeenCalled();
    expect(contents(opened.database)).toEqual(EMPTY);
  });

  it('refuses a write after an await and writes nothing', async () => {
    let pending: Promise<void> = Promise.resolve();
    // An async callback the type refuses, as plain JavaScript could pass it.
    const asyncWrite = ((writer: Writer) => {
      pending = (async () => {
        await Promise.resolve();
        writePropertyWithLog(writer);
      })();
      return pending;
    }) as unknown as (writer: Writer) => never;

    expect(() => writeTransaction(context, asyncWrite)).toThrow(AsyncTransactionCallbackError);
    await expect(pending).rejects.toMatchObject({ code: 'writerClosed' });

    expect(contents(opened.database)).toEqual(EMPTY);
    expect(opened.client.inTransaction).toBe(false);
  });

  it('keeps the database usable after a rollback', () => {
    thrownBy(() =>
      writeTransaction(context, (writer) => {
        writePropertyWithLog(writer);
        throw new Error('synthetic');
      }),
    );

    writeTransaction(context, (writer) => writePropertyWithLog(writer));

    expect(contents(opened.database).properties).toHaveLength(1);
  });

  it('rejects an async callback at runtime and keeps nothing it wrote', async () => {
    let afterAwait: Promise<void> = Promise.resolve();
    // An async callback the type refuses, as plain JavaScript could pass it.
    const asyncWrite = ((writer: Writer) => {
      writePropertyWithLog(writer);
      afterAwait = Promise.resolve();
      return afterAwait;
    }) as unknown as (writer: Writer) => never;

    const error = thrownBy(() => writeTransaction(context, asyncWrite));
    await afterAwait;

    expect(error).toBeInstanceOf(AsyncTransactionCallbackError);
    expect(error).toMatchObject({ code: 'asyncTransactionCallback' });
    expect(contents(opened.database)).toEqual(EMPTY);
    expect(opened.client.inTransaction).toBe(false);
  });

  it.each([
    ['an object with then', { then: () => undefined }],
    ['a function with then', Object.assign(() => undefined, { then: () => undefined })],
  ])('rejects %s like a promise', (_, thenable) => {
    const write = (() => thenable) as unknown as (writer: Writer) => never;

    expect(() => writeTransaction(context, write)).toThrow(AsyncTransactionCallbackError);
    expect(opened.client.inTransaction).toBe(false);
  });

  it.each([
    ['null', null],
    ['an object without then', { then: 'not a function' }],
    ['a function', () => undefined],
  ])('returns %s unchanged', (_, value) => {
    expect(writeTransaction(context, () => value)).toBe(value);
  });

  it.each([
    ['an invalid Date', Number.NaN],
    ['a negative time', -1],
    ['a time after the latest Date', 8.64e15 + 1],
  ])('refuses %s from the clock before BEGIN', (_, time) => {
    const write = vi.fn();

    const error = thrownBy(() =>
      writeTransaction({ ...context, clock: { now: () => new Date(time) } }, write),
    );

    expect(error).toBeInstanceOf(InvalidWriteTimeError);
    expect(error).toMatchObject({ code: 'invalidWriteTime' });
    expect(write).not.toHaveBeenCalled();
    expect(opened.client.inTransaction).toBe(false);
  });

  it.each([
    ['one ms after TIMESTAMP_LIMIT', TIMESTAMP_LIMIT + 1],
    ['the largest safe integer', Number.MAX_SAFE_INTEGER],
  ])('refuses %s from a fake clock before BEGIN, as no real Date holds it', (_, time) => {
    // A Date whose getTime() lies: the only way to get a safe integer beyond the bound.
    const fakeDate = Object.assign(new Date(NOW), { getTime: () => time });
    const write = vi.fn();

    const error = thrownBy(() =>
      writeTransaction({ ...context, clock: { now: () => fakeDate } }, write),
    );

    expect(error).toBeInstanceOf(InvalidWriteTimeError);
    expect(error).toMatchObject({ code: 'invalidWriteTime', timestamp: time });
    expect(String(error)).toContain('from 1970 to TIMESTAMP_LIMIT (8.64e15 ms)');
    expect(write).not.toHaveBeenCalled();
    expect(opened.client.inTransaction).toBe(false);
    expect(contents(opened.database)).toEqual(EMPTY);
  });

  it.each([
    ['a UUID v7 in uppercase', '019A8F3C-5E2B-7D41-9C3A-0000000000D1'],
    ['a UUID v4', '0b7f2c1e-4d3a-4f6b-9c2d-8e1f0a3b5c7d'],
    ['an empty string', ''],
    ['undefined', undefined],
    ['a SQL object', sql`'x'`],
  ])('refuses %s as the device ID before the clock and BEGIN', (_, deviceId) => {
    const statements: string[] = [];
    const recordingDb = new Proxy(opened.database, {
      get: (target, key, receiver) =>
        key === 'run'
          ? (query: SQL | string) => {
              statements.push(sqlText(query));
              return target.run(query);
            }
          : Reflect.get(target, key, receiver),
    });
    const clock = { now: vi.fn(() => new Date(NOW)) };
    const write = vi.fn();
    const untyped = { db: recordingDb, clock, deviceId } as unknown as WriteContext;

    const error = thrownBy(() => writeTransaction(untyped, write));

    expect(error).toBeInstanceOf(InvalidWriteDeviceIdError);
    expect(error).toMatchObject({ code: 'invalidWriteDeviceId' });
    expect(statements).toEqual([]);
    expect(clock.now).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
    expect(opened.client.inTransaction).toBe(false);
    expect(contents(opened.database)).toEqual(EMPTY);
  });

  it('freezes the Writer, so its time and device ID cannot be swapped after the clock check', () => {
    const writtenAt = writeTransaction(context, (writer) => {
      // The Writer's type is read-only; a caller that ignores it still cannot assign.
      const mutable: { now: number; deviceId: string } = writer;
      expect(Object.isFrozen(writer)).toBe(true);
      expect(() => {
        mutable.now = TIMESTAMP_LIMIT + 1;
      }).toThrow(TypeError);
      expect(() => {
        mutable.deviceId = 'synthetic other device';
      }).toThrow(TypeError);
      writePropertyWithLog(writer);
      return writer.now;
    });

    expect(writtenAt).toBe(NOW);
    expect(contents(opened.database).changeLog).toEqual([
      expect.objectContaining({ changedAt: NOW, deviceId: opened.deviceId }),
    ]);
  });

  it('accepts the earliest and the latest time a Date holds', () => {
    for (const time of [0, 8.64e15]) {
      const now = writeTransaction(
        { ...context, clock: { now: () => new Date(time) } },
        (writer) => writer.now,
      );
      expect(now).toBe(time);
    }
  });

  it('fails at step begin when called inside an open transaction, and leaves that one open', () => {
    const error = databaseErrorOf(() =>
      writeTransaction(context, (writer) => {
        writePropertyWithLog(writer);
        return writeTransaction(context, () => 'nested');
      }),
    );

    // The outer call sees the nested call's error, rolls back and rethrows it unchanged.
    expect(error.detail).toEqual({
      code: 'write-failed',
      step: 'begin',
      reason: 'error',
      entity: null,
    });
    expect(error.cause).toMatchObject({
      cause: { message: expect.stringMatching(/within a transaction/) },
    });
    expect(contents(opened.database)).toEqual(EMPTY);
  });

  it('runs no ROLLBACK when BEGIN fails', () => {
    opened.database.run(sql`BEGIN`);
    try {
      opened.database.insert(property).values(propertyRow()).run();

      databaseErrorOf(() => writeTransaction(context, () => undefined));

      // The caller's transaction is untouched: still open, its write still there.
      expect(opened.client.inTransaction).toBe(true);
      expect(contents(opened.database).properties).toHaveLength(1);
    } finally {
      opened.database.run(sql`ROLLBACK`);
    }
  });

  // Deferred foreign keys are only checked at COMMIT, so the COMMIT itself fails.
  it('rolls back and throws write-failed at step commit when the COMMIT fails', () => {
    const error = databaseErrorOf(() =>
      writeTransaction(context, (writer) => {
        writer.run(null, (db) => db.run(sql`PRAGMA defer_foreign_keys = ON`));
        writePropertyWithLog(writer);
        writeDanglingFloor(writer);
      }),
    );

    expect(error.detail).toEqual({
      code: 'write-failed',
      step: 'commit',
      reason: 'error',
      entity: null,
    });
    expect(error.cause).toMatchObject({ cause: { code: 'SQLITE_CONSTRAINT_FOREIGNKEY' } });
    expect(error.cleanupError).toBeUndefined();
    expect(contents(opened.database)).toEqual(EMPTY);
    expect(opened.client.inTransaction).toBe(false);
  });

  it('throws rollback-failed with the first error as cause when the ROLLBACK fails', () => {
    const rollbackError = new Error('synthetic rollback error');
    const callbackError = new Error('synthetic callback error');
    const db = failingOn(opened.database, 'ROLLBACK', rollbackError);

    const error = databaseErrorOf(() =>
      writeTransaction({ ...context, db }, () => {
        throw callbackError;
      }),
    );

    expect(error.detail).toEqual({ code: 'rollback-failed' });
    expect(error.cause).toBe(callbackError);
    expect(error.cleanupError).toBe(rollbackError);
    opened.database.run(sql`ROLLBACK`);
  });

  // A COMMIT with no transaction open, as after a raw ROLLBACK the Writer's rules forbid.
  it('throws write-failed at step commit, not rollback-failed, when no transaction is active', () => {
    const error = databaseErrorOf(() =>
      writeTransaction(context, (writer) => {
        writePropertyWithLog(writer);
        writer.run(null, (db) => db.run(sql`ROLLBACK`));
      }),
    );

    expect(error.detail).toEqual({
      code: 'write-failed',
      step: 'commit',
      reason: 'error',
      entity: null,
    });
    expect(error.cause).toMatchObject({
      cause: { message: expect.stringMatching(/no transaction is active/) },
    });
    expect(error.cleanupError).toBeUndefined();
    expect(opened.client.inTransaction).toBe(false);
    expect(contents(opened.database)).toEqual(EMPTY);
  });

  it('rethrows the first error when SQLite already ended the transaction itself', () => {
    const callbackError = new Error('synthetic callback error');

    const error = thrownBy(() =>
      writeTransaction(context, (writer) => {
        writePropertyWithLog(writer);
        // Like SQLite after some SQLITE_FULL errors: the transaction is gone before the ROLLBACK.
        writer.run(null, (db) => db.run(sql`ROLLBACK`));
        throw callbackError;
      }),
    );

    expect(error).toBe(callbackError);
    expect(opened.client.inTransaction).toBe(false);
    expect(contents(opened.database)).toEqual(EMPTY);
  });

  it('throws rollback-failed when the probe after a failed ROLLBACK cannot close itself', () => {
    const rollbackError = new Error('synthetic rollback error');
    const callbackError = new Error('synthetic callback error');
    const db = failingOn(opened.database, 'ROLLBACK', rollbackError);

    const error = databaseErrorOf(() =>
      writeTransaction({ ...context, db }, () => {
        opened.database.run(sql`ROLLBACK`);
        throw callbackError;
      }),
    );

    expect(error.detail).toEqual({ code: 'rollback-failed' });
    expect(error.cause).toBe(callbackError);
    expect(error.cleanupError).toBe(rollbackError);
    // The probe's BEGIN is still open, as the error warns.
    expect(opened.client.inTransaction).toBe(true);
    opened.database.run(sql`ROLLBACK`);
  });

  it('keeps the commit failure as cause when the ROLLBACK after it fails too', () => {
    const commitError = new Error('synthetic commit error');
    const rollbackError = new Error('synthetic rollback error');
    const db = failingOn(
      failingOn(opened.database, 'COMMIT', commitError),
      'ROLLBACK',
      rollbackError,
    );

    const error = databaseErrorOf(() => writeTransaction({ ...context, db }, () => undefined));

    expect(error.detail).toEqual({ code: 'rollback-failed' });
    expect(error.cause).toBeInstanceOf(DatabaseError);
    expect(error.cause).toMatchObject({
      detail: { code: 'write-failed', step: 'commit', reason: 'error', entity: null },
      cause: commitError,
    });
    expect(error.cleanupError).toBe(rollbackError);
    opened.database.run(sql`ROLLBACK`);
  });

  it('keeps an AsyncTransactionCallbackError as cause when the ROLLBACK fails', () => {
    const db = failingOn(opened.database, 'ROLLBACK', new Error('synthetic rollback error'));
    const write = (() => Promise.resolve()) as unknown as (writer: Writer) => never;

    const error = databaseErrorOf(() => writeTransaction({ ...context, db }, write));

    expect(error.detail).toEqual({ code: 'rollback-failed' });
    expect(error.cause).toBeInstanceOf(AsyncTransactionCallbackError);
    opened.database.run(sql`ROLLBACK`);
  });

  // Checked by `pnpm typecheck` (tsconfig.test.json).
  it('refuses an async callback by type', () => {
    expectTypeOf(writeTransaction(context, () => 1)).toEqualTypeOf<number>();
    expectTypeOf(writeTransaction(context, () => undefined)).toEqualTypeOf<undefined>();
    // An async callback only fits a parameter whose result is `never`.
    expectTypeOf<(writer: Writer) => Promise<number>>().not.toExtend<
      Parameters<typeof writeTransaction<Promise<number>>>[1]
    >();
    expectTypeOf<WriteContext['deviceId']>().toEqualTypeOf<DeviceId>();
    expectTypeOf<WriteContext['db']>().toEqualTypeOf<MigratedDatabase>();
  });

  // Checked by `pnpm typecheck` (tsconfig.test.json).
  it('refuses an unexecuted query builder as a statement result by type', () => {
    type InsertBuilder = ReturnType<typeof unexecutedPropertyInsert>;
    type PropertyRows = ReturnType<typeof selectProperties>;
    const selectProperties = (db: MigratedDatabase) => db.select().from(property).all();

    const rows = writeTransaction(context, (writer) => {
      // A builder only fits a statement whose result is `never`.
      expectTypeOf(writer.run<InsertBuilder>)
        .parameter(1)
        .returns.toBeNever();
      expectTypeOf(unexecutedPropertyInsert).not.toExtend<
        Parameters<typeof writer.run<InsertBuilder>>[1]
      >();
      return writer.run('property', selectProperties);
    });

    expectTypeOf(rows).toEqualTypeOf<PropertyRows>();
    expect(rows).toEqual([]);
  });
});

describe('writeTransaction when storage runs out', () => {
  let directory: string;
  let path: string;
  let db: TestDatabase;
  let full: WriteContext;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'home-core-write-transaction-'));
    path = join(directory, 'home.db');
    db = openFileDatabase(path);
    const { database } = runMigrations(db, {
      clock: fixedClock,
      copyBeforeMigrating: { kind: 'none' },
    });
    if (database === null) throw new Error('expected the bundled migrations to run');
    const deviceId = ensureDeviceId(database, () => '019a8f3c-5e2b-7d41-9c3a-2b7e4f1d6a80');
    const pageCount = db.get<{ page_count: number }>('PRAGMA page_count').page_count;
    // The database may not grow, so a large insert runs out of storage like a full disk.
    db.run(`PRAGMA max_page_count = ${pageCount}`);
    full = { db: database, clock: fixedClock, deviceId };
  });

  afterEach(() => {
    if (db.$client.open) db.$client.close();
    rmSync(directory, { recursive: true, force: true });
  });

  /** Inserts a property too large for the database's remaining pages. */
  const writeHugeProperty = (writer: Writer) =>
    writer.run('property', (database) =>
      database
        .insert(property)
        .values({ ...propertyRow(), id: FLOOR_ID, name: 'x'.repeat(100_000) })
        .run(),
    );

  /** The rows on disk, read on a connection of their own once `db` is closed. */
  function rowsOnDisk(): ReturnType<typeof contents> {
    db.$client.close();
    const reopened = openFileDatabase(path);
    try {
      return contents(reopened);
    } finally {
      reopened.$client.close();
    }
  }

  it('throws write-failed with storage-full and keeps nothing the callback wrote', () => {
    const error = databaseErrorOf(() =>
      writeTransaction(full, (writer) => {
        writePropertyWithLog(writer);
        writeHugeProperty(writer);
      }),
    );

    // SQLite rolled the whole transaction back itself, so the ROLLBACK after it finds none:
    // that is no rollback-failed, and the first error stays.
    expect(error.detail).toEqual({
      code: 'write-failed',
      step: 'statement',
      reason: 'storage-full',
      entity: 'property',
    });
    expect(error.cause).toMatchObject({ code: 'SQLITE_FULL' });
    expect(db.$client.inTransaction).toBe(false);
    expect(rowsOnDisk()).toEqual(EMPTY);
  });

  // SQLite ended the transaction at SQLITE_FULL; a later write would commit on its own.
  it('refuses a write after a swallowed SQLITE_FULL, so nothing lands in autocommit', () => {
    let first: unknown;
    let refusal: unknown;

    const error = thrownBy(() =>
      writeTransaction(full, (writer) => {
        writePropertyWithLog(writer);
        first = thrownBy(() => writeHugeProperty(writer));
        refusal = thrownBy(() => writePropertyWithLog(writer, 'Written after the error'));
        return 'returned normally';
      }),
    );

    expect(error).toBe(first);
    expect(error).toMatchObject({ detail: { code: 'write-failed', reason: 'storage-full' } });
    expect(refusal).toMatchObject({ code: 'writerFailed' });
    expect(db.$client.inTransaction).toBe(false);
    expect(rowsOnDisk()).toEqual(EMPTY);
  });
});

/** A valid property row at `NOW`. */
function propertyRow() {
  return { id: PROPERTY_ID, name: 'Synthetic house', createdAt: NOW, updatedAt: NOW };
}
