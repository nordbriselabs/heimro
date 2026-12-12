import { DrizzleError, DrizzleQueryError, sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { openInMemoryDatabase } from '../testing/in-memory-database';
import { isStorageFull, sqliteErrorCode, storageFailure } from './driver-error';
import { DatabaseError } from './errors';

/** Synthetic errors in the two shapes Drizzle throws (see driver-error.ts). */
const sqliteError = (code: string) => Object.assign(new Error('synthetic'), { code });
const drizzleError = (code: string) =>
  Object.assign(new Error('synthetic'), { cause: sqliteError(code) });

/**
 * expo-sqlite 58.0.18's message for SQLITE_FULL: as expo-sqlite throws it on iOS and Android, and
 * as expo-modules-core 58.1.0 wraps it for a function call (`FunctionCallException`).
 */
const EXPO_FULL = 'Error code 13: database or disk is full';
const EXPO_FULL_WRAPPED_IOS = `Calling the 'runSync' function has failed\n→ Caused by: ${EXPO_FULL}`;
const EXPO_FULL_WRAPPED_ANDROID = `Call to function 'NativeStatement.runSync' has been rejected.\n→ Caused by: ${EXPO_FULL}`;

/** SQLite's primary error codes 1–26 by number, as `sqlite3.h` lists them. */
const PRIMARY_ERROR_CODES: [number, string][] = [
  'SQLITE_ERROR',
  'SQLITE_INTERNAL',
  'SQLITE_PERM',
  'SQLITE_ABORT',
  'SQLITE_BUSY',
  'SQLITE_LOCKED',
  'SQLITE_NOMEM',
  'SQLITE_READONLY',
  'SQLITE_INTERRUPT',
  'SQLITE_IOERR',
  'SQLITE_CORRUPT',
  'SQLITE_NOTFOUND',
  'SQLITE_FULL',
  'SQLITE_CANTOPEN',
  'SQLITE_PROTOCOL',
  'SQLITE_EMPTY',
  'SQLITE_SCHEMA',
  'SQLITE_TOOBIG',
  'SQLITE_CONSTRAINT',
  'SQLITE_MISMATCH',
  'SQLITE_MISUSE',
  'SQLITE_NOLFS',
  'SQLITE_AUTH',
  'SQLITE_FORMAT',
  'SQLITE_RANGE',
  'SQLITE_NOTADB',
].map((name, index): [number, string] => [index + 1, name]);

/** SQLite's results that are no error: OK, NOTICE, WARNING, ROW and DONE. */
const NON_ERROR_RESULTS = [0, 27, 28, 100, 101];

/** A synthetic error as expo-sqlite throws it: the number only in the message. */
const expoError = (message: string): Error => withExpoCode(new Error(message));

const withExpoCode = <T extends Error>(error: T): T =>
  Object.assign(error, { code: 'ERR_INTERNAL_SQLITE_ERROR' });

/** The `DrizzleError` of `db.run(…)` over `cause`. */
const drizzleRunError = (cause: Error): DrizzleError =>
  new DrizzleError({ message: "Failed to run the query 'INSERT INTO room …'", cause });

/** The `DrizzleQueryError` of an async query over `cause`; its message names the parameters. */
const drizzleQueryError = (cause: Error): DrizzleQueryError =>
  new DrizzleQueryError('INSERT INTO room (name) VALUES (?)', ['synthetic'], cause);

/** home-core's `write-failed` over `cause`, as `writeFailed` builds it. */
const writeFailed = (cause: Error): DatabaseError =>
  new DatabaseError(
    { code: 'write-failed', step: 'statement', reason: 'error', entity: 'room' },
    { cause },
  );

describe('sqliteErrorCode', () => {
  it('reads the code of a SqliteError', () => {
    expect(sqliteErrorCode(sqliteError('SQLITE_FULL'))).toBe('SQLITE_FULL');
  });

  it("reads the code of a DrizzleError's cause", () => {
    expect(sqliteErrorCode(drizzleError('SQLITE_CONSTRAINT_FOREIGNKEY'))).toBe('SQLITE_CONSTRAINT');
  });

  it.each([
    ['no object', 'SQLITE_FULL'],
    ['null', null],
    ['an error without a code', new Error('synthetic')],
    ['a code that is no string', { code: 13 }],
    ['a cause without a code', { cause: new Error('synthetic') }],
  ])('is null for %s', (_label, error) => {
    expect(sqliteErrorCode(error)).toBeNull();
  });
});

describe('sqliteErrorCode, better-sqlite3 shape', () => {
  it.each([
    ['SQLITE_IOERR_SHORT_READ', 'SQLITE_IOERR'],
    ['SQLITE_CORRUPT_INDEX', 'SQLITE_CORRUPT'],
    ['SQLITE_READONLY_DBMOVED', 'SQLITE_READONLY'],
    ['SQLITE_NOTADB', 'SQLITE_NOTADB'],
  ])('reads %s as its primary code %s', (code, primary) => {
    expect(sqliteErrorCode(sqliteError(code))).toBe(primary);
  });

  it.each([
    // expo-sqlite's code for every SQLite error: never a result code itself.
    'ERR_INTERNAL_SQLITE_ERROR',
    // node:sqlite's code, and better-sqlite3's name for a code it does not know.
    'ERR_SQLITE_ERROR',
    'UNKNOWN_SQLITE_ERROR_1234',
    'SQLITE_',
    'sqlite_full',
    'SQLITE_Full',
    // Not one of SQLite's primary error codes.
    'SQLITE_FOO',
    // Results that are no error, extended or not.
    'SQLITE_OK_LOAD_PERMANENTLY',
    'SQLITE_DONE',
  ])('reads the code %s as no code', (code) => {
    expect(sqliteErrorCode(sqliteError(code))).toBeNull();
  });

  it('reads a real SQLITE_FULL from db.run and from db.all', () => {
    const db = openInMemoryDatabase();
    try {
      db.run('CREATE TABLE filler (body BLOB)');
      // SQLite keeps the limit at the current size at least, so the database may not grow: like a
      // full disk (ADR-0013 §4, "When it lands").
      db.all('PRAGMA max_page_count = 1');
      const insert = sql`INSERT INTO filler VALUES (zeroblob(100000))`;

      const fromRun = thrownBy(() => db.run(insert));
      const fromAll = thrownBy(() => db.all(sql`${insert} RETURNING 1`));

      expect(fromRun).toBeInstanceOf(DrizzleError);
      expect(fromRun).toMatchObject({ cause: { code: 'SQLITE_FULL' } });
      expect(fromAll).toMatchObject({ code: 'SQLITE_FULL' });
      expect(sqliteErrorCode(fromRun)).toBe('SQLITE_FULL');
      expect(sqliteErrorCode(fromAll)).toBe('SQLITE_FULL');
    } finally {
      db.$client.close();
    }
  });
});

describe('sqliteErrorCode, expo-sqlite shape', () => {
  it.each([
    ['as thrown on iOS and Android', EXPO_FULL],
    ['after the first separator on iOS', EXPO_FULL_WRAPPED_IOS],
    ['after the first separator on Android', EXPO_FULL_WRAPPED_ANDROID],
  ])('reads SQLITE_FULL %s', (_label, message) => {
    expect(sqliteErrorCode(expoError(message))).toBe('SQLITE_FULL');
  });

  it.each([
    ['DatabaseError → DrizzleError', drizzleRunError],
    ['DatabaseError → DrizzleQueryError', drizzleQueryError],
  ])('reads SQLITE_FULL inside %s', (_label, wrap) => {
    for (const message of [EXPO_FULL, EXPO_FULL_WRAPPED_IOS, EXPO_FULL_WRAPPED_ANDROID]) {
      expect(sqliteErrorCode(writeFailed(wrap(expoError(message))))).toBe('SQLITE_FULL');
    }
  });

  it.each(PRIMARY_ERROR_CODES)('reads the number %i as %s', (number, name) => {
    expect(sqliteErrorCode(expoError(`Error code ${number}: synthetic`))).toBe(name);
  });

  it.each(NON_ERROR_RESULTS)('reads the result %i, which is no error, as no code', (number) => {
    expect(sqliteErrorCode(expoError(`Error code ${number}: synthetic`))).toBeNull();
  });

  it.each([
    // SQLITE_CONSTRAINT_FOREIGNKEY, SQLITE_IOERR_CORRUPTFS, SQLITE_READONLY_DBMOVED.
    [787, 'SQLITE_CONSTRAINT'],
    [8458, 'SQLITE_IOERR'],
    [1032, 'SQLITE_READONLY'],
  ])('reads the extended code %i as its primary code %s', (number, primary) => {
    expect(sqliteErrorCode(expoError(`Error code ${number}: synthetic`))).toBe(primary);
  });

  it.each([
    ['contains the prefix only later', 'UNIQUE constraint failed: Error code 13: synthetic'],
    ['has the prefix after a space', ` ${EXPO_FULL}`],
    [
      'has the prefix only after the second separator',
      `synthetic outer\n→ Caused by: synthetic inner\n→ Caused by: ${EXPO_FULL}`,
    ],
    ['has no prefix, as from exec', 'database or disk is full'],
    ['has the number without the colon', 'Error code 13'],
    ['has a number of six digits', 'Error code 100013: synthetic'],
    ['has an unknown primary number', 'Error code 29: synthetic'],
  ])('reads a message that %s as no code', (_label, message) => {
    expect(sqliteErrorCode(expoError(message))).toBeNull();
  });

  it('reads an expo error whose message is no string as no code', () => {
    expect(sqliteErrorCode({ code: 'ERR_INTERNAL_SQLITE_ERROR', message: 13 })).toBeNull();
  });

  it('never reads the prefix from an error with another code', () => {
    const error = Object.assign(new Error(EXPO_FULL), { code: 'ERR_ACCESS_CLOSED_RESOURCE' });

    expect(sqliteErrorCode(error)).toBeNull();
  });

  it('never reads the prefix from an error without a code, over an error without one', () => {
    const error = new Error(EXPO_FULL_WRAPPED_ANDROID, { cause: new Error(EXPO_FULL) });

    expect(sqliteErrorCode(error)).toBeNull();
  });
});

describe('sqliteErrorCode, Drizzle wrappers', () => {
  // A query text and a parameter that would read as SQLITE_FULL if their messages were read.
  const PREFIX_AFTER_SEPARATOR = '\n→ Caused by: Error code 13: synthetic';
  const SQL_WITH_PREFIX = `SELECT '${PREFIX_AFTER_SEPARATOR}'`;

  it('reads a DrizzleError whose SQL contains the prefix, over an error without a code, as no code', () => {
    const error = new DrizzleError({
      message: `Failed to run the query '${SQL_WITH_PREFIX}'`,
      cause: new Error('synthetic'),
    });

    expect(sqliteErrorCode(error)).toBeNull();
    expect(sqliteErrorCode(withExpoCode(error))).toBeNull();
  });

  it('reads a DrizzleQueryError whose parameters contain the prefix as no code', () => {
    const error = new DrizzleQueryError(
      'INSERT INTO room (name) VALUES (?)',
      [PREFIX_AFTER_SEPARATOR],
      new Error('synthetic'),
    );

    expect(error.message).toContain(PREFIX_AFTER_SEPARATOR);
    expect(sqliteErrorCode(error)).toBeNull();
    expect(sqliteErrorCode(withExpoCode(error))).toBeNull();
  });

  it('reads only the error under a wrapper', () => {
    const error = withExpoCode(
      new DrizzleError({ message: SQL_WITH_PREFIX, cause: expoError('Error code 19: synthetic') }),
    );

    expect(sqliteErrorCode(error)).toBe('SQLITE_CONSTRAINT');
  });

  // The fallback if a second copy of drizzle-orm made `instanceof` miss them: without a `code`,
  // their messages are never read.
  it('finds no code on either wrapper, own or inherited', () => {
    const cause = expoError(EXPO_FULL);

    expect('code' in drizzleRunError(cause)).toBe(false);
    expect('code' in drizzleQueryError(cause)).toBe(false);
  });
});

describe('sqliteErrorCode, cause chain', () => {
  it('ends on a cycle', () => {
    const first: { cause?: unknown } = {};
    first.cause = { cause: first };
    const self: { cause?: unknown } = {};
    self.cause = self;

    expect(sqliteErrorCode(first)).toBeNull();
    expect(sqliteErrorCode(self)).toBeNull();
  });

  it('reads eight errors of a chain, the first one included', () => {
    expect(sqliteErrorCode(wrapped(sqliteError('SQLITE_FULL'), 7))).toBe('SQLITE_FULL');
    expect(sqliteErrorCode(wrapped(sqliteError('SQLITE_FULL'), 8))).toBeNull();
  });

  it('takes the first code on the chain', () => {
    const error = Object.assign(sqliteError('SQLITE_IOERR_WRITE'), {
      cause: sqliteError('SQLITE_FULL'),
    });

    expect(sqliteErrorCode(error)).toBe('SQLITE_IOERR');
  });
});

describe('storageFailure', () => {
  it('reports storage-full with the bytes needed for SQLITE_FULL in either shape', () => {
    for (const error of [sqliteError('SQLITE_FULL'), drizzleError('SQLITE_FULL')]) {
      expect(isStorageFull(error)).toBe(true);
      expect(storageFailure(error, 4096)).toEqual({ reason: 'storage-full', bytesNeeded: 4096 });
    }
  });

  it('reports a generic error for any other code', () => {
    expect(storageFailure(sqliteError('SQLITE_IOERR'), 4096)).toEqual({ reason: 'error' });
  });

  it("reports storage-full for expo-sqlite's SQLITE_FULL behind DatabaseError → DrizzleError", () => {
    const error = writeFailed(drizzleRunError(expoError(EXPO_FULL_WRAPPED_ANDROID)));

    expect(isStorageFull(error)).toBe(true);
    expect(storageFailure(error, 4096)).toEqual({ reason: 'storage-full', bytesNeeded: 4096 });
  });

  it('reports a generic error for an expo-sqlite error without the prefix', () => {
    expect(storageFailure(expoError('database or disk is full'), 4096)).toEqual({
      reason: 'error',
    });
  });
});

/** `error` under `count` plain errors without a code. */
function wrapped(error: Error, count: number): Error {
  let chain = error;
  for (let added = 0; added < count; added += 1) {
    chain = new Error('synthetic wrapper', { cause: chain });
  }
  return chain;
}

function thrownBy(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error('expected a throw');
}
