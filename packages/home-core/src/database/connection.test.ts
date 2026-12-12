import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import type { SQLWrapper } from 'drizzle-orm';
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { afterEach, beforeEach, describe, expect, expectTypeOf, it } from 'vitest';
import type { InMemoryDatabase } from '../testing/in-memory-database';
import { isSupportedSqliteVersion, setUpConnection } from './connection';
import { DatabaseError, type ConnectionSetupFailure, type DatabaseErrorDetail } from './errors';

/** A raw Drizzle database over its own better-sqlite3 connection, not set up. */
type RawDatabase = BetterSQLite3Database & { readonly $client: Database.Database };

/** Synthetic bytes that are not an SQLite database, longer than SQLite's 100-byte header. */
const NOT_A_DATABASE = 'Synthetic test bytes, not an SQLite database.\n'.repeat(20);

let directory: string;
let openClients: Database.Database[];

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'home-core-'));
  openClients = [];
});

afterEach(() => {
  for (const client of openClients) client.close();
  rmSync(directory, { recursive: true, force: true });
});

// These tests open raw connections themselves instead of `openInMemoryDatabase()`, because that
// helper already runs the setup under test.
function connect(filename: string): RawDatabase {
  const client = new Database(filename);
  openClients.push(client);
  return drizzle({ client });
}

const openInMemory = (): RawDatabase => connect(':memory:');

/** A database file in the test's temporary folder; a new, empty one unless it already exists. */
const openFile = (name = 'home.db'): RawDatabase => connect(join(directory, name));

/**
 * `db`, except that `all`, which the setup reads with, returns just `row` (no row for undefined)
 * for SQL that matches `pattern`. Fakes what this build's SQLite cannot produce, such as an old
 * version or a build without foreign key support.
 */
function withFakedRow(db: RawDatabase, pattern: RegExp, row: unknown): RawDatabase {
  const fakedAll = (query: SQLWrapper | string): unknown[] => {
    if (typeof query !== 'string' || !pattern.test(query)) return db.all(query);
    return row === undefined ? [] : [row];
  };
  return new Proxy(db, {
    get: (target, property, receiver) =>
      property === 'all' ? fakedAll : Reflect.get(target, property, receiver),
  });
}

/** The `DatabaseError` that the setup throws on `db`; fails the test on anything else. */
function setUpError(db: RawDatabase): DatabaseError {
  try {
    setUpConnection(db);
  } catch (error) {
    if (error instanceof DatabaseError) return error;
    throw error;
  }
  throw new Error('expected setUpConnection to throw a DatabaseError');
}

/** The detail of `connection-setup-failed` with `failure`. */
const setupFailure = (failure: ConnectionSetupFailure): DatabaseErrorDetail => ({
  code: 'connection-setup-failed',
  ...failure,
});

describe('setUpConnection', () => {
  // better-sqlite3 turns foreign keys on by itself (ADR-0011, point 3), so the test turns them
  // off first; otherwise it could not tell the setup from the driver default.
  it('turns foreign keys on when the connection starts with them off', () => {
    const db = openInMemory();
    db.run('PRAGMA foreign_keys = OFF');
    expect(db.get('PRAGMA foreign_keys')).toEqual({ foreign_keys: 0 });

    setUpConnection(db);

    expect(db.get('PRAGMA foreign_keys')).toEqual({ foreign_keys: 1 });
  });

  it('switches a database file to WAL, and the mode persists', () => {
    const db = openFile();
    expect(db.get('PRAGMA journal_mode')).toEqual({ journal_mode: 'delete' });

    setUpConnection(db);

    expect(db.get('PRAGMA journal_mode')).toEqual({ journal_mode: 'wal' });
    expect(openFile().get('PRAGMA journal_mode')).toEqual({ journal_mode: 'wal' });
  });

  it('accepts the memory journal of an in-memory database', () => {
    const db = openInMemory();

    setUpConnection(db);

    expect(db.get('PRAGMA journal_mode')).toEqual({ journal_mode: 'memory' });
  });

  it('sets synchronous to FULL when the connection starts with OFF', () => {
    const db = openFile();
    db.run('PRAGMA synchronous = OFF');
    expect(db.get('PRAGMA synchronous')).toEqual({ synchronous: 0 });

    setUpConnection(db);

    expect(db.get('PRAGMA synchronous')).toEqual({ synchronous: 2 });
  });

  it.each([
    { trustedSchema: 'OFF', cellSizeCheck: 'ON', expected: { trusted: 0, cellSizeCheck: 1 } },
    { trustedSchema: 'ON', cellSizeCheck: 'OFF', expected: { trusted: 1, cellSizeCheck: 0 } },
  ])(
    'keeps trusted_schema $trustedSchema and cell_size_check $cellSizeCheck as the app set them (ADR-0012 amendment 8)',
    ({ trustedSchema, cellSizeCheck, expected }) => {
      const db = openFile();
      db.run(`PRAGMA trusted_schema = ${trustedSchema}`);
      db.run(`PRAGMA cell_size_check = ${cellSizeCheck}`);
      const readBoth = () => [db.get('PRAGMA trusted_schema'), db.get('PRAGMA cell_size_check')];
      const asSet = [
        { trusted_schema: expected.trusted },
        { cell_size_check: expected.cellSizeCheck },
      ];
      expect(readBoth()).toEqual(asSet);

      setUpConnection(db);

      expect(readBoth()).toEqual(asSet);
    },
  );

  it('refuses a connection inside a transaction, where PRAGMA foreign_keys does nothing', () => {
    const db = openInMemory();
    db.run('PRAGMA foreign_keys = OFF');
    db.run('BEGIN');

    const error = setUpError(db);

    expect(error.detail).toEqual(setupFailure({ reason: 'foreign-keys', actual: 0 }));
    // The setup leaves the caller's transaction as it was.
    expect(db.$client.inTransaction).toBe(true);
    db.run('ROLLBACK');
  });

  // With foreign keys already on, the read-back passes; then a later pragma throws. In memory the
  // WAL switch returns `memory`, so `synchronous = FULL` throws ("Safety level may not be changed
  // inside a transaction") through `run`, as a `DrizzleError` with the `SqliteError` as its cause.
  it('refuses a connection inside a transaction also when foreign keys are already on', () => {
    const db = openInMemory();
    expect(db.get('PRAGMA foreign_keys')).toEqual({ foreign_keys: 1 });
    db.run('BEGIN');

    const error = setUpError(db);

    expect(error.detail).toEqual(setupFailure({ reason: 'error' }));
    expect(error.cause).toMatchObject({ cause: { code: 'SQLITE_ERROR' } });
    expect(db.$client.inTransaction).toBe(true);
    db.run('ROLLBACK');
  });

  it('fails when the build has no foreign key support', () => {
    const db = withFakedRow(openInMemory(), /foreign_keys/, undefined);

    expect(setUpError(db).detail).toEqual(setupFailure({ reason: 'foreign-keys', actual: null }));
  });

  it('fails when the journal mode is neither wal nor memory', () => {
    const db = withFakedRow(openInMemory(), /journal_mode/, { journal_mode: 'delete' });

    expect(setUpError(db).detail).toEqual(
      setupFailure({ reason: 'journal-mode', actual: 'delete' }),
    );
  });

  it('fails when synchronous does not read back as FULL', () => {
    const db = withFakedRow(openInMemory(), /synchronous/, { synchronous: 1 });

    expect(setUpError(db).detail).toEqual(setupFailure({ reason: 'synchronous', actual: 1 }));
  });

  it('fails on SQLite older than 3.35.0 before it changes anything', () => {
    const raw = openFile();
    raw.run('PRAGMA foreign_keys = OFF');
    raw.run('PRAGMA synchronous = OFF');
    const db = withFakedRow(raw, /sqlite_version/, { version: '3.34.1' });

    expect(setUpError(db).detail).toEqual(
      setupFailure({ reason: 'sqlite-version', actual: '3.34.1' }),
    );
    expect(raw.get('PRAGMA journal_mode')).toEqual({ journal_mode: 'delete' });
    expect(raw.get('PRAGMA foreign_keys')).toEqual({ foreign_keys: 0 });
    expect(raw.get('PRAGMA synchronous')).toEqual({ synchronous: 0 });
  });

  it('fails closed when sqlite_version() returns no version text', () => {
    const db = withFakedRow(openInMemory(), /sqlite_version/, undefined);

    expect(setUpError(db).detail).toEqual(setupFailure({ reason: 'sqlite-version', actual: null }));
  });

  // Opening the file reads nothing yet; the first statement, `sqlite_version()`, reads the header
  // and throws better-sqlite3's `SqliteError` itself, since it runs through `all`.
  it('reports a driver error as connection-setup-failed and keeps it as the cause', () => {
    const path = join(directory, 'not-a-database.db');
    writeFileSync(path, NOT_A_DATABASE);

    const error = setUpError(connect(path));

    expect(error.detail).toEqual(setupFailure({ reason: 'error' }));
    expect(error.cause).toMatchObject({ code: 'SQLITE_NOTADB' });
  });

  it('can run again on a connection that is already set up', () => {
    const db = openFile();
    setUpConnection(db);

    setUpConnection(db);

    expect(db.get('PRAGMA foreign_keys')).toEqual({ foreign_keys: 1 });
    expect(db.get('PRAGMA journal_mode')).toEqual({ journal_mode: 'wal' });
    expect(db.get('PRAGMA synchronous')).toEqual({ synchronous: 2 });
  });

  // Checked by `pnpm typecheck` (tsconfig.test.json), not at runtime: from #46 on the app builds
  // its database with a schema, and the setup must accept it as well as the test database.
  it("accepts the app's database and the test database", () => {
    const schema = { note: sqliteTable('note', { id: text('id').primaryKey() }) };
    type SetupParameter = Parameters<typeof setUpConnection>[0];

    expectTypeOf<InMemoryDatabase>().toExtend<SetupParameter>();
    expectTypeOf<BetterSQLite3Database<typeof schema>>().toExtend<SetupParameter>();
  });
});

describe('isSupportedSqliteVersion', () => {
  it.each([
    ['3.35.0', true],
    ['3.34.1', false],
    ['3.54.1', true],
    ['3.100.0', true],
    ['4.0.0', true],
    ['3.35', true],
    ['', false],
    ['x.y.z', false],
    ['3', false],
    ['3.35.0.1', false],
    // More than three digits would overflow into the major version: 2.2000.0 is no 4.0.0.
    ['2.2000.0', false],
  ])('%j is %s', (version, expected) => {
    expect(isSupportedSqliteVersion(version)).toBe(expected);
  });
});
