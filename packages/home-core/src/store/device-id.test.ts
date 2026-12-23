import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq, type SQL, type SQLWrapper } from 'drizzle-orm';
import { SQLiteSyncDialect } from 'drizzle-orm/sqlite-core';
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import { DatabaseError } from '../database/errors';
import type { MigratedDatabase, SyncDatabase } from '../database/types';
import { runMigrations } from '../migrations/runner';
import { changeLog } from '../schema/change-log';
import { deviceLocal } from '../schema/device-local';
import type { Clock } from '../sync';
import { openFileDatabase, type TestDatabase } from '../testing/file-database';
import { openInMemoryDatabase } from '../testing/in-memory-database';
import { openExpoLikeDatabase } from '../testing/expo-like-database';
import {
  DEVICE_ID_KEY,
  ensureDeviceId,
  InvalidGeneratedDeviceIdError,
  readDeviceId,
} from './device-id';
import { insertEntity } from './entity-writes';
import { writeTransaction } from './transaction';

// Synthetic IDs only. Each is a well-formed UUID v7 unless its name says otherwise.
const GENERATED_ID = '019a8f3c-5e2b-7d41-9c3a-2b7e4f1d6a80';
const WRITTEN_FIRST_ID = '019a8f3c-5e2b-7a00-8000-000000000001';
const UPPERCASE_V7 = '019A8F3C-5E2B-7D41-9C3A-2B7E4F1D6A80';
const VERSION_4_ID = '3b241101-e2bb-4255-8caf-4136c566a962';
const NOT_A_UUID = 'device-1';
const PROPERTY_ID = '019a8f3c-5e2b-7d41-9c3a-000000000001';
const FLOOR_ID = '019a8f3c-5e2b-7d41-9c3a-000000000003';
const ROOM_ID = '019a8f3c-5e2b-7d41-9c3a-000000000004';

const clock: Clock = { now: () => new Date(1_795_107_600_000) };

/** Runs the bundled migrations like the start path and returns the migrated database. */
function migrate(db: SyncDatabase): MigratedDatabase {
  const { database } = runMigrations(db, { clock, copyBeforeMigrating: { kind: 'none' } });
  if (database === null) throw new Error('expected the bundled migrations to run to the end');
  return database;
}

const storedRows = (db: SyncDatabase) => db.select().from(deviceLocal).all();

const storeValue = (db: SyncDatabase, value: string): void => {
  db.insert(deviceLocal).values({ key: DEVICE_ID_KEY, value }).run();
};

/** A synthetic key other than `device_id`, for a row that only takes up space. */
const FILLER_KEY = 'synthetic_filler';
/** Close to a 4 KiB page, so that no further row fits next to it. */
const FILLER_LENGTH = 4_040;

const storeFiller = (db: SyncDatabase): void => {
  db.insert(deviceLocal)
    .values({ key: FILLER_KEY, value: 'x'.repeat(FILLER_LENGTH) })
    .run();
};

/** The `DatabaseError` that `run` throws; fails the test if it throws anything else. */
function databaseErrorOf(run: () => unknown): DatabaseError {
  try {
    run();
  } catch (error) {
    if (error instanceof DatabaseError) return error;
    throw error;
  }
  throw new Error('expected a DatabaseError');
}

describe('ensureDeviceId', () => {
  let db: TestDatabase;
  let migrated: MigratedDatabase;

  beforeEach(() => {
    db = openInMemoryDatabase();
    migrated = migrate(db);
  });

  afterEach(() => {
    if (db.$client.open) db.$client.close();
  });

  it('creates the device ID on the first open and stores it as the only row', () => {
    const newId = vi.fn(() => GENERATED_ID);

    const deviceId = ensureDeviceId(migrated, newId);

    expect(deviceId).toBe(GENERATED_ID);
    expect(newId).toHaveBeenCalledOnce();
    expect(storedRows(db)).toEqual([{ key: 'device_id', value: GENERATED_ID }]);
  });

  it('returns the stored ID without calling the generator', () => {
    storeValue(db, GENERATED_ID);
    const newId = vi.fn(() => WRITTEN_FIRST_ID);

    expect(ensureDeviceId(migrated, newId)).toBe(GENERATED_ID);
    expect(newId).not.toHaveBeenCalled();
    expect(storedRows(db)).toEqual([{ key: 'device_id', value: GENERATED_ID }]);
  });

  // Another connection may insert the row between the SELECT and the INSERT; its ID wins.
  it('keeps a row written between reading and inserting', () => {
    const newId = () => {
      storeValue(db, WRITTEN_FIRST_ID);
      return GENERATED_ID;
    };

    expect(ensureDeviceId(migrated, newId)).toBe(WRITTEN_FIRST_ID);
    expect(storedRows(db)).toEqual([{ key: 'device_id', value: WRITTEN_FIRST_ID }]);
  });

  it('writes nothing to change_log', () => {
    ensureDeviceId(migrated, () => GENERATED_ID);

    expect(db.select().from(changeLog).all()).toEqual([]);
  });

  it.each([
    ['not a UUID', NOT_A_UUID],
    ['a UUID v4', VERSION_4_ID],
    ['an uppercase UUID v7', UPPERCASE_V7],
  ])('rejects a generated ID that is %s and writes nothing', (_, value) => {
    expect(() => ensureDeviceId(migrated, () => value)).toThrow(InvalidGeneratedDeviceIdError);
    expect(storedRows(db)).toEqual([]);
  });

  it('keeps the generated value out of its error message', () => {
    try {
      ensureDeviceId(migrated, () => VERSION_4_ID);
    } catch (error) {
      expect(error).toMatchObject({ code: 'invalidGeneratedDeviceId' });
      expect(String(error)).not.toContain(VERSION_4_ID);
      return;
    }
    throw new Error('expected ensureDeviceId to throw');
  });

  // A test-only trigger drops the insert silently, so the row is still missing when read back.
  it('throws device-id-invalid if the row is still missing after the insert', () => {
    db.run(
      'CREATE TRIGGER drop_device_local BEFORE INSERT ON device_local BEGIN SELECT RAISE(IGNORE); END',
    );

    const error = databaseErrorOf(() => ensureDeviceId(migrated, () => GENERATED_ID));

    expect(error.detail).toEqual({ code: 'device-id-invalid' });
    expect(storedRows(db)).toEqual([]);
  });

  it('wraps a driver error while reading in write-failed', () => {
    db.run('DROP TABLE device_local');

    const error = databaseErrorOf(() => ensureDeviceId(migrated, () => GENERATED_ID));

    expect(error.detail).toEqual({
      code: 'write-failed',
      step: 'statement',
      reason: 'error',
      entity: null,
    });
    expect(error.cause).toMatchObject({ message: expect.stringMatching(/no such table/) });
  });

  it('wraps a driver error while inserting in write-failed, without the ID in it', () => {
    db.run(
      "CREATE TRIGGER fail_device_local BEFORE INSERT ON device_local BEGIN SELECT RAISE(ABORT, 'synthetic'); END",
    );

    const error = databaseErrorOf(() => ensureDeviceId(migrated, () => GENERATED_ID));

    expect(error.detail).toEqual({
      code: 'write-failed',
      step: 'statement',
      reason: 'error',
      entity: null,
    });
    expect(error.message).not.toContain(GENERATED_ID);
    expect(JSON.stringify(error)).not.toContain(GENERATED_ID);
    expect(String(error)).not.toContain(GENERATED_ID);
    expect(storedRows(db)).toEqual([]);
  });

  // Checked by `pnpm typecheck` (tsconfig.test.json): only `runMigrations` hands out the brand.
  it('accepts only a database that went through runMigrations', () => {
    expectTypeOf<SyncDatabase>().not.toExtend<MigratedDatabase>();
    expectTypeOf<MigratedDatabase>().toExtend<SyncDatabase>();
    expectTypeOf(ensureDeviceId).parameter(0).toEqualTypeOf<MigratedDatabase>();
  });
});

describe('readDeviceId', () => {
  let opened: ReturnType<typeof openExpoLikeDatabase>;

  beforeEach(() => {
    opened = openExpoLikeDatabase(':memory:');
    migrate(opened.db);
  });

  afterEach(() => opened.close());

  it('returns the stored ID and leaves no statement active', () => {
    opened.db.insert(deviceLocal).values({ key: DEVICE_ID_KEY, value: GENERATED_ID }).run();

    expect(readDeviceId(opened.db)).toBe(GENERATED_ID);
    expect(opened.activeStatements()).toBe(0);
  });

  it('returns null for a missing or invalid ID and writes nothing', () => {
    expect(readDeviceId(opened.db)).toBeNull();
    expect(storedRows(opened.db)).toEqual([]);

    opened.db.insert(deviceLocal).values({ key: DEVICE_ID_KEY, value: NOT_A_UUID }).run();

    expect(readDeviceId(opened.db)).toBeNull();
    expect(storedRows(opened.db)).toEqual([{ key: DEVICE_ID_KEY, value: NOT_A_UUID }]);
  });

  it('wraps a driver error in read-failed', () => {
    opened.db.run('DROP TABLE device_local');

    const error = databaseErrorOf(() => readDeviceId(opened.db));

    expect(error.detail).toEqual({ code: 'read-failed', entity: null });
    expect(error.cause).toBeInstanceOf(Error);
  });
});

describe('ensureDeviceId on a full disk', () => {
  let directory: string;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'home-core-device-id-full-'));
  });

  afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  it('throws write-failed with storage-full and leaves no row', () => {
    const db = openFileDatabase(join(directory, 'home.db'));
    try {
      const migrated = migrate(db);
      // A synthetic row fills the one page of device_local almost completely, so the device ID's
      // row needs a new page, which the database may not add: like a full disk.
      storeFiller(db);
      const pageCount = db.get<{ page_count: number }>('PRAGMA page_count').page_count;
      db.run(`PRAGMA max_page_count = ${pageCount}`);

      const error = databaseErrorOf(() => ensureDeviceId(migrated, () => GENERATED_ID));

      expect(error.detail).toEqual({
        code: 'write-failed',
        step: 'statement',
        reason: 'storage-full',
        entity: null,
      });
      expect(error.cause).toMatchObject({ code: 'SQLITE_FULL' });
      expect(String(error)).not.toContain(GENERATED_ID);
      expect(JSON.stringify(error)).not.toContain(GENERATED_ID);
      expect(storedRows(db).map((row) => row.key)).toEqual([FILLER_KEY]);
    } finally {
      db.$client.close();
    }
  });
});

describe('ensureDeviceId across restarts', () => {
  let directory: string;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'home-core-device-id-'));
  });

  afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  /** One app start: open the file, set up the connection, migrate, ensure the device ID. */
  function start(path: string, newId: () => string): string {
    const db = openFileDatabase(path);
    try {
      return ensureDeviceId(migrate(db), newId);
    } finally {
      db.$client.close();
    }
  }

  it('keeps the same device ID after the database is closed and opened again', () => {
    const path = join(directory, 'home.db');
    const first = start(path, () => GENERATED_ID);
    const newIdOnRestart = vi.fn(() => WRITTEN_FIRST_ID);

    const second = start(path, newIdOnRestart);

    expect(second).toBe(first);
    expect(newIdOnRestart).not.toHaveBeenCalled();
  });
});

const dialect = new SQLiteSyncDialect();

/** The SQL text of what `db.run` was given. */
const sqlText = (query: SQLWrapper | string): string =>
  typeof query === 'string' ? query : dialect.sqlToQuery(query.getSQL()).sql;

/**
 * `db`, whose `run` throws `error` for the statement `statement` and runs everything else. Only
 * `db.run` is affected: the transaction steps go through it, the query builder does not.
 */
function failingOn(db: MigratedDatabase, statement: string, error: unknown): MigratedDatabase {
  const run = (query: SQL | string): unknown => {
    if (sqlText(query) === statement) throw error;
    return db.run(query);
  };
  return new Proxy(db, {
    get: (target, key, receiver) => (key === 'run' ? run : Reflect.get(target, key, receiver)),
  });
}

/** Every table of the database, each as its rows, keyed by table name, for before/after dumps. */
function dumpTables(db: TestDatabase): Record<string, unknown[]> {
  const tables = db
    .all<{ name: string }>(
      "SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .map((row) => row.name);
  return Object.fromEntries(
    tables.map((table) => [table, db.all(`SELECT * FROM "${table}" ORDER BY rowid`)]),
  );
}

/** The stored value and its SQLite storage class, to tell a BLOB from text. */
const storedTypedValue = (db: TestDatabase) =>
  db.get<{ value: unknown; type: string } | undefined>(
    "SELECT value, typeof(value) AS type FROM device_local WHERE key = 'device_id'",
  );

describe('ensureDeviceId with an invalid stored value', () => {
  let db: TestDatabase;
  let migrated: MigratedDatabase;

  beforeEach(() => {
    db = openInMemoryDatabase();
    migrated = migrate(db);
  });

  afterEach(() => {
    if (db.$client.open) db.$client.close();
  });

  it.each([
    ['not a UUID', `'${NOT_A_UUID}'`],
    ['a UUID v4', `'${VERSION_4_ID}'`],
    ['an uppercase UUID v7', `'${UPPERCASE_V7}'`],
    ['empty', "''"],
    // SQLite's TEXT affinity stores an INTEGER as its text, '42'.
    ['an INTEGER', '42'],
    // A BLOB keeps its storage class in a TEXT column.
    ['a BLOB', "X'0102'"],
  ])('replaces a stored value that is %s with a new UUID v7', (_, literal) => {
    db.run(`INSERT INTO device_local (key, value) VALUES ('device_id', ${literal})`);
    const newId = vi.fn(() => GENERATED_ID);

    const deviceId = ensureDeviceId(migrated, newId);

    expect(deviceId).toBe(GENERATED_ID);
    expect(newId).toHaveBeenCalledOnce();
    expect(storedTypedValue(db)).toEqual({ value: GENERATED_ID, type: 'text' });
    expect(storedRows(db)).toHaveLength(1);
  });

  it('touches no other table and writes nothing to change_log', () => {
    const validId = ensureDeviceId(migrated, () => WRITTEN_FIRST_ID);
    writeTransaction({ db: migrated, clock, deviceId: validId }, (writer) => {
      insertEntity(writer, 'property', {
        id: PROPERTY_ID,
        name: 'Synthetic house',
        address: 'Synthetic street 1',
        coverPhotoId: null,
      });
      insertEntity(writer, 'floor', {
        id: FLOOR_ID,
        propertyId: PROPERTY_ID,
        name: 'Synthetic floor',
        sortOrder: 0,
      });
      insertEntity(writer, 'room', {
        id: ROOM_ID,
        floorId: FLOOR_ID,
        name: 'Synthetic room',
        notes: null,
        sortOrder: 0,
      });
    });
    storeFiller(db);
    db.run(`UPDATE device_local SET value = '${UPPERCASE_V7}' WHERE key = 'device_id'`);
    const before = dumpTables(db);

    ensureDeviceId(migrated, () => GENERATED_ID);

    const after = dumpTables(db);
    expect(before['change_log']).toHaveLength(3);
    expect(after).toEqual({
      ...before,
      device_local: [
        { key: DEVICE_ID_KEY, value: GENERATED_ID },
        { key: FILLER_KEY, value: 'x'.repeat(FILLER_LENGTH) },
      ],
    });
  });

  it('returns the same ID on a second call without generating another', () => {
    storeValue(db, VERSION_4_ID);
    const first = ensureDeviceId(migrated, () => GENERATED_ID);
    const newIdOnSecondCall = vi.fn(() => WRITTEN_FIRST_ID);

    const second = ensureDeviceId(migrated, newIdOnSecondCall);

    expect(second).toBe(first);
    expect(newIdOnSecondCall).not.toHaveBeenCalled();
    expect(storedRows(db)).toEqual([{ key: DEVICE_ID_KEY, value: GENERATED_ID }]);
  });

  it.each([
    ['not a UUID', NOT_A_UUID],
    ['a UUID v4', VERSION_4_ID],
    ['an uppercase UUID v7', UPPERCASE_V7],
  ])('keeps the old value if the generated ID is %s', (_, generated) => {
    storeValue(db, NOT_A_UUID);

    expect(() => ensureDeviceId(migrated, () => generated)).toThrow(InvalidGeneratedDeviceIdError);
    expect(storedRows(db)).toEqual([{ key: DEVICE_ID_KEY, value: NOT_A_UUID }]);
  });

  // Another connection may store a valid ID between the first read and the transaction; it wins.
  it('keeps a valid ID written before the replacement', () => {
    storeValue(db, VERSION_4_ID);
    const newId = () => {
      db.update(deviceLocal).set({ value: WRITTEN_FIRST_ID }).run();
      return GENERATED_ID;
    };

    expect(ensureDeviceId(migrated, newId)).toBe(WRITTEN_FIRST_ID);
    expect(storedRows(db)).toEqual([{ key: DEVICE_ID_KEY, value: WRITTEN_FIRST_ID }]);
  });

  // Nothing in home-core deletes the row; this only shows that a vanished row writes nothing.
  it('throws device-id-invalid and inserts nothing if the row vanished before the replacement', () => {
    storeValue(db, VERSION_4_ID);
    const newId = () => {
      db.delete(deviceLocal).where(eq(deviceLocal.key, DEVICE_ID_KEY)).run();
      return GENERATED_ID;
    };

    const error = databaseErrorOf(() => ensureDeviceId(migrated, newId));

    expect(error.detail).toEqual({ code: 'device-id-invalid' });
    expect(storedRows(db)).toEqual([]);
  });

  it('throws device-id-invalid if the UPDATE matched no row', () => {
    storeValue(db, VERSION_4_ID);
    // A test-only trigger drops the UPDATE silently, so the invalid value is still there.
    db.run(
      'CREATE TRIGGER drop_device_update BEFORE UPDATE ON device_local BEGIN SELECT RAISE(IGNORE); END',
    );

    const error = databaseErrorOf(() => ensureDeviceId(migrated, () => GENERATED_ID));

    expect(error.detail).toEqual({ code: 'device-id-invalid' });
    expect(storedRows(db)).toEqual([{ key: DEVICE_ID_KEY, value: VERSION_4_ID }]);
  });

  it.each([
    ['before', 'BEFORE'],
    ['after', 'AFTER'],
  ])('wraps a driver error %s the UPDATE in write-failed and keeps the old value', (_, timing) => {
    storeValue(db, VERSION_4_ID);
    db.run(
      `CREATE TRIGGER fail_device_update ${timing} UPDATE ON device_local BEGIN SELECT RAISE(ABORT, 'synthetic'); END`,
    );

    const error = databaseErrorOf(() => ensureDeviceId(migrated, () => GENERATED_ID));

    expect(error.detail).toEqual({
      code: 'write-failed',
      step: 'statement',
      reason: 'error',
      entity: null,
    });
    expect(String(error)).not.toContain(GENERATED_ID);
    expect(JSON.stringify(error)).not.toContain(GENERATED_ID);
    expect(storedRows(db)).toEqual([{ key: DEVICE_ID_KEY, value: VERSION_4_ID }]);
    expect(db.$client.inTransaction).toBe(false);
  });

  it('fails at step begin and writes nothing if BEGIN IMMEDIATE fails', () => {
    storeValue(db, VERSION_4_ID);
    const failure = new Error('synthetic begin failure');

    const error = databaseErrorOf(() =>
      ensureDeviceId(failingOn(migrated, 'BEGIN IMMEDIATE', failure), () => GENERATED_ID),
    );

    expect(error.detail).toEqual({
      code: 'write-failed',
      step: 'begin',
      reason: 'error',
      entity: null,
    });
    expect(error.cause).toBe(failure);
    expect(db.$client.inTransaction).toBe(false);
    expect(storedRows(db)).toEqual([{ key: DEVICE_ID_KEY, value: VERSION_4_ID }]);
  });

  it('fails at step commit, rolls back and keeps the old value if COMMIT fails', () => {
    storeValue(db, VERSION_4_ID);
    const failure = new Error('synthetic commit failure');

    const error = databaseErrorOf(() =>
      ensureDeviceId(failingOn(migrated, 'COMMIT', failure), () => GENERATED_ID),
    );

    expect(error.detail).toEqual({
      code: 'write-failed',
      step: 'commit',
      reason: 'error',
      entity: null,
    });
    expect(error.cause).toBe(failure);
    expect(db.$client.inTransaction).toBe(false);
    expect(storedRows(db)).toEqual([{ key: DEVICE_ID_KEY, value: VERSION_4_ID }]);
  });

  it.each([
    ['COMMIT', 'commit'],
    ['the UPDATE', 'statement'],
  ])('throws rollback-failed if %s fails and the ROLLBACK fails too', (_, step) => {
    storeValue(db, VERSION_4_ID);
    const commitError = new Error('synthetic commit failure');
    const rollbackError = new Error('synthetic rollback failure');
    let failing = failingOn(migrated, 'ROLLBACK', rollbackError);
    if (step === 'commit') {
      failing = failingOn(failing, 'COMMIT', commitError);
    } else {
      db.run(
        "CREATE TRIGGER fail_device_update BEFORE UPDATE ON device_local BEGIN SELECT RAISE(ABORT, 'synthetic'); END",
      );
    }

    const error = databaseErrorOf(() => ensureDeviceId(failing, () => GENERATED_ID));

    expect(error.detail).toEqual({ code: 'rollback-failed' });
    expect(error.cause).toMatchObject({ detail: { code: 'write-failed', step } });
    expect(error.cleanupError).toBe(rollbackError);
    expect(String(error)).not.toContain(GENERATED_ID);
    // The stub kept the transaction open; closing it here shows the old value is still stored.
    expect(db.$client.inTransaction).toBe(true);
    db.run('ROLLBACK');
    expect(storedRows(db)).toEqual([{ key: DEVICE_ID_KEY, value: VERSION_4_ID }]);
  });

  it('wraps a failing read inside the transaction in write-failed', () => {
    storeValue(db, VERSION_4_ID);
    const newId = () => {
      db.run('ALTER TABLE device_local RENAME TO device_local_moved');
      return GENERATED_ID;
    };

    const error = databaseErrorOf(() => ensureDeviceId(migrated, newId));

    expect(error.detail).toEqual({
      code: 'write-failed',
      step: 'statement',
      reason: 'error',
      entity: null,
    });
    expect(error.cause).toMatchObject({ message: expect.stringMatching(/no such table/) });
    expect(db.all('SELECT key, value FROM device_local_moved')).toEqual([
      { key: DEVICE_ID_KEY, value: VERSION_4_ID },
    ]);
  });
});

describe('ensureDeviceId replacing an invalid value on a full disk', () => {
  let directory: string;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'home-core-device-id-replace-full-'));
  });

  afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  it('throws write-failed with storage-full and keeps the old value', () => {
    const db = openFileDatabase(join(directory, 'home.db'));
    try {
      const migrated = migrate(db);
      // The empty value and the filler fill the one page of device_local almost completely, so the
      // longer new value needs a new page, which the database may not add: like a full disk.
      storeValue(db, '');
      storeFiller(db);
      const pageCount = db.get<{ page_count: number }>('PRAGMA page_count').page_count;
      db.run(`PRAGMA max_page_count = ${pageCount}`);

      const error = databaseErrorOf(() => ensureDeviceId(migrated, () => GENERATED_ID));

      expect(error.detail).toEqual({
        code: 'write-failed',
        step: 'statement',
        reason: 'storage-full',
        entity: null,
      });
      expect(String(error)).not.toContain(GENERATED_ID);
      expect(db.all("SELECT value FROM device_local WHERE key = 'device_id'")).toEqual([
        { value: '' },
      ]);
    } finally {
      db.$client.close();
    }
  });
});
