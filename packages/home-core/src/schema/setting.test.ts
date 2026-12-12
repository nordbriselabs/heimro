import { asc, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, expectTypeOf, it } from 'vitest';
import { runMigrations } from '../migrations/runner';
import { insertEntity } from '../store/entity-writes';
import { writeTransaction } from '../store/transaction';
import type { Clock, SyncFields } from '../sync';
import { openInMemoryDatabase, type InMemoryDatabase } from '../testing/in-memory-database';
import { openMigratedDatabase } from '../testing/migrated-database';
import { rejectionOf, steppingClock } from '../testing/repository-test-kit';
import { changeLog } from './change-log';
import { setting } from './index';

// The setting table of migration 0003 (`event_setting_schema`) is permanent once merged
// (ADR-0011). Its repository and keys come with its first user (M4 or M5); until then the write
// helpers refuse every value of `setting.value` (rule (a) in `packages/home-core/CLAUDE.md`), so
// these tests insert through Drizzle directly. Synthetic data only.

const NOW = Date.parse('2026-11-25T10:00:00.000Z');
const LATER = NOW + 60_000;
const clock: Clock = { now: () => new Date(NOW) };

/** A synthetic key and JSON value; the real keys come with the first user. */
const KEY = 'reminder_lead_days';
const VALUE = '30';

let db: InMemoryDatabase;

beforeEach(() => {
  db = openInMemoryDatabase();
  runMigrations(db, { clock, copyBeforeMigrating: { kind: 'none' } });
});

afterEach(() => {
  db.$client.close();
});

function settingRow(id: string, key = KEY) {
  return {
    id,
    key,
    value: VALUE,
    createdAt: NOW,
    updatedAt: NOW,
    deletedAt: null,
    trashGroupId: null,
  };
}

function storedSettings() {
  return db
    .select({ id: setting.id, key: setting.key, deletedAt: setting.deletedAt })
    .from(setting)
    .orderBy(asc(setting.id))
    .all();
}

describe('migration 0003: setting', () => {
  it('S1: allows one active row per key, and a new one once the old one is trashed', () => {
    db.insert(setting).values(settingRow('setting-1')).run();

    expect(() => db.insert(setting).values(settingRow('setting-2')).run()).toThrow(
      /UNIQUE constraint failed/,
    );

    db.update(setting)
      .set({ deletedAt: LATER, updatedAt: LATER })
      .where(eq(setting.id, 'setting-1'))
      .run();
    db.insert(setting).values(settingRow('setting-2')).run();
    db.insert(setting).values(settingRow('setting-3', 'safety_margin_power_cm')).run();

    expect(storedSettings()).toEqual([
      { id: 'setting-1', key: KEY, deletedAt: LATER },
      { id: 'setting-2', key: KEY, deletedAt: null },
      { id: 'setting-3', key: 'safety_margin_power_cm', deletedAt: null },
    ]);
  });

  // A restore from the trash clears `deleted_at`. The repository checks for an active row first
  // (packages/home-core/CLAUDE.md); the index refuses if it does not.
  it('S1: refuses to restore a trashed setting while its key has an active one', () => {
    db.insert(setting)
      .values({ ...settingRow('setting-1'), deletedAt: LATER, updatedAt: LATER })
      .run();
    db.insert(setting).values(settingRow('setting-2')).run();

    expect(() =>
      db
        .update(setting)
        .set({ deletedAt: null, updatedAt: LATER })
        .where(eq(setting.id, 'setting-1'))
        .run(),
    ).toThrow(/UNIQUE constraint failed/);
    expect(storedSettings()).toEqual([
      { id: 'setting-1', key: KEY, deletedAt: LATER },
      { id: 'setting-2', key: KEY, deletedAt: null },
    ]);
  });

  // Through the driver directly: Drizzle's types do not let a NULL through in the first place.
  it('S2: rejects a NULL key or value', () => {
    const insert = db.$client.prepare(
      'INSERT INTO setting (id, key, value, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
    );

    expect(() => insert.run('setting-1', KEY, null, NOW, NOW)).toThrow(
      /NOT NULL constraint failed: setting.value/,
    );
    expect(() => insert.run('setting-2', null, VALUE, NOW, NOW)).toThrow(
      /NOT NULL constraint failed: setting.key/,
    );
    expect(storedSettings()).toEqual([]);
  });

  it('reads a row back field for field', () => {
    db.insert(setting).values(settingRow('setting-1')).run();

    expect(db.select().from(setting).all()).toEqual([settingRow('setting-1')]);
  });
});

describe('S3: the write helpers on setting', () => {
  // Rule (a): `setting.value` is a JSON column without a registered Zod schema, so no setting can
  // be written until its first user registers one.
  it('refuses every insert with unvalidatedJsonColumn on value, and writes nothing', () => {
    const opened = openMigratedDatabase();
    try {
      const context = { db: opened.database, clock: steppingClock(), deviceId: opened.deviceId };

      const rejection = rejectionOf(() =>
        writeTransaction(context, (writer) =>
          insertEntity(writer, 'setting', {
            id: '019a8f3c-5e2b-7d41-9c3a-000000005e01',
            key: KEY,
            value: VALUE,
          }),
        ),
      );

      expect(rejection).toMatchObject({
        code: 'unvalidatedJsonColumn',
        entity: 'setting',
        column: 'value',
      });
      expect(opened.database.select().from(setting).all()).toEqual([]);
      expect(opened.database.select().from(changeLog).all()).toEqual([]);
    } finally {
      opened.client.close();
    }
  });
});

// Checked by `pnpm typecheck` (tsconfig.test.json), not at runtime: Vitest's expectTypeOf does
// nothing when the test runs.
describe('S4: setting row types', () => {
  it('carry the sync fields, and a key and value as text', () => {
    type SettingRow = typeof setting.$inferSelect;

    expectTypeOf<Pick<SettingRow, keyof SyncFields>>().toEqualTypeOf<SyncFields>();
    expectTypeOf<SettingRow['key']>().toEqualTypeOf<string>();
    expectTypeOf<SettingRow['value']>().toEqualTypeOf<string>();
  });
});
