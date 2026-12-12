import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import { setUpConnection } from '../database/connection';
import { DatabaseError } from '../database/errors';
import type { MigratedDatabase, SyncDatabase } from '../database/types';
import { runMigrations } from '../migrations/runner';
import { TIMESTAMP_LIMIT } from '../schema/timestamp-columns';
import type { Clock } from '../sync';
import { openExpoLikeDatabase, vacuumIntoError } from '../testing/expo-like-database';
import { openFileDatabase } from '../testing/file-database';
import { openMigratedDatabase, type MigratedTestDatabase } from '../testing/migrated-database';
import { databaseErrorOf, errorOf } from '../testing/repository-test-kit';
import { InvalidLastBackupTimeError, LAST_BACKUP_AT_KEY, recordLastBackupAt } from './last-backup';

// Synthetic times only: 2026-11-19T17:00:00.000Z and one day later.
const FIRST_BACKUP_AT = 1_795_107_600_000;
const SECOND_BACKUP_AT = FIRST_BACKUP_AT + 24 * 60 * 60 * 1000;

const clock: Clock = { now: () => new Date(FIRST_BACKUP_AT) };

/** The `device_local` rows of `db` with the storage type of each value, ordered by key. */
const deviceLocalRows = (db: SyncDatabase): unknown =>
  db.all(sql`SELECT d.key, d.value, typeof(d.value) AS type FROM device_local AS d ORDER BY d.key`);

/** The stored last backup time, as the reminder (#61) will read it. */
const storedLastBackupAt = (db: SyncDatabase): unknown =>
  db.all(sql`SELECT d.value FROM device_local AS d WHERE d.key = ${LAST_BACKUP_AT_KEY}`);

describe('recordLastBackupAt', () => {
  let opened: MigratedTestDatabase;
  let db: MigratedDatabase;

  beforeEach(() => {
    opened = openMigratedDatabase();
    db = opened.database;
  });

  afterEach(() => {
    opened.client.close();
  });

  it('stores the time as decimal ms text under last_backup_at, next to the device ID', () => {
    recordLastBackupAt(db, FIRST_BACKUP_AT);

    expect(deviceLocalRows(db)).toEqual([
      { key: 'device_id', value: opened.deviceId, type: 'text' },
      { key: 'last_backup_at', value: '1795107600000', type: 'text' },
    ]);
  });

  it('overwrites the time of an earlier backup and leaves the device ID alone', () => {
    recordLastBackupAt(db, FIRST_BACKUP_AT);
    recordLastBackupAt(db, SECOND_BACKUP_AT);

    expect(deviceLocalRows(db)).toEqual([
      { key: 'device_id', value: opened.deviceId, type: 'text' },
      { key: 'last_backup_at', value: '1795194000000', type: 'text' },
    ]);
  });

  it('writes no change_log entry, since device_local is never logged', () => {
    recordLastBackupAt(db, FIRST_BACKUP_AT);

    expect(db.all(sql`SELECT count(*) AS entries FROM change_log`)).toEqual([{ entries: 0 }]);
  });

  it('writes with exactly one statement, an upsert', () => {
    const prepare = vi.spyOn(opened.client, 'prepare');

    recordLastBackupAt(db, FIRST_BACKUP_AT);
    recordLastBackupAt(db, SECOND_BACKUP_AT);

    const statements = prepare.mock.calls.map(([source]) => source);
    expect(statements).toHaveLength(2);
    for (const statement of statements) {
      expect(statement).toMatch(
        /^insert into "device_local" \("key", "value"\) values \(\?, \?\) on conflict \("device_local"\."key"\) do update set "value" = \?$/,
      );
    }
  });

  it.each([
    ['0 (the epoch)', 0, '0'],
    ['-0', -0, '0'],
    ['TIMESTAMP_LIMIT', TIMESTAMP_LIMIT, '8640000000000000'],
  ])('accepts the bound %s and stores it as plain digits', (_name, backedUpAt, stored) => {
    recordLastBackupAt(db, backedUpAt);

    expect(storedLastBackupAt(db)).toEqual([{ value: stored }]);
  });

  it.each([
    ['a negative time', -1],
    ['a fraction of a millisecond', FIRST_BACKUP_AT + 0.5],
    ['NaN, as from an invalid Date', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY],
    ['-Infinity', Number.NEGATIVE_INFINITY],
    ['a time beyond TIMESTAMP_LIMIT', TIMESTAMP_LIMIT + 1],
    ['an unsafe integer', Number.MAX_SAFE_INTEGER + 1],
  ])('refuses %s before any SQL and keeps the stored time', (_name, backedUpAt) => {
    recordLastBackupAt(db, FIRST_BACKUP_AT);
    const prepare = vi.spyOn(opened.client, 'prepare');

    const error = errorOf(() => recordLastBackupAt(db, backedUpAt), InvalidLastBackupTimeError);

    expect(error.code).toBe('invalidLastBackupTime');
    expect(error.message).not.toContain(String(backedUpAt));
    expect(prepare).not.toHaveBeenCalled();
    expect(storedLastBackupAt(db)).toEqual([{ value: '1795107600000' }]);
  });

  it('refuses a value that is no number at runtime, as from an untyped caller', () => {
    const notANumber: unknown = '1795107600000';

    expect(() => recordLastBackupAt(db, notANumber as number)).toThrow(InvalidLastBackupTimeError);
    expect(storedLastBackupAt(db)).toEqual([]);
  });

  it('wraps a driver error in write-failed without the value, and keeps the stored time', () => {
    recordLastBackupAt(db, FIRST_BACKUP_AT);
    db.run(
      "CREATE TRIGGER fail_last_backup BEFORE UPDATE ON device_local BEGIN SELECT RAISE(ABORT, 'synthetic'); END",
    );

    const error = databaseErrorOf(() => recordLastBackupAt(db, SECOND_BACKUP_AT));

    expect(error.detail).toEqual({
      code: 'write-failed',
      step: 'statement',
      reason: 'error',
      entity: null,
    });
    expect(error.cause).toMatchObject({ message: 'synthetic' });
    for (const text of [error.message, String(error), JSON.stringify(error)]) {
      expect(text).not.toContain(String(SECOND_BACKUP_AT));
    }
    expect(storedLastBackupAt(db)).toEqual([{ value: '1795107600000' }]);
  });

  it('wraps a failed first insert in write-failed and stores no row', () => {
    db.run(
      "CREATE TRIGGER fail_last_backup BEFORE INSERT ON device_local BEGIN SELECT RAISE(ABORT, 'synthetic'); END",
    );

    const error = databaseErrorOf(() => recordLastBackupAt(db, FIRST_BACKUP_AT));

    expect(error.detail).toMatchObject({ code: 'write-failed', reason: 'error', entity: null });
    expect(storedLastBackupAt(db)).toEqual([]);
  });

  // Checked by `pnpm typecheck` (tsconfig.test.json): only `runMigrations` hands out the brand.
  it('accepts only a database that went through runMigrations', () => {
    expectTypeOf(recordLastBackupAt).parameter(0).toEqualTypeOf<MigratedDatabase>();
  });
});

describe('recordLastBackupAt on files', () => {
  let directory: string;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'home-core-last-backup-'));
  });

  afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  /** Runs the bundled migrations like the start path and returns the migrated database. */
  function migrate(db: SyncDatabase): MigratedDatabase {
    const { database } = runMigrations(db, { clock, copyBeforeMigrating: { kind: 'none' } });
    if (database === null) throw new Error('expected the bundled migrations to run to the end');
    return database;
  }

  it('throws write-failed with storage-full on a full disk and stores no row', () => {
    const db = openFileDatabase(join(directory, 'home.db'));
    try {
      const migrated = migrate(db);
      // A synthetic row fills the one page of device_local almost completely, so the new row
      // needs a new page, which the database may not add: like a full disk.
      db.run(
        sql`INSERT INTO device_local (key, value) VALUES ('synthetic_filler', ${'x'.repeat(4_040)})`,
      );
      const pageCount = db.get<{ page_count: number }>('PRAGMA page_count').page_count;
      db.run(`PRAGMA max_page_count = ${pageCount}`);

      const error = databaseErrorOf(() => recordLastBackupAt(migrated, FIRST_BACKUP_AT));

      expect(error.detail).toEqual({
        code: 'write-failed',
        step: 'statement',
        reason: 'storage-full',
        entity: null,
      });
      expect(error.cause).toMatchObject({ code: 'SQLITE_FULL' });
      expect(storedLastBackupAt(db)).toEqual([]);
    } finally {
      db.$client.close();
    }
  });

  it('leaves no statement active on the expo-sqlite stand-in (#127)', () => {
    const { db, activeStatements, close } = openExpoLikeDatabase(join(directory, 'expo.db'));
    try {
      setUpConnection(db);
      const migrated = migrate(db);

      recordLastBackupAt(migrated, FIRST_BACKUP_AT);
      recordLastBackupAt(migrated, SECOND_BACKUP_AT);

      expect(activeStatements()).toBe(0);
      expect(vacuumIntoError(db, join(directory, 'probe.db'))).toBeNull();
      expect(storedLastBackupAt(db)).toEqual([{ value: '1795194000000' }]);
    } finally {
      close();
    }
  });
});

describe('InvalidLastBackupTimeError', () => {
  it('is an Error with a fixed message and no value', () => {
    const error = new InvalidLastBackupTimeError();

    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(DatabaseError);
    expect(error.name).toBe('InvalidLastBackupTimeError');
  });
});
