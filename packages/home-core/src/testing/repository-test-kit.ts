/**
 * Test-only: small helpers the repository tests share. Import them from `*.test.ts` only, never
 * from source or `src/index.ts`.
 */
import type Database from 'better-sqlite3';
import { sql } from 'drizzle-orm';
import { expect } from 'vitest';
import { DatabaseError } from '../database/errors';
import type { Result } from '../entities/validation';
import { property } from '../schema/tables';
import {
  EntityWriteRejectedError,
  insertEntity,
  softDeleteEntity,
  type EntityPatch,
  type NewRow,
} from '../store/entity-writes';
import { writeTransaction, type WriteContext, type Writer } from '../store/transaction';
import type { Clock, EntityId, SyncedEntity } from '../sync';

/** A synthetic start time: 2026-11-19T17:00:00.000Z. */
export const TEST_START = 1_795_107_600_000;

/** How far `steppingClock` moves per call: every transaction gets a time of its own. */
export const CLOCK_STEP_MS = 1_000;

/** A clock that remembers every time it returned, in order. */
export interface SteppingClock extends Clock {
  /** The last one is the time of the latest write transaction. */
  readonly readings: readonly number[];
}

/**
 * A clock that returns a later time on every call, so equal timestamps in a test cannot be a
 * coincidence: `TEST_START + CLOCK_STEP_MS`, then one step more per call.
 */
export function steppingClock(): SteppingClock {
  const readings: number[] = [];
  return {
    readings,
    now: () => {
      const time = TEST_START + CLOCK_STEP_MS * (readings.length + 1);
      readings.push(time);
      return new Date(time);
    },
  };
}

/** The value of a successful result; fails the test with the error otherwise. */
export function valueOf<T, E>(result: Result<T, E>): T {
  if (!result.ok) throw new Error(`expected success, got ${JSON.stringify(result.error)}`);
  return result.value;
}

/** The error of class `type` that `run` throws; fails the test if it returns or throws another. */
export function errorOf<E extends Error>(
  run: () => unknown,
  type: abstract new (...args: never[]) => E,
): E {
  try {
    run();
  } catch (error) {
    if (error instanceof type) return error;
    throw new Error(`expected a thrown ${type.name}, got ${String(error)}`);
  }
  throw new Error('expected a throw');
}

/** The `DatabaseError` `run` throws: a typed error the app maps. */
export const databaseErrorOf = (run: () => unknown): DatabaseError => errorOf(run, DatabaseError);

/** The `EntityWriteRejectedError` `run` throws: a programmer error of the write helpers. */
export const rejectionOf = (run: () => unknown): EntityWriteRejectedError =>
  errorOf(run, EntityWriteRejectedError);

/**
 * IDs an untyped caller could pass that Drizzle's `eq` would put into a statement as they are
 * (`bindIfParam`): every read and write refuses them as `invalidId` before any SQL.
 */
export const NON_STRING_IDS: readonly (readonly [string, unknown])[] = [
  ['a SQL object', sql`1`],
  ['a Drizzle column', property.id],
  ['an object with getSQL()', { getSQL: () => sql`1` }],
];

/** The ID of `WITNESS_CONTACT`. */
export const WITNESS_CONTACT_ID = '019a8f3c-5e2b-7d41-9c3a-0000000000c1';

/** Inserted after the refused writes, in the same transaction: the Writer is still usable. */
export const WITNESS_CONTACT: NewRow<'contact'> = {
  id: WITNESS_CONTACT_ID,
  propertyId: null,
  name: 'Synthetic contact',
  company: null,
  trade: 'electrical',
  phone: null,
  email: null,
  website: null,
  note: null,
};

/** `row` with `value` for `key`, whatever its type: the helpers refuse what the types would. */
export const withValue = <T extends object>(row: T, key: keyof T & string, value: unknown): T =>
  ({ ...row, [key]: value }) as T;

/**
 * `entity` as its row is stored: what a repository returns, plus the trash group marker, which
 * every repository write leaves NULL on an active row (ADR-0026, point 1). Tests compare it with
 * whole stored rows, so a write that touched the marker would be noticed.
 */
export const asStoredRow = <T extends object>(entity: T): T & { readonly trashGroupId: null } => ({
  ...entity,
  trashGroupId: null,
});

/** A patch that sets only `key`, to `value` whatever its type. */
export const patchOf = <E extends SyncedEntity>(key: string, value: unknown): EntityPatch<E> =>
  Object.fromEntries([[key, value]]) as EntityPatch<E>;

/**
 * The rejection `change` throws, after checking it asked the Writer for no statement at all.
 * `change` gets a Writer that counts its statements and passes each on to `writer`, which is
 * frozen and so cannot be spied on.
 */
export function refusedBeforeSql(
  writer: Writer,
  change: (counted: Writer) => void,
): EntityWriteRejectedError {
  let statements = 0;
  const counted: Writer = {
    now: writer.now,
    deviceId: writer.deviceId,
    run(entity, statement) {
      statements += 1;
      return writer.run(entity, statement);
    },
  };
  const rejection = rejectionOf(() => change(counted));
  expect(statements).toBe(0);
  return rejection;
}

/** A column a test writes: by inserting a new row and by updating a seeded one. */
export interface InsertAndUpdate {
  readonly insert: (writer: Writer, value: unknown) => void;
  readonly update: (writer: Writer, value: unknown) => void;
}

/**
 * Writes `value` to `target` by insert and by update in one transaction, each refused before
 * any statement, then inserts the witness contact in that transaction; returns both rejections.
 */
export function refuseOnInsertAndUpdate(
  context: WriteContext,
  target: InsertAndUpdate,
  value: unknown,
): EntityWriteRejectedError[] {
  return writeTransaction(context, (writer) => {
    const rejections = [
      refusedBeforeSql(writer, (counted) => target.insert(counted, value)),
      refusedBeforeSql(writer, (counted) => target.update(counted, value)),
    ];
    insertEntity(writer, 'contact', WITNESS_CONTACT);
    return rejections;
  });
}

/**
 * Moves the one row `id` of `entity` to the trash through the write path, without a cascade:
 * the repositories' own delete comes with #55. A row left active below it shows what the chain
 * checks do with inconsistent data.
 */
export function trashRow(context: WriteContext, entity: SyncedEntity, id: EntityId): void {
  writeTransaction(context, (writer) => softDeleteEntity(writer, entity, id));
}

/** What a statement of `failChangeLogInserts`' trigger fails with. */
export const CHANGE_LOG_FAILURE_MESSAGE = 'synthetic change_log failure';

/**
 * Makes every later insert into `change_log` on `client` fail, after the row's own statement ran:
 * a temporary trigger, gone when the connection closes. Tests use it to show that a row never
 * stays without its entry.
 */
export function failChangeLogInserts(client: Database.Database): void {
  client.exec(
    `CREATE TEMP TRIGGER fail_change_log BEFORE INSERT ON change_log
     BEGIN SELECT RAISE(ABORT, '${CHANGE_LOG_FAILURE_MESSAGE}'); END`,
  );
}
