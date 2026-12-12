import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DatabaseError } from '../database/errors';
import { bundledMigrations } from '../migrations/bundle.generated';
import type { Migration } from '../migrations/migration';
import { runMigrations } from '../migrations/runner';
import { splitStatements } from '../migrations/statements';
import type { Clock } from '../sync';
import { openInMemoryDatabase, type InMemoryDatabase } from '../testing/in-memory-database';
import {
  contentsOf,
  fillVersionTwo,
  insertRawRow,
  quoted,
  VERSION_2_SEED_IDS,
  VERSION_2_TABLES,
} from '../testing/upgrade-fixtures';

// Migration 0003 (`event_setting_schema`) is permanent once merged (ADR-0011). Upgrading a filled
// version-2 database must keep every row, value and storage type. The seed goes through raw SQL
// (`src/testing/upgrade-fixtures.ts`), and every run that asserts on 0003 passes its
// `targetVersion`, so this file keeps testing exactly 0003 when later migrations come. Synthetic
// data only.

const NOW = Date.parse('2026-11-25T10:00:00.000Z');
const clock: Clock = { now: () => new Date(NOW) };
const noCopy = { clock, copyBeforeMigrating: { kind: 'none' } } as const;
const toVersionTwo = { ...noCopy, targetVersion: 2 } as const;
const toVersionThree = { ...noCopy, targetVersion: 3 } as const;

/** The tables migration 0003 adds, sorted by name. */
const TABLES_ADDED_BY_0003 = [
  'event',
  'event_document',
  'event_material',
  'event_photo',
  'setting',
] as const;

/** An index on `photo` that takes the name of the last statement of 0003, so that one fails. */
const COLLIDING_INDEX = 'CREATE INDEX setting_key_active_unique_idx ON photo (updated_at)';

let db: InMemoryDatabase;

beforeEach(() => {
  db = openInMemoryDatabase();
  runMigrations(db, toVersionTwo);
  fillVersionTwo(db.$client);
});

afterEach(() => {
  db.$client.close();
});

function versionTwoContents() {
  return contentsOf(db.$client, VERSION_2_TABLES, 2);
}

/** Which of the tables of 0003 exist, sorted by name. */
function existingNewTables(): string[] {
  const placeholders = TABLES_ADDED_BY_0003.map(() => '?').join(', ');
  return db.$client
    .prepare(
      `SELECT name FROM sqlite_schema WHERE type = 'table' AND name IN (${placeholders}) ORDER BY name`,
    )
    .pluck()
    .all(...TABLES_ADDED_BY_0003) as string[];
}

function rowCount(table: (typeof TABLES_ADDED_BY_0003)[number]): number {
  return db.$client
    .prepare(`SELECT count(*) FROM ${quoted(table)}`)
    .pluck()
    .get() as number;
}

function schemaVersion(): number {
  return db.$client.prepare('SELECT max(version) FROM schema_migration').pluck().get() as number;
}

/** Every object of the stored schema, as ADR-0012 R4 (c) compares it. */
function schemaObjects(database: InMemoryDatabase): unknown[] {
  return database.all(sql`SELECT type, name, tbl_name, sql FROM sqlite_schema ORDER BY type, name`);
}

function bundledMigration(version: number): Migration {
  const migration = bundledMigrations.find((candidate) => candidate.version === version);
  if (migration === undefined) throw new Error(`migration ${version} is not bundled`);
  return migration;
}

/** The `DatabaseError` that `run` throws; fails the test if it returns or throws another error. */
function migrationErrorOf(run: () => unknown): DatabaseError {
  try {
    run();
  } catch (error) {
    if (error instanceof DatabaseError) return error;
    throw new Error(`expected a DatabaseError, got ${String(error)}`);
  }
  throw new Error('expected the migration to fail');
}

describe('migration 0003 on a filled version-2 database', () => {
  it('U1: adds the five empty tables and leaves every version-2 row unchanged', () => {
    const before = versionTwoContents();
    expect(schemaVersion()).toBe(2);
    expect(existingNewTables()).toEqual([]);

    const run = runMigrations(db, toVersionThree);

    expect(run).toMatchObject({ fromVersion: 2, toVersion: 3, appliedVersions: [3] });
    expect(versionTwoContents()).toEqual(before);
    expect(db.all(sql`PRAGMA foreign_key_check`)).toEqual([]);
    expect(db.all(sql`PRAGMA integrity_check`)).toEqual([{ integrity_check: 'ok' }]);
    expect(existingNewTables()).toEqual([...TABLES_ADDED_BY_0003]);
    for (const table of TABLES_ADDED_BY_0003) expect(rowCount(table), table).toBe(0);
    expect(db.$client.prepare('SELECT * FROM schema_migration WHERE version = 3').all()).toEqual([
      {
        version: 3,
        name: 'event_setting_schema',
        checksum: bundledMigration(3).checksum,
        applied_at: NOW,
      },
    ]);
  });

  // An event on a version-2 wall with a version-2 contractor, linked to version-2 rows. The photo
  // link goes to a photo in the trash: the foreign key accepts it like any stored row.
  it('U2: stores an event and its links to version-2 rows after the upgrade', () => {
    runMigrations(db, toVersionThree);
    const ids = VERSION_2_SEED_IDS;
    const sync = (id: string) => ({ id, created_at: NOW, updated_at: NOW, deleted_at: null });

    insertRawRow(db.$client, 'event', {
      ...sync('event-1'),
      property_id: ids.property,
      room_id: ids.room,
      wall_id: ids.wall,
      title: 'Bad saniert',
      kind: 'renovation',
      started_on: '2027-03-01',
      ended_on: '2027-03-19',
      cost_cents: 1_250_000,
      contact_id: ids.contact,
      note: null,
    });
    insertRawRow(db.$client, 'event_photo', {
      ...sync('event-photo-1'),
      event_id: 'event-1',
      photo_id: ids.trashedPhoto,
    });
    insertRawRow(db.$client, 'event_material', {
      ...sync('event-material-1'),
      event_id: 'event-1',
      material_id: ids.material,
    });
    insertRawRow(db.$client, 'event_document', {
      ...sync('event-document-1'),
      event_id: 'event-1',
      document_id: ids.document,
    });

    expect(db.all(sql`PRAGMA foreign_key_check`)).toEqual([]);
    expect(
      db.$client.prepare('SELECT wall_id, contact_id, currency FROM event').raw().all(),
    ).toEqual([[ids.wall, ids.contact, 'EUR']]);
    for (const table of ['event_photo', 'event_material', 'event_document'] as const) {
      expect(rowCount(table), table).toBe(1);
    }
  });

  // The colliding index makes the last statement of 0003 fail, after all five CREATE TABLE ran:
  // the whole migration rolls back.
  it('U3: rolls back to version 2 with every row unchanged when its last statement fails', () => {
    const lastStatement = splitStatements(bundledMigration(3).sql).at(-1);
    expect(lastStatement?.text).toContain('`setting_key_active_unique_idx`');
    db.$client.exec(COLLIDING_INDEX);
    const before = versionTwoContents();

    const error = migrationErrorOf(() => runMigrations(db, toVersionThree));

    expect(error.detail).toMatchObject({
      code: 'migration-failed',
      step: 'statement',
      version: 3,
      statementIndex: lastStatement?.index,
    });
    expect(schemaVersion()).toBe(2);
    expect(existingNewTables()).toEqual([]);
    expect(versionTwoContents()).toEqual(before);
  });

  // The rollback leaves nothing behind that a second run trips over, e.g. after the user tapped
  // "retry" in safe mode (ADR-0011, point 7; ADR-0012, amendment 4).
  it('U4: applies 0003 on a retry once the cause of the failure is gone', () => {
    const before = versionTwoContents();
    db.$client.exec(COLLIDING_INDEX);
    const error = migrationErrorOf(() => runMigrations(db, toVersionThree));
    expect(error.detail).toMatchObject({ code: 'migration-failed', version: 3 });
    expect(existingNewTables()).toEqual([]);
    db.$client.exec('DROP INDEX setting_key_active_unique_idx');

    const run = runMigrations(db, toVersionThree);

    expect(run).toMatchObject({ fromVersion: 2, toVersion: 3, appliedVersions: [3] });
    expect(
      db.$client.prepare('SELECT version, name FROM schema_migration ORDER BY version').all(),
    ).toEqual([
      { version: 0, name: 'initial_schema' },
      { version: 1, name: 'drawing_schema' },
      { version: 2, name: 'records_schema' },
      { version: 3, name: 'event_setting_schema' },
    ]);
    expect(existingNewTables()).toEqual([...TABLES_ADDED_BY_0003]);
    expect(versionTwoContents()).toEqual(before);
  });

  // ADR-0012 R4 (c) compares a staged backup's schema with one built from scratch, so an upgraded
  // database must not differ from a fresh install in any schema object.
  it('U5: ends with the same schema as a fresh install', () => {
    runMigrations(db, toVersionThree);
    const fresh = openInMemoryDatabase();
    try {
      runMigrations(fresh, toVersionThree);

      expect(schemaObjects(db)).toEqual(schemaObjects(fresh));
    } finally {
      fresh.$client.close();
    }
  });
});
