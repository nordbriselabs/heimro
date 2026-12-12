import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { SyncDatabase } from '../database/types';
import { runMigrations } from '../migrations/runner';
import { TEXT_VALUE_MAX_BYTES } from '../schema/text-value-limit';
import type { Clock } from '../sync';
import { openExpoLikeDatabase } from '../testing/expo-like-database';
import { failingWhen, sqliteDriverError } from '../testing/failing-database';
import { openInMemoryDatabase, type InMemoryDatabase } from '../testing/in-memory-database';
import { errorOf } from '../testing/repository-test-kit';
import { carryOverDeviceLocal } from './device-local-carry-over';
import { BackupError, type BackupErrorDetail } from './errors';

// R7 of a restore (ADR-0012 §4, ADR-0014 §2) on in-memory databases at the latest schema: the
// staged copy takes over the live device's `device_local` rows. Synthetic data only.

const clock: Clock = { now: () => new Date(Date.parse('2026-11-28T10:00:00.000Z')) };

const BYTES_NEEDED = 1_234_567;

/** The live device's ID, and the one a backup of another device brings. */
const LIVE_DEVICE_ID = '019a8f3c-5e2b-7d41-9c3a-0000000000aa';
const BACKUP_DEVICE_ID = '019a8f3c-5e2b-7d41-9c3a-0000000000bb';

/** A second live row, as a later device-local key (e.g. the last backup time) would be. */
const LIVE_EXTRA_ROW = { key: 'last_backup_at', value: '1795107600000' };

let staged: InMemoryDatabase;
let live: InMemoryDatabase;

/** A new in-memory database at the latest schema. */
function migratedDatabase(): InMemoryDatabase {
  const db = openInMemoryDatabase();
  runMigrations(db, { clock, copyBeforeMigrating: { kind: 'none' } });
  return db;
}

/** Inserts a `device_local` row through the raw connection. */
function insertRow(db: InMemoryDatabase, key: string, value: unknown): void {
  db.$client.prepare('INSERT INTO device_local (key, value) VALUES (?, ?)').run(key, value);
}

/** The `device_local` rows of `db`, ordered by key. */
const rowsOf = (db: SyncDatabase): unknown =>
  db.all(sql`SELECT d.key, d.value FROM device_local AS d ORDER BY d.key`);

beforeEach(() => {
  staged = migratedDatabase();
  live = migratedDatabase();
  insertRow(staged, 'device_id', BACKUP_DEVICE_ID);
  insertRow(live, 'device_id', LIVE_DEVICE_ID);
  insertRow(live, LIVE_EXTRA_ROW.key, LIVE_EXTRA_ROW.value);
});

afterEach(() => {
  staged.$client.close();
  live.$client.close();
});

/** The detail of the `BackupError` that `run` throws. */
const failureOf = (run: () => unknown): BackupErrorDetail => errorOf(run, BackupError).detail;

/** `staged`, with statements whose SQL text `matches` failing with `error`. */
function failingStaged(matches: (text: string) => boolean, error: unknown): SyncDatabase {
  return failingWhen(staged, { matches, error });
}

const isDelete = (text: string): boolean => text.startsWith('delete from "device_local"');
const isInsert = (text: string): boolean => text.startsWith('insert into "device_local"');
const isCommit = (text: string): boolean => text === 'COMMIT';
const isBegin = (text: string): boolean => text === 'BEGIN IMMEDIATE';
const isRollback = (text: string): boolean => text === 'ROLLBACK';

const LIVE_ROWS = [
  { key: 'device_id', value: LIVE_DEVICE_ID },
  { key: LIVE_EXTRA_ROW.key, value: LIVE_EXTRA_ROW.value },
];

describe('carryOverDeviceLocal', () => {
  it("replaces the backup's rows with the live rows, so the device keeps its device_id", () => {
    expect(carryOverDeviceLocal(staged, live, BYTES_NEEDED)).toBe(2);

    expect(rowsOf(staged)).toEqual(LIVE_ROWS);
  });

  it('never writes the live database', () => {
    const changesBefore = live.$client.prepare('SELECT total_changes() AS n').get();

    carryOverDeviceLocal(staged, live, BYTES_NEEDED);

    expect(live.$client.prepare('SELECT total_changes() AS n').get()).toEqual(changesBefore);
    expect(rowsOf(live)).toEqual(LIVE_ROWS);
  });

  it('writes every value as a bound parameter, never into the SQL text', () => {
    const statements: string[] = [];
    const recording = failingWhen(staged, {
      matches: (text) => {
        statements.push(text);
        return false;
      },
      error: null,
    });

    carryOverDeviceLocal(recording, live, BYTES_NEEDED);

    expect(statements.some(isInsert)).toBe(true);
    expect(statements.join('\n')).not.toContain(LIVE_DEVICE_ID);
    expect(statements.join('\n')).not.toContain(LIVE_EXTRA_ROW.value);
  });

  it('runs on a connection that keeps statements active, as expo-sqlite does', () => {
    const expoLike = openExpoLikeDatabase(':memory:');
    try {
      runMigrations(expoLike.db, { clock, copyBeforeMigrating: { kind: 'none' } });

      expect(carryOverDeviceLocal(expoLike.db, live, BYTES_NEEDED)).toBe(2);
      expect(rowsOf(expoLike.db)).toEqual(LIVE_ROWS);
      expect(expoLike.activeStatements()).toBe(0);
    } finally {
      expoLike.close();
    }
  });
});

describe('carryOverDeviceLocal: live rows that cannot be carried over', () => {
  it("inserts nothing without a live handle, and deletes the backup's rows", () => {
    expect(carryOverDeviceLocal(staged, null, BYTES_NEEDED)).toBe(0);

    expect(rowsOf(staged)).toEqual([]);
  });

  it.each(['SQLITE_CORRUPT', 'SQLITE_IOERR', 'SQLITE_NOTADB'])(
    'inserts nothing when reading the live rows fails with %s',
    (code) => {
      const failingLive = failingWhen(live, {
        matches: (text) => text.includes('"device_local"'),
        error: sqliteDriverError(code),
      });

      expect(carryOverDeviceLocal(staged, failingLive, BYTES_NEEDED)).toBe(0);
      expect(rowsOf(staged)).toEqual([]);
    },
  );

  it('inserts nothing when the live database has no device_local table', () => {
    const empty = openInMemoryDatabase();
    try {
      expect(carryOverDeviceLocal(staged, empty, BYTES_NEEDED)).toBe(0);
      expect(rowsOf(staged)).toEqual([]);
    } finally {
      empty.$client.close();
    }
  });

  it('gives insufficient-storage when reading the live rows reports SQLITE_FULL', () => {
    const failingLive = failingWhen(live, {
      matches: (text) => text.includes('"device_local"'),
      error: sqliteDriverError('SQLITE_FULL'),
    });

    expect(failureOf(() => carryOverDeviceLocal(staged, failingLive, BYTES_NEEDED))).toEqual({
      code: 'insufficient-storage',
      bytesNeeded: BYTES_NEEDED,
      bytesAvailable: null,
    });
    expect(rowsOf(staged)).toEqual([{ key: 'device_id', value: BACKUP_DEVICE_ID }]);
  });

  it.each([
    ['a BLOB value', Buffer.from([1, 2, 3])],
    ['a TEXT value over 1 MiB', 'x'.repeat(TEXT_VALUE_MAX_BYTES + 1)],
  ])('inserts no row at all when one live row holds %s', (_case, value) => {
    insertRow(live, 'synthetic_key', value);

    expect(carryOverDeviceLocal(staged, live, BYTES_NEEDED)).toBe(0);
    expect(rowsOf(staged)).toEqual([]);
  });

  it('carries over a TEXT value of exactly 1 MiB', () => {
    insertRow(live, 'synthetic_key', 'x'.repeat(TEXT_VALUE_MAX_BYTES));

    expect(carryOverDeviceLocal(staged, live, BYTES_NEEDED)).toBe(3);
  });
});

describe('carryOverDeviceLocal: an insert the staged copy rejects', () => {
  it('rolls back and runs the transaction again without rows', () => {
    const rejecting = failingStaged(isInsert, sqliteDriverError('SQLITE_CONSTRAINT_UNIQUE'));

    expect(carryOverDeviceLocal(rejecting, live, BYTES_NEEDED)).toBe(0);
    expect(rowsOf(staged)).toEqual([]);
  });

  it('gives restore-check-failed when the second transaction fails too', () => {
    let deletes = 0;
    const failing = failingWhen(staged, {
      matches: (text) => {
        if (isDelete(text)) deletes += 1;
        return isInsert(text) || (isDelete(text) && deletes === 2);
      },
      error: sqliteDriverError('SQLITE_CONSTRAINT'),
    });

    expect(failureOf(() => carryOverDeviceLocal(failing, live, BYTES_NEEDED))).toEqual({
      code: 'restore-check-failed',
      step: 'R7',
      reason: 'error',
      resultCode: 'SQLITE_CONSTRAINT',
    });
    expect(rowsOf(staged)).toEqual([{ key: 'device_id', value: BACKUP_DEVICE_ID }]);
  });

  it('does not run the transaction again when its ROLLBACK fails, and keeps both errors', () => {
    const insertError = sqliteDriverError('SQLITE_CONSTRAINT_PRIMARYKEY');
    const rollbackError = sqliteDriverError('SQLITE_IOERR');
    let deletes = 0;
    const failing = failingWhen(staged, {
      matches: (text) => {
        if (isDelete(text)) deletes += 1;
        if (isInsert(text)) throw insertError;
        return isRollback(text);
      },
      error: rollbackError,
    });

    const error = errorOf(() => carryOverDeviceLocal(failing, live, BYTES_NEEDED), BackupError);

    expect(error.detail).toEqual({
      code: 'restore-check-failed',
      step: 'R7',
      reason: 'error',
      resultCode: 'SQLITE_CONSTRAINT',
    });
    expect(error.cause).toBe(insertError);
    expect(error.cleanupError).toBe(rollbackError);
    expect(deletes).toBe(1);
  });
});

describe('carryOverDeviceLocal: failures of the transaction', () => {
  it.each([
    ['the delete', isDelete],
    ['an insert', isInsert],
    ['the commit', isCommit],
  ])('gives insufficient-storage for SQLITE_FULL in %s, and rolls back', (_case, matches) => {
    const failing = failingStaged(matches, sqliteDriverError('SQLITE_FULL'));

    expect(failureOf(() => carryOverDeviceLocal(failing, live, BYTES_NEEDED))).toEqual({
      code: 'insufficient-storage',
      bytesNeeded: BYTES_NEEDED,
      bytesAvailable: null,
    });
    expect(rowsOf(staged)).toEqual([{ key: 'device_id', value: BACKUP_DEVICE_ID }]);
  });

  it.each([
    ['the delete', isDelete, 'SQLITE_CORRUPT'],
    ['the delete', isDelete, 'SQLITE_IOERR'],
    ['an insert', isInsert, 'SQLITE_CORRUPT'],
    ['an insert', isInsert, 'SQLITE_IOERR'],
    ['the commit', isCommit, 'SQLITE_CORRUPT'],
    ['the commit', isCommit, 'SQLITE_IOERR'],
  ] as const)(
    'gives restore-check-failed, never backup-corrupted, in %s with %s, and rolls back',
    (_case, matches, code) => {
      const driverError = sqliteDriverError(code);
      const failing = failingStaged(matches, driverError);

      const error = errorOf(() => carryOverDeviceLocal(failing, live, BYTES_NEEDED), BackupError);

      expect(error.detail).toEqual({
        code: 'restore-check-failed',
        step: 'R7',
        reason: 'error',
        resultCode: code,
      });
      expect(error.cause).toBe(driverError);
      expect('cleanupError' in error).toBe(false);
      expect(rowsOf(staged)).toEqual([{ key: 'device_id', value: BACKUP_DEVICE_ID }]);
    },
  );

  it('gives restore-check-failed when BEGIN fails, with nothing written', () => {
    const failing = failingStaged(isBegin, sqliteDriverError('SQLITE_BUSY'));

    expect(failureOf(() => carryOverDeviceLocal(failing, live, BYTES_NEEDED))).toEqual({
      code: 'restore-check-failed',
      step: 'R7',
      reason: 'error',
      resultCode: 'SQLITE_BUSY',
    });
    expect(rowsOf(staged)).toEqual([{ key: 'device_id', value: BACKUP_DEVICE_ID }]);
  });

  it('keeps a failing ROLLBACK as cleanupError, also one thrown as null', () => {
    const deleteError = sqliteDriverError('SQLITE_IOERR');
    const failing = failingWhen(staged, {
      matches: (text) => {
        if (isDelete(text)) throw deleteError;
        return isRollback(text);
      },
      error: null,
    });

    const error = errorOf(() => carryOverDeviceLocal(failing, live, BYTES_NEEDED), BackupError);

    expect(error.detail).toEqual({
      code: 'restore-check-failed',
      step: 'R7',
      reason: 'error',
      resultCode: 'SQLITE_IOERR',
    });
    expect(error.cause).toBe(deleteError);
    expect(error.cleanupError).toBeInstanceOf(Error);
    staged.run(sql`ROLLBACK`);
  });

  it('runs every statement of the transaction in order', () => {
    const statements: string[] = [];
    const recording = failingWhen(staged, {
      matches: (text) => {
        statements.push(text);
        return false;
      },
      error: null,
    });

    carryOverDeviceLocal(recording, live, BYTES_NEEDED);

    expect(statements.map((text) => text.split(' ').slice(0, 2).join(' '))).toEqual([
      'BEGIN IMMEDIATE',
      'delete from',
      'insert into',
      'insert into',
      'COMMIT',
    ]);
  });
});
