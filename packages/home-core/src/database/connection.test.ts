import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import type { SQLWrapper } from 'drizzle-orm';
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { afterEach, beforeEach, describe, expect, expectTypeOf, it } from 'vitest';
import { openExpoLikeDatabase, type ExpoLikeDatabase } from '../testing/expo-like-database';
import { expoSqliteDriverError, failingWhen, sqliteDriverError } from '../testing/failing-database';
import type { InMemoryDatabase } from '../testing/in-memory-database';
import {
  hasCheckpointFullFsync,
  isSupportedSqliteVersion,
  setUpConnection,
  switchToMemoryJournal,
  switchToWriteAheadLog,
} from './connection';
import { DatabaseError, type ConnectionSetupFailure, type DatabaseErrorDetail } from './errors';
import type { SyncDatabase } from './types';

/** A raw Drizzle database over its own better-sqlite3 connection, not set up. */
type RawDatabase = BetterSQLite3Database & { readonly $client: Database.Database };

/** Synthetic bytes that are not an SQLite database, longer than SQLite's 100-byte header. */
const NOT_A_DATABASE = 'Synthetic test bytes, not an SQLite database.\n'.repeat(20);

let directory: string;
let openClients: Database.Database[];
let openExpoLike: ExpoLikeDatabase[];

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'home-core-'));
  openClients = [];
  openExpoLike = [];
});

afterEach(() => {
  for (const client of openClients) client.close();
  for (const database of openExpoLike) database.close();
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

/** A database file through the expo-sqlite stand-in (#127), not set up. */
function openExpoLikeFile(name = 'home.db'): ExpoLikeDatabase {
  const database = openExpoLikeDatabase(join(directory, name));
  openExpoLike.push(database);
  return database;
}

/** `secure_delete` as `db` reads it now; SQL as a string, as tests may. */
function secureDeleteOf(db: SyncDatabase): unknown {
  const [row] = db.all<Readonly<Record<string, unknown>>>('PRAGMA secure_delete');
  return row?.['secure_delete'];
}

/**
 * `db`, except that `all`, which the setup reads with, returns just `row` (no row for undefined)
 * for SQL that matches `pattern`. Fakes what this build's SQLite cannot produce, such as an old
 * version or a build without foreign key support.
 */
function withFakedRow<Db extends SyncDatabase>(db: Db, pattern: RegExp, row: unknown): Db {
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
function setUpError(db: SyncDatabase): DatabaseError {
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

  // ADR-0028 §1: the fifth step. The test turns it off first, so it does not depend on the
  // driver's compile-time default.
  it('turns secure_delete on when the connection starts with it off', () => {
    const db = openFile();
    db.run('PRAGMA secure_delete = OFF');
    expect(secureDeleteOf(db)).toBe(0);

    setUpConnection(db);

    expect(secureDeleteOf(db)).toBe(1);
  });

  // The setting lives on the connection, not in the file (ADR-0028 "Context").
  it('turns secure_delete on for every new connection to the same file', () => {
    setUpConnection(openFile());
    const second = openFile();
    second.run('PRAGMA secure_delete = OFF');

    setUpConnection(second);

    expect(secureDeleteOf(second)).toBe(1);
  });

  it('turns secure_delete on in an in-memory database', () => {
    const db = openInMemory();
    db.run('PRAGMA secure_delete = OFF');

    setUpConnection(db);

    expect(secureDeleteOf(db)).toBe(1);
  });

  // ADR-0054, addendum of #438. The setting lives on the connection, not in the file.
  it.each<[string, () => SyncDatabase]>([
    ['better-sqlite3', () => openFile()],
    ['the expo-sqlite stand-in', () => openExpoLikeFile().db],
  ])('turns checkpoint_fullfsync on for every new connection to a file: %s', (_driver, open) => {
    for (const db of [open(), open()]) {
      expect(hasCheckpointFullFsync(db)).toBe(false);

      setUpConnection(db);

      expect(db.all('PRAGMA checkpoint_fullfsync')).toEqual([{ checkpoint_fullfsync: 1 }]);
      expect(hasCheckpointFullFsync(db)).toBe(true);
    }
  });

  it('has checkpoint_fullfsync on for the checkpoint of the close after a later step failed', () => {
    const db = openFile();
    const error = sqliteDriverError('SQLITE_FULL');

    setUpError(failingWhen(db, { matches: (text) => text.includes('journal_mode'), error }));

    expect(hasCheckpointFullFsync(db)).toBe(true);
  });

  it.each<[string, (db: SyncDatabase) => SyncDatabase]>([
    [
      'reads back as off',
      (db) => withFakedRow(db, /checkpoint_fullfsync/, { checkpoint_fullfsync: 0 }),
    ],
    ['answers with no row', (db) => withFakedRow(db, /checkpoint_fullfsync/, undefined)],
    [
      'throws',
      (db) =>
        failingWhen(db, {
          matches: (text) => text.includes('checkpoint_fullfsync'),
          error: sqliteDriverError('SQLITE_ERROR'),
        }),
    ],
  ])('never locks the user out because checkpoint_fullfsync %s', (_case, wrap) => {
    const db = wrap(openFile());

    setUpConnection(db);

    expect(hasCheckpointFullFsync(db)).toBe(false);
    expect(db.all('PRAGMA journal_mode')).toEqual([{ journal_mode: 'wal' }]);
    expect(secureDeleteOf(db)).toBe(1);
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

    expect(error.detail).toEqual(setupFailure({ reason: 'error', resultCode: 'SQLITE_ERROR' }));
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

  it.each([
    { row: { secure_delete: 0 }, actual: 0 },
    // 2 is FAST, which leaves values larger than a page on the freelist (ADR-0028 "Alternatives").
    { row: { secure_delete: 2 }, actual: 2 },
    { row: { secure_delete: '1' }, actual: null },
    { row: undefined, actual: null },
  ])('fails closed when secure_delete reads back $row', ({ row, actual }) => {
    const db = withFakedRow(openFile(), /secure_delete/, row);

    expect(setUpError(db).detail).toEqual(setupFailure({ reason: 'secure-delete', actual }));
  });

  it('fails on SQLite older than 3.35.0 before it changes anything', () => {
    const raw = openFile();
    raw.run('PRAGMA foreign_keys = OFF');
    raw.run('PRAGMA synchronous = OFF');
    raw.run('PRAGMA secure_delete = OFF');
    const db = withFakedRow(raw, /sqlite_version/, { version: '3.34.1' });

    expect(setUpError(db).detail).toEqual(
      setupFailure({ reason: 'sqlite-version', actual: '3.34.1' }),
    );
    expect(raw.get('PRAGMA journal_mode')).toEqual({ journal_mode: 'delete' });
    expect(raw.get('PRAGMA foreign_keys')).toEqual({ foreign_keys: 0 });
    expect(raw.get('PRAGMA synchronous')).toEqual({ synchronous: 0 });
    expect(secureDeleteOf(raw)).toBe(0);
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

    expect(error.detail).toEqual(setupFailure({ reason: 'error', resultCode: 'SQLITE_NOTADB' }));
    expect(error.cause).toMatchObject({ code: 'SQLITE_NOTADB' });
  });

  // The WAL switch is the first statement of the setup that writes, so full storage shows there.
  it.each([
    ['better-sqlite3', sqliteDriverError('SQLITE_FULL'), 'SQLITE_FULL'],
    ['expo-sqlite', expoSqliteDriverError(13), 'SQLITE_FULL'],
    ['an extended code', sqliteDriverError('SQLITE_IOERR_SHMSIZE'), 'SQLITE_IOERR'],
    ['no result code', new TypeError('synthetic'), null],
  ] as const)('names the primary result code: %s', (_label, cause, resultCode) => {
    const db = failingWhen(openFile(), {
      matches: (text) => text.includes('journal_mode'),
      error: cause,
    });

    const error = setUpError(db);

    expect(error.detail).toStrictEqual(setupFailure({ reason: 'error', resultCode }));
    expect(error.cause).toBe(cause);
  });

  it('can run again on a connection that is already set up', () => {
    const db = openFile();
    setUpConnection(db);

    setUpConnection(db);

    expect(db.get('PRAGMA foreign_keys')).toEqual({ foreign_keys: 1 });
    expect(db.get('PRAGMA journal_mode')).toEqual({ journal_mode: 'wal' });
    expect(db.get('PRAGMA synchronous')).toEqual({ synchronous: 2 });
    expect(secureDeleteOf(db)).toBe(1);
    expect(db.$client.inTransaction).toBe(false);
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

// The same steps through the expo-sqlite stand-in, which keeps a statement active where expo-sqlite
// does (#127): `PRAGMA secure_delete = ON` answers with a row, so it must be read with `all`.
describe('setUpConnection on the expo-sqlite stand-in', () => {
  it('reads secure_delete back as 1 and leaves no statement active', () => {
    const { db, activeStatements } = openExpoLikeFile();
    // Read to the end with `all`: through `run` the stand-in would keep the pragma active.
    db.all('PRAGMA secure_delete = OFF');
    expect(secureDeleteOf(db)).toBe(0);

    setUpConnection(db);

    expect(secureDeleteOf(db)).toBe(1);
    expect(activeStatements()).toBe(0);
  });

  it('can run again on a connection that is already set up', () => {
    const { db, activeStatements } = openExpoLikeFile();
    setUpConnection(db);

    setUpConnection(db);

    expect(secureDeleteOf(db)).toBe(1);
    expect(activeStatements()).toBe(0);
  });

  it.each([0, 2])('fails closed when secure_delete reads back %i', (value) => {
    const db = withFakedRow(openExpoLikeFile().db, /secure_delete/, { secure_delete: value });

    expect(setUpError(db).detail).toEqual(setupFailure({ reason: 'secure-delete', actual: value }));
  });
});

// ADR-0053, addendum of #421: the journal of a restore's staged copy.
describe('switchToMemoryJournal and switchToWriteAheadLog', () => {
  const journalModeOf = (db: SyncDatabase): unknown => db.all('PRAGMA journal_mode');
  const sidecars = () => readdirSync(directory).filter((name) => name !== 'home.db');

  it('write into the file itself, still roll back, and leave the file in WAL mode', () => {
    const { db, activeStatements } = openExpoLikeFile();
    setUpConnection(db);

    switchToMemoryJournal(db);

    expect(journalModeOf(db)).toEqual([{ journal_mode: 'memory' }]);
    db.run('CREATE TABLE note (id TEXT)');
    db.run("INSERT INTO note VALUES ('kept')");
    db.run('BEGIN IMMEDIATE');
    db.run("INSERT INTO note VALUES ('rolled back')");
    expect(sidecars()).toEqual([]);
    db.run('ROLLBACK');

    switchToWriteAheadLog(db);

    expect(sidecars()).toEqual([]);
    expect(activeStatements()).toBe(0);
    expect(journalModeOf(openFile())).toEqual([{ journal_mode: 'wal' }]);
    expect(db.all('SELECT id FROM note')).toEqual([{ id: 'kept' }]);
  });

  it('fail if the mode does not read back', () => {
    const db = withFakedRow(openFile(), /journal_mode/, { journal_mode: 'delete' });
    const failure = { detail: setupFailure({ reason: 'journal-mode', actual: 'delete' }) };

    expect(() => switchToMemoryJournal(db)).toThrow(expect.objectContaining(failure));
    expect(() => switchToWriteAheadLog(db)).toThrow(expect.objectContaining(failure));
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
