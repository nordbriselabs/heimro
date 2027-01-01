/**
 * The number of a passed restore (ADR-0055 §1, §2) on real SQLite files, through better-sqlite3 and
 * the stand-in for expo-sqlite. That no backup carries it is tested in `round-trip.test.ts` and
 * `snapshot.test.ts`. Synthetic data only.
 */
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import type { SQLWrapper } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  PragmaNotSetError,
  setUpConnection,
  writeHeaderFields,
  type ReadBackPragma,
} from '../database/connection';
import { DatabaseError, type RestoreNumberStep } from '../database/errors';
import type { SyncDatabase } from '../database/types';
import { openExpoLikeDatabase } from '../testing/expo-like-database';
import { failingWhen, sqliteDriverError, sqlTextOf } from '../testing/failing-database';
import { openFileDatabase } from '../testing/file-database';
import { openInMemoryDatabase } from '../testing/in-memory-database';
import {
  APPLICATION_ID_OFFSET,
  isSqliteHeader,
  SQLITE_HEADER_BYTES,
  USER_VERSION_OFFSET,
} from './checks/header';
import {
  readStoredRestoreNumber,
  restoreNumberOf,
  storedRestoreNumberOf,
  writeRestoreNumber,
} from './restore-number';

const NUMBER = Date.parse('2026-12-23T21:00:00.000Z');
const LIMIT = 8.64e15;

let directory: string;
let path: string;
const open: { close(): void }[] = [];

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'home-core-restore-number-'));
  path = join(directory, 'home.db');
});

afterEach(() => {
  for (const handle of open.splice(0)) handle.close();
  rmSync(directory, { recursive: true, force: true });
});

interface OpenedDatabase {
  readonly db: SyncDatabase;
  activeStatements(): number;
}

/** `path` through better-sqlite3, set up like the app's connection. */
function openBetterSqlite(): OpenedDatabase {
  const db = openFileDatabase(path, (client) => client.pragma('busy_timeout = 0'));
  open.push(db.$client);
  return { db, activeStatements: () => 0 };
}

/** `path` through the stand-in for expo-sqlite. */
function openExpoLike(): OpenedDatabase {
  const expo = openExpoLikeDatabase(path);
  open.push(expo);
  setUpConnection(expo.db);
  return expo;
}

const DRIVERS = [
  ['better-sqlite3', openBetterSqlite],
  ['expo-like', openExpoLike],
] as const;

const closeAll = (): void => {
  for (const handle of open.splice(0)) handle.close();
};

/** The first 100 bytes of the file, read without SQLite. */
const headerOfFile = (): Uint8Array =>
  Uint8Array.from(readFileSync(path).subarray(0, SQLITE_HEADER_BYTES));

const walBytes = (): number => statSync(`${path}-wal`).size;

const pragma = (db: SyncDatabase, name: ReadBackPragma): unknown =>
  db.all<Record<string, unknown>>(`PRAGMA ${name}`)[0]?.[name];

/** `db`, recording the SQL text of every `run` and `all` in `statements`. */
function recording(db: SyncDatabase, statements: string[]): SyncDatabase {
  return failingWhen(db, {
    matches: (text) => {
      statements.push(text);
      return false;
    },
    error: null,
  });
}

/** `db`, except that `all` with exactly `sqlText` returns `rows`. */
function answering(db: SyncDatabase, sqlText: string, rows: readonly unknown[]): SyncDatabase {
  return new Proxy(db, {
    get: (target, property, receiver) =>
      property === 'all'
        ? (query: SQLWrapper | string): unknown =>
            sqlTextOf(query) === sqlText ? rows : target.all(query)
        : Reflect.get(target, property, receiver),
  });
}

/** The error `writeRestoreNumber` throws; checks its code and `step`. */
function failureOf(db: SyncDatabase, step: RestoreNumberStep, number = NUMBER): DatabaseError {
  let thrown: unknown;
  try {
    writeRestoreNumber(db, number);
  } catch (error) {
    thrown = error;
  }
  expect(thrown).toBeInstanceOf(DatabaseError);
  expect((thrown as DatabaseError).detail).toEqual({ code: 'restore-number-failed', step });
  return thrown as DatabaseError;
}

/** A SQLite header with the two fields set as unsigned 32-bit values. */
function headerWith(applicationId: number, userVersion: number): Uint8Array {
  openBetterSqlite();
  closeAll();
  const header = headerOfFile();
  const fields = new DataView(header.buffer);
  fields.setUint32(APPLICATION_ID_OFFSET, applicationId);
  fields.setUint32(USER_VERSION_OFFSET, userVersion);
  return header;
}

describe.each(DRIVERS)('writeRestoreNumber (%s)', (_driver, openDatabase) => {
  it.each([1, 2 ** 31 - 1, 2 ** 31, 2 ** 32 - 1, 2 ** 32, 2 ** 32 + 2 ** 31, NUMBER, LIMIT])(
    'brings %d into the file, which a start reads without SQLite',
    (number) => {
      const { db, activeStatements } = openDatabase();
      expect(restoreNumberOf(headerOfFile())).toBeNull();

      writeRestoreNumber(db, number);

      // Read while the connection is open, so the close did not bring it there.
      expect(restoreNumberOf(headerOfFile())).toBe(number);
      expect(walBytes()).toBe(0);
      // Stays on for the later checkpoints of this connection, which the app goes on with (#438).
      expect(pragma(db, 'checkpoint_fullfsync')).toBe(1);
      expect(activeStatements()).toBe(0);
    },
  );

  it('stores the high part in application_id and the low 32 bits signed in user_version', () => {
    const { db } = openDatabase();

    writeRestoreNumber(db, 407 * 2 ** 32 + 2 ** 32 - 5);

    expect(pragma(db, 'application_id')).toBe(407);
    expect(pragma(db, 'user_version')).toBe(-5);
  });

  it('keeps the number through later commits, a checkpoint and the close', () => {
    const { db } = openDatabase();
    writeRestoreNumber(db, NUMBER);

    db.run('CREATE TABLE note (id INTEGER PRIMARY KEY, body TEXT)');
    db.run("INSERT INTO note (body) VALUES ('synthetic')");
    closeAll();

    expect(restoreNumberOf(headerOfFile())).toBe(NUMBER);
  });

  it('turns the pragma on before the transaction and checkpoints after the commit', () => {
    const statements: string[] = [];

    writeRestoreNumber(recording(openDatabase().db, statements), 2 ** 32 + 7);

    expect(statements).toEqual([
      'PRAGMA checkpoint_fullfsync = ON',
      'PRAGMA checkpoint_fullfsync',
      'BEGIN IMMEDIATE',
      'PRAGMA application_id = 1',
      'PRAGMA user_version = 7',
      'PRAGMA application_id',
      'PRAGMA user_version',
      'COMMIT',
      'PRAGMA wal_checkpoint(TRUNCATE)',
    ]);
  });
});

describe('a failure of writeRestoreNumber', () => {
  it.each([0, -1, 1.5, LIMIT + 1, 2 ** 53, Number.NaN, Number.POSITIVE_INFINITY])(
    'refuses the number %d before any SQL',
    (number) => {
      const statements: string[] = [];
      const error = failureOf(recording(openBetterSqlite().db, statements), 'number', number);

      expect(statements).toEqual([]);
      expect('cause' in error).toBe(false);
    },
  );

  it.each<[string, RestoreNumberStep]>([
    ['PRAGMA checkpoint_fullfsync = ON', 'full-sync-on'],
    ['BEGIN IMMEDIATE', 'write'],
    ['PRAGMA application_id = ', 'write'],
    ['PRAGMA user_version = ', 'write'],
  ])('at "%s" is typed and leaves no number, also after the close', (sqlText, step) => {
    const { db } = openBetterSqlite();
    const ioError = sqliteDriverError('SQLITE_IOERR_WRITE');
    const matches = (text: string): boolean => text.startsWith(sqlText);

    const error = failureOf(failingWhen(db, { matches, error: ioError }), step);

    expect(error.cause).toBeDefined();
    expect(JSON.stringify(error)).not.toContain('synthetic');
    // The transaction is closed: a new one can begin.
    db.run('BEGIN');
    db.run('ROLLBACK');
    closeAll();
    expect(isSqliteHeader(headerOfFile())).toBe(true);
    expect(restoreNumberOf(headerOfFile())).toBeNull();
  });

  it.each<ReadBackPragma>(['application_id', 'user_version'])(
    'when %s reads back another value rolls both fields back',
    (name) => {
      const { db } = openBetterSqlite();

      const error = failureOf(answering(db, `PRAGMA ${name}`, [{ [name]: 42 }]), 'write');

      expect(error.cause).toBeInstanceOf(PragmaNotSetError);
      expect(error.cause).toMatchObject({ code: 'pragmaNotSet', pragma: name });
      expect(pragma(db, 'application_id')).toBe(0);
      expect(pragma(db, 'user_version')).toBe(0);
    },
  );

  it('when checkpoint_fullfsync does not read back as on writes nothing', () => {
    const { db } = openBetterSqlite();

    const error = failureOf(answering(db, 'PRAGMA checkpoint_fullfsync', []), 'full-sync-on');

    expect(error.cause).toMatchObject({ pragma: 'checkpoint_fullfsync' });
    expect(pragma(db, 'application_id')).toBe(0);
  });

  it('in a COMMIT that landed all the same leaves the number for the close to bring in', () => {
    const { db } = openBetterSqlite();

    const error = failureOf(
      failingWhen(db, {
        matches: (text) => text === 'COMMIT',
        error: sqliteDriverError('SQLITE_IOERR_FSYNC'),
        afterRunning: true,
      }),
      'write',
    );

    expect(error.cause).toMatchObject({ detail: { code: 'write-failed', step: 'commit' } });
    expect(restoreNumberOf(headerOfFile())).toBeNull();
    // Stays on, so the checkpoint of the close syncs fully too.
    expect(pragma(db, 'checkpoint_fullfsync')).toBe(1);
    closeAll();
    expect(restoreNumberOf(headerOfFile())).toBe(NUMBER);
  });

  it('while another connection reads is a checkpoint that did not truncate', () => {
    const { db } = openBetterSqlite();
    db.run('CREATE TABLE note (id INTEGER PRIMARY KEY)');
    const reader = new Database(path);
    open.unshift(reader);
    reader.exec('BEGIN');
    reader.prepare('SELECT count(*) FROM note').get();

    const error = failureOf(db, 'checkpoint');

    expect('cause' in error).toBe(false);
    expect(restoreNumberOf(headerOfFile())).toBeNull();
    expect(walBytes()).toBeGreaterThan(0);
  });

  it('of a checkpoint that throws keeps its error', () => {
    const error = failureOf(
      failingWhen(openBetterSqlite().db, {
        matches: (text) => text.includes('wal_checkpoint'),
        error: sqliteDriverError('SQLITE_IOERR_FSYNC'),
      }),
      'checkpoint',
    );

    expect(error.cause).toMatchObject({ detail: { code: 'checkpoint-failed' } });
  });

  it('refuses a database without a write-ahead log', () => {
    const db = openInMemoryDatabase();
    open.push(db.$client);

    failureOf(db, 'checkpoint');
  });
});

describe('restoreNumberOf', () => {
  it('reads the header where it lies in a larger buffer', () => {
    const buffer = new Uint8Array(3 * SQLITE_HEADER_BYTES);
    buffer.set(headerWith(407, 9), SQLITE_HEADER_BYTES);

    expect(restoreNumberOf(buffer.subarray(SQLITE_HEADER_BYTES, 2 * SQLITE_HEADER_BYTES))).toBe(
      407 * 2 ** 32 + 9,
    );
  });

  it('accepts 8.64e15 and nothing above it', () => {
    const high = Math.floor(LIMIT / 2 ** 32);
    const low = LIMIT % 2 ** 32;

    expect(restoreNumberOf(headerWith(high, low))).toBe(LIMIT);
    expect(restoreNumberOf(headerWith(high, low + 1))).toBeNull();
    expect(restoreNumberOf(headerWith(high + 1, 0))).toBeNull();
    // A negative application_id.
    expect(restoreNumberOf(headerWith(0xffff_ffff, 0xffff_ffff))).toBeNull();
  });

  it('counts both fields 0, a short header and foreign bytes as no number', () => {
    const header = headerWith(407, 9);

    expect(restoreNumberOf(headerWith(0, 0))).toBeNull();
    expect(restoreNumberOf(new Uint8Array(0))).toBeNull();
    expect(restoreNumberOf(header.subarray(0, SQLITE_HEADER_BYTES - 1))).toBeNull();
    expect(restoreNumberOf(header.fill(0, 0, 1))).toBeNull();
  });
});

describe('storedRestoreNumberOf', () => {
  it('reads the header where it lies in a larger buffer', () => {
    const buffer = new Uint8Array(3 * SQLITE_HEADER_BYTES);
    buffer.set(headerWith(407, 9), SQLITE_HEADER_BYTES);
    const header = buffer.subarray(SQLITE_HEADER_BYTES, 2 * SQLITE_HEADER_BYTES);

    expect(storedRestoreNumberOf(header)).toEqual({ status: 'number', number: 407 * 2 ** 32 + 9 });
  });

  it.each([1, 2 ** 31, 2 ** 32 - 1, 2 ** 32, 2 ** 32 + 2 ** 31, NUMBER, LIMIT])(
    'finds %d, which a restore wrote, like the open connection does',
    (number) => {
      const { db } = openBetterSqlite();
      writeRestoreNumber(db, number);

      const found = storedRestoreNumberOf(headerOfFile());

      expect(found).toEqual({ status: 'number', number });
      expect(found).toEqual(readStoredRestoreNumber(db));
    },
  );

  it('says "no number" for both fields 0', () => {
    expect(storedRestoreNumberOf(headerWith(0, 0))).toEqual({ status: 'none' });
  });

  it.each([
    ['one above the limit', Math.floor(LIMIT / 2 ** 32), (LIMIT % 2 ** 32) + 1],
    ['a negative high part', 0xffff_ffff, 0xffff_ffff],
    ['a negative high part alone', 2 ** 31, 0],
    ['the highest values', 2 ** 31 - 1, 0xffff_ffff],
  ])('says "invalid" for values no restore writes: %s', (_case, applicationId, userVersion) => {
    const header = headerWith(applicationId, userVersion);

    expect(storedRestoreNumberOf(header)).toEqual({ status: 'invalid' });
    expect(restoreNumberOf(header)).toBeNull();
  });

  it('is null for bytes that are no SQLite header', () => {
    const header = headerWith(0, 0);

    expect(storedRestoreNumberOf(new Uint8Array(0))).toBeNull();
    expect(storedRestoreNumberOf(new Uint8Array(SQLITE_HEADER_BYTES))).toBeNull();
    expect(storedRestoreNumberOf(header.subarray(0, SQLITE_HEADER_BYTES - 1))).toBeNull();
    expect(storedRestoreNumberOf(header.fill(0, 0, 1))).toBeNull();
  });
});

describe.each(DRIVERS)('readStoredRestoreNumber (%s)', (_driver, openDatabase) => {
  it('finds no number in a database that was never restored', () => {
    const { db, activeStatements } = openDatabase();

    expect(readStoredRestoreNumber(db)).toEqual({ status: 'none' });
    expect(activeStatements()).toBe(0);
  });

  it.each([1, 2 ** 31 - 1, 2 ** 31, 2 ** 32 - 1, 2 ** 32, 2 ** 32 + 2 ** 31, NUMBER, LIMIT])(
    'returns %d as it was written, also after a reopen',
    (number) => {
      writeRestoreNumber(openDatabase().db, number);
      closeAll();
      const { db, activeStatements } = openDatabase();

      expect(readStoredRestoreNumber(db)).toEqual({ status: 'number', number });
      expect(activeStatements()).toBe(0);
    },
  );

  it('sees a number that only the log holds, unlike the bytes of the file', () => {
    const { db } = openDatabase();

    writeHeaderFields(db, { applicationId: 407, userVersion: -5 });

    expect(restoreNumberOf(headerOfFile())).toBeNull();
    expect(readStoredRestoreNumber(db)).toEqual({
      status: 'number',
      number: 407 * 2 ** 32 + 2 ** 32 - 5,
    });
  });

  it.each([
    ['a negative high part', { applicationId: -1, userVersion: -1 }],
    ['a negative high part alone', { applicationId: -(2 ** 31), userVersion: 0 }],
    [
      'one above the limit',
      { applicationId: Math.floor(LIMIT / 2 ** 32), userVersion: ((LIMIT % 2 ** 32) + 1) | 0 },
    ],
    ['the highest values', { applicationId: 2 ** 31 - 1, userVersion: -1 }],
  ])('tells values no restore writes from "no number": %s', (_case, fields) => {
    const { db } = openDatabase();
    writeHeaderFields(db, fields);

    expect(readStoredRestoreNumber(db)).toEqual({ status: 'invalid' });
  });
});

describe('readStoredRestoreNumber', () => {
  it.each<[ReadBackPragma, readonly unknown[]]>([
    ['application_id', []],
    ['application_id', [{ application_id: null }]],
    ['user_version', [{ user_version: '0' }]],
    ['user_version', [{ user_version: 0.5 }]],
  ])('never takes an answer of %s that is no 32-bit integer for "no number"', (name, rows) => {
    const { db } = openBetterSqlite();

    expect(readStoredRestoreNumber(answering(db, `PRAGMA ${name}`, rows))).toEqual({
      status: 'invalid',
    });
  });

  it.each<ReadBackPragma>(['application_id', 'user_version'])(
    'wraps a driver error of %s in read-failed',
    (name) => {
      const ioError = sqliteDriverError('SQLITE_IOERR_READ');
      const matches = (text: string): boolean => text === `PRAGMA ${name}`;
      const db = failingWhen(openBetterSqlite().db, { matches, error: ioError });

      let thrown: unknown;
      try {
        readStoredRestoreNumber(db);
      } catch (error) {
        thrown = error;
      }

      expect(thrown).toBeInstanceOf(DatabaseError);
      expect(thrown).toMatchObject({
        detail: { code: 'read-failed', entity: null },
        cause: ioError,
      });
    },
  );
});

describe('writeHeaderFields', () => {
  it.each([
    { applicationId: 2 ** 31, userVersion: 0 },
    { applicationId: 0, userVersion: 0.5 },
    { applicationId: Number.NaN, userVersion: 0 },
  ])('refuses %o before any SQL', (fields) => {
    const statements: string[] = [];
    const db = recording(openBetterSqlite().db, statements);

    expect(() => writeHeaderFields(db, fields)).toThrow(RangeError);
    expect(statements).toEqual([]);
  });
});
