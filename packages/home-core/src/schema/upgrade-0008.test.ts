import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type Database from 'better-sqlite3';
import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { bundledMigrations } from '../migrations/bundle.generated';
import { applyMigrations, runMigrations } from '../migrations/runner';
import type { CopyBeforeMigrating } from '../migrations/snapshot';
import { splitStatements } from '../migrations/statements';
import type { Clock } from '../sync';
import { openFileDatabase, type TestDatabase } from '../testing/file-database';
import { nodeSnapshotFiles } from '../testing/node-snapshot-files';
import { databaseErrorOf } from '../testing/repository-test-kit';
import { contentsOf, fillVersionSeven, VERSION_7_TABLES } from '../testing/upgrade-fixtures';

// Migration 0008 (`label_stage_material_categories`) is permanent once merged (ADR-0011). It holds
// only comments (ADR-0062 §2): it raises the schema version for the stage `label` and three new
// material categories and changes no table and no row. Upgrading a filled version-7 database must
// keep every row, value, storage type and schema object, active and trashed. The seed goes through
// raw SQL (`fillVersionSeven`), and every run pins its `targetVersion`. Synthetic data only.

const NOW = Date.parse('2027-01-02T08:00:00.000Z');
const clock: Clock = { now: () => new Date(NOW) };

let directory: string;
let db: TestDatabase;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'home-core-upgrade-0008-'));
  db = openFileDatabase(join(directory, 'home.db'));
  runMigrations(db, { clock, copyBeforeMigrating: { kind: 'none' }, targetVersion: 7 });
  fillVersionSeven(db.$client);
});

afterEach(() => {
  db.$client.close();
  rmSync(directory, { recursive: true, force: true });
});

/** The copy before migrating, as the app takes it of the live database. */
function vacuumInto(): CopyBeforeMigrating {
  return {
    kind: 'vacuum-into',
    files: nodeSnapshotFiles,
    pathFor: ({ fromVersion, toVersion }) =>
      join(directory, `pre-migration-${fromVersion}-${toVersion}.db`),
  };
}

const toVersionEight = () =>
  ({ clock, copyBeforeMigrating: vacuumInto(), targetVersion: 8 }) as const;

function versionSevenContents(client: Database.Database = db.$client) {
  return contentsOf(client, VERSION_7_TABLES, 7);
}

/** The stage of every photo and the category of every material, by ID. */
function storedEnumValues() {
  return {
    stages: db.$client.prepare('SELECT id, stage FROM photo ORDER BY id').raw().all(),
    categories: db.$client
      .prepare('SELECT id, category, label_photo_id FROM material ORDER BY id')
      .raw()
      .all(),
  };
}

describe('migration 0008 on a filled version-7 database', () => {
  it('holds no statement, only comments', () => {
    const migration = bundledMigrations.find(({ version }) => version === 8);

    expect(migration?.name).toBe('label_stage_material_categories');
    expect(splitStatements(migration?.sql ?? 'missing')).toEqual([]);
  });

  it('raises the schema version to 8 and keeps every row, storage type and schema object', () => {
    const before = versionSevenContents();

    const run = runMigrations(db, toVersionEight());

    expect(run).toMatchObject({ fromVersion: 7, toVersion: 8, appliedVersions: [8] });
    expect(versionSevenContents()).toEqual(before);
    expect(db.$client.prepare('SELECT * FROM schema_migration WHERE version = 8').all()).toEqual([
      {
        version: 8,
        name: 'label_stage_material_categories',
        checksum: bundledMigrations[8]?.checksum,
        applied_at: NOW,
      },
    ]);
    expect(db.all(sql`PRAGMA foreign_key_check`)).toEqual([]);
    expect(db.all(sql`PRAGMA integrity_check`)).toEqual([{ integrity_check: 'ok' }]);
  });

  // ADR-0062: no photo becomes a label photo because a material names it, and no material in
  // `other` moves to a new category because of its text.
  it('leaves every stage, category and label link as it was', () => {
    const expected = {
      stages: [
        ['photo-of-trashed-material', 'finished'],
        ['photo-property', 'before_plaster'],
        ['photo-room', 'before_plaster'],
        ['photo-shell', 'shell'],
        ['photo-trashed', 'before_plaster'],
        ['photo-wall-1', 'before_plaster'],
        ['photo-wall-2', 'finished'],
      ],
      categories: [
        ['material-1', 'paint', 'photo-room'],
        ['material-flooring', 'flooring', null],
        ['material-other', 'other', null],
        ['material-tile', 'tile', 'photo-shell'],
        ['material-trashed', 'other', 'photo-of-trashed-material'],
        ['material-wallpaper', 'wallpaper', null],
      ],
    };
    expect(storedEnumValues()).toEqual(expected);

    runMigrations(db, toVersionEight());

    expect(storedEnumValues()).toEqual(expected);
  });

  it('leaves the copy before migrating at version 7 with every row as it was', () => {
    const before = versionSevenContents();

    runMigrations(db, toVersionEight());

    const copy = openFileDatabase(join(directory, 'pre-migration-7-8.db'));
    try {
      const version = copy.$client.prepare('SELECT max(version) FROM schema_migration');
      expect(version.pluck().get()).toBe(7);
      expect(versionSevenContents(copy.$client)).toEqual(before);
    } finally {
      copy.$client.close();
    }
  });

  // ADR-0062 §2: after a downgrade the older app refuses the database and writes nothing.
  it('is refused by an app that knows the schema up to version 7, unchanged', () => {
    runMigrations(db, toVersionEight());
    const before = contentsOf(db.$client, VERSION_7_TABLES, 8);
    const olderBundle = bundledMigrations.filter(({ version }) => version <= 7);

    const error = databaseErrorOf(() =>
      applyMigrations(db, olderBundle, { clock, copyBeforeMigrating: { kind: 'none' } }),
    );

    expect(error.detail).toEqual({
      code: 'database-newer-than-app',
      databaseVersion: 8,
      appVersion: 7,
    });
    expect(contentsOf(db.$client, VERSION_7_TABLES, 8)).toEqual(before);
  });
});
