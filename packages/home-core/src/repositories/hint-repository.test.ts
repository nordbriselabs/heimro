import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setUpConnection } from '../database/connection';
import { DatabaseError } from '../database/errors';
import type { SyncDatabase } from '../database/types';
import { runMigrations } from '../migrations/runner';
import { ensureDeviceId } from '../store/device-id';
import { recordLastBackupAt } from '../store/last-backup';
import { SYNCED_ENTITIES } from '../sync';
import { openExpoLikeDatabase, vacuumIntoError } from '../testing/expo-like-database';
import { openFileDatabase } from '../testing/file-database';
import { openMigratedDatabase, type MigratedTestDatabase } from '../testing/migrated-database';
import {
  databaseErrorOf,
  errorOf,
  steppingClock,
  TEST_START,
} from '../testing/repository-test-kit';
import type { RepositoryContext } from './context';
import {
  createHintRepository,
  HINT_KEYS,
  UnknownHintKeyError,
  type HintKey,
  type HintRepository,
} from './hint-repository';

const [OVERLAY_TIP, FIRST_DRAWING] = HINT_KEYS;

/** A stored value that is not the documented one; synthetic, so a leak into an error is seen. */
const FOREIGN_VALUE = 'synthetic-foreign-value';

const SYNTHETIC_DEVICE_ID = '019a8f3c-5e2b-7d41-9c3a-0000000000aa';

/** The hint rows of `db` with the storage type of each value, ordered by key. */
const hintRows = (db: SyncDatabase): unknown =>
  db.all(
    sql`SELECT d.key, d.value, typeof(d.value) AS type FROM device_local AS d
        WHERE d.key LIKE 'hint_seen.%' ORDER BY d.key`,
  );

/** Stores `value` under `key` past the repository, as another app version could have. */
function storeRaw(db: SyncDatabase, key: string, value: unknown): void {
  db.run(sql`INSERT INTO device_local (key, value) VALUES (${key}, ${value})`);
}

/** The `UnknownHintKeyError` `run` throws. */
const unknownKeyErrorOf = (run: () => unknown): UnknownHintKeyError =>
  errorOf(run, UnknownHintKeyError);

describe('HINT_KEYS', () => {
  it('holds the permanent keys, frozen', () => {
    expect(HINT_KEYS).toEqual(['hint_seen.overlay_photo_tip', 'hint_seen.first_drawing']);
    expect(Object.isFrozen(HINT_KEYS)).toBe(true);
  });
});

describe('HintRepository', () => {
  let opened: MigratedTestDatabase;
  let context: RepositoryContext;
  let hints: HintRepository;

  beforeEach(() => {
    opened = openMigratedDatabase();
    context = { db: opened.database, clock: steppingClock(), deviceId: opened.deviceId };
    hints = createHintRepository(context);
  });

  afterEach(() => {
    opened.client.close();
  });

  it.each(HINT_KEYS)('reads %s as not seen while no row is stored', (key) => {
    expect(hints.isSeen(key)).toBe(false);
  });

  it.each<[HintKey, HintKey]>([
    [OVERLAY_TIP, FIRST_DRAWING],
    [FIRST_DRAWING, OVERLAY_TIP],
  ])('remembers %s as the text 1 and leaves %s not seen', (key, other) => {
    hints.markSeen(key);

    expect(hints.isSeen(key)).toBe(true);
    expect(hints.isSeen(other)).toBe(false);
    expect(hintRows(opened.database)).toEqual([{ key, value: '1', type: 'text' }]);
  });

  it('remembers both hints, each in its own row', () => {
    hints.markSeen(OVERLAY_TIP);
    hints.markSeen(FIRST_DRAWING);

    expect(HINT_KEYS.map((key) => hints.isSeen(key))).toEqual([true, true]);
    expect(hintRows(opened.database)).toEqual([
      { key: FIRST_DRAWING, value: '1', type: 'text' },
      { key: OVERLAY_TIP, value: '1', type: 'text' },
    ]);
  });

  it('is harmless to mark the same hint twice', () => {
    hints.markSeen(OVERLAY_TIP);
    hints.markSeen(OVERLAY_TIP);

    expect(hints.isSeen(OVERLAY_TIP)).toBe(true);
    expect(hintRows(opened.database)).toEqual([{ key: OVERLAY_TIP, value: '1', type: 'text' }]);
  });

  it.each([
    ['an unknown text', FOREIGN_VALUE],
    ['the empty text', ''],
    ['0', '0'],
    ['true', 'true'],
    ['1 with a space', '1 '],
    ['a BLOB', Buffer.from('1')],
  ])('reads %s as not seen, and the next mark replaces it', (_name, stored) => {
    storeRaw(opened.database, OVERLAY_TIP, stored);

    expect(hints.isSeen(OVERLAY_TIP)).toBe(false);

    hints.markSeen(OVERLAY_TIP);
    expect(hints.isSeen(OVERLAY_TIP)).toBe(true);
    expect(hintRows(opened.database)).toEqual([{ key: OVERLAY_TIP, value: '1', type: 'text' }]);
  });

  it('leaves device_id and last_backup_at alone', () => {
    recordLastBackupAt(opened.database, TEST_START);

    for (const key of HINT_KEYS) hints.markSeen(key);

    expect(
      opened.database.all(
        sql`SELECT d.key, d.value FROM device_local AS d
            WHERE d.key NOT LIKE 'hint_seen.%' ORDER BY d.key`,
      ),
    ).toEqual([
      { key: 'device_id', value: opened.deviceId },
      { key: 'last_backup_at', value: String(TEST_START) },
    ]);
  });

  it('writes no change_log entry and no row of a synced table', () => {
    for (const key of HINT_KEYS) hints.markSeen(key);

    for (const table of ['change_log', ...SYNCED_ENTITIES]) {
      const rows = opened.client.prepare(`SELECT count(*) FROM "${table}"`).pluck().get();
      expect([table, rows]).toEqual([table, 0]);
    }
  });

  it('writes with exactly one statement, an upsert', () => {
    const prepare = vi.spyOn(opened.client, 'prepare');

    hints.markSeen(OVERLAY_TIP);

    expect(prepare.mock.calls.map(([source]) => source)).toEqual([
      'insert into "device_local" ("key", "value") values (?, ?) on conflict ("device_local"."key") do update set "value" = ?',
    ]);
  });

  it.each([
    ['device_id', 'device_id'],
    ['last_backup_at', 'last_backup_at'],
    ['an unknown hint', 'hint_seen.synthetic'],
    ['the empty text', ''],
    ['a SQL object', sql`'device_id'`],
    ['undefined', undefined],
  ])('refuses %s as a key before any SQL', (_name, untyped) => {
    const key = untyped as HintKey;
    const prepare = vi.spyOn(opened.client, 'prepare');

    const errors = [
      unknownKeyErrorOf(() => hints.isSeen(key)),
      unknownKeyErrorOf(() => hints.markSeen(key)),
    ];

    for (const error of errors) {
      expect(error.name).toBe('UnknownHintKeyError');
      expect(error.code).toBe('unknownHintKey');
      expect(error.message).toBe('the key is not in HINT_KEYS');
      expect(error).not.toBeInstanceOf(DatabaseError);
    }
    expect(prepare).not.toHaveBeenCalled();
  });

  it('throws read-failed with entity null if the driver throws while reading', () => {
    opened.client.close();

    const error = databaseErrorOf(() => hints.isSeen(OVERLAY_TIP));

    expect(error.detail).toEqual({ code: 'read-failed', entity: null });
    expect(error.message).toBe('read-failed');
    expect(error.cause).toBeInstanceOf(Error);
  });

  it('throws write-failed for a failed first mark and stores no row', () => {
    opened.client.exec(
      "CREATE TRIGGER fail_hint BEFORE INSERT ON device_local BEGIN SELECT RAISE(ABORT, 'synthetic'); END",
    );

    const error = databaseErrorOf(() => hints.markSeen(OVERLAY_TIP));

    expect(error.detail).toEqual({
      code: 'write-failed',
      step: 'statement',
      reason: 'error',
      entity: null,
    });
    expect(error.cause).toMatchObject({ message: 'synthetic' });
    expect(hintRows(opened.database)).toEqual([]);
    expect(hints.isSeen(OVERLAY_TIP)).toBe(false);
  });

  it('keeps the stored value after a failed mark and names it nowhere in the error', () => {
    storeRaw(opened.database, OVERLAY_TIP, FOREIGN_VALUE);
    opened.client.exec(
      "CREATE TRIGGER fail_hint BEFORE UPDATE ON device_local BEGIN SELECT RAISE(ABORT, 'synthetic'); END",
    );

    const error = databaseErrorOf(() => hints.markSeen(OVERLAY_TIP));

    expect(error.detail).toMatchObject({ code: 'write-failed', entity: null });
    for (const text of [error.message, String(error), JSON.stringify(error)]) {
      expect(text).not.toContain(FOREIGN_VALUE);
    }
    expect(hintRows(opened.database)).toEqual([
      { key: OVERLAY_TIP, value: FOREIGN_VALUE, type: 'text' },
    ]);
  });
});

describe('HintRepository on files', () => {
  let directory: string;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'home-core-hints-'));
  });

  afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  /** The repository over `db`, brought up like the start path. */
  function startOn(db: SyncDatabase): HintRepository {
    const clock = steppingClock();
    const { database } = runMigrations(db, { clock, copyBeforeMigrating: { kind: 'none' } });
    if (database === null) throw new Error('expected the bundled migrations to run to the end');
    const deviceId = ensureDeviceId(database, () => SYNTHETIC_DEVICE_ID);
    return createHintRepository({ db: database, clock, deviceId });
  }

  it('still knows a seen hint after the app was closed and opened again', () => {
    const path = join(directory, 'home.db');
    const first = openFileDatabase(path);
    try {
      startOn(first).markSeen(FIRST_DRAWING);
    } finally {
      first.$client.close();
    }

    const second = openFileDatabase(path);
    try {
      const hints = startOn(second);
      expect(hints.isSeen(FIRST_DRAWING)).toBe(true);
      expect(hints.isSeen(OVERLAY_TIP)).toBe(false);
    } finally {
      second.$client.close();
    }
  });

  it('reads and writes on the expo-sqlite stand-in and leaves no statement active (#127)', () => {
    const { db, activeStatements, close } = openExpoLikeDatabase(join(directory, 'expo.db'));
    try {
      setUpConnection(db);
      const hints = startOn(db);

      expect(hints.isSeen(OVERLAY_TIP)).toBe(false);
      expect(activeStatements()).toBe(0);
      hints.markSeen(OVERLAY_TIP);
      hints.markSeen(OVERLAY_TIP);
      expect(activeStatements()).toBe(0);
      expect(hints.isSeen(OVERLAY_TIP)).toBe(true);
      expect(hints.isSeen(FIRST_DRAWING)).toBe(false);
      expect(activeStatements()).toBe(0);
      expect(vacuumIntoError(db, join(directory, 'probe.db'))).toBeNull();
    } finally {
      close();
    }
  });
});
