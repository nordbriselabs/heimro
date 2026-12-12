import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type Database from 'better-sqlite3';
import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DatabaseError } from '../database/errors';
import { bundledMigrations } from '../migrations/bundle.generated';
import type { Migration } from '../migrations/migration';
import { runMigrations } from '../migrations/runner';
import type { CopyBeforeMigrating } from '../migrations/snapshot';
import { splitStatements } from '../migrations/statements';
import { SYNCED_ENTITIES, type Clock } from '../sync';
import { openFileDatabase, type TestDatabase } from '../testing/file-database';
import { openInMemoryDatabase } from '../testing/in-memory-database';
import { nodeSnapshotFiles } from '../testing/node-snapshot-files';
import {
  contentsOf,
  fillVersionThree,
  quoted,
  VERSION_3_TABLES,
  withoutColumn,
} from '../testing/upgrade-fixtures';

// Migration 0004 (`trash_group_id`) is permanent once merged (ADR-0011). It adds the nullable trash
// group marker of ADR-0026, point 1, to every synced table, with `ADD COLUMN` only. Upgrading a
// filled version-3 database, active and trashed rows included, must keep every row, value and
// storage type and leave every marker NULL. The seed goes through raw SQL
// (`src/testing/upgrade-fixtures.ts`), and every run that asserts on 0004 passes its
// `targetVersion`, so this file keeps testing exactly 0004 when later migrations come. The runs
// use a database file and the `VACUUM INTO` copy the live database takes (ADR-0011, point 6).
// Synthetic data only.

const NOW = Date.parse('2026-12-06T10:00:00.000Z');
const clock: Clock = { now: () => new Date(NOW) };
const toVersionThree = { clock, copyBeforeMigrating: { kind: 'none' }, targetVersion: 3 } as const;

/** The stored name of the column migration 0004 adds. */
const MARKER = 'trash_group_id';

/** A column on the last table of 0004 that makes its last statement fail: a duplicate column. */
const COLLIDING_COLUMN = `ALTER TABLE wall ADD COLUMN ${MARKER} TEXT`;

let directory: string;
let db: TestDatabase;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'home-core-upgrade-0004-'));
  db = openFileDatabase(join(directory, 'home.db'));
  runMigrations(db, toVersionThree);
  fillVersionThree(db.$client);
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

const toVersionFour = () =>
  ({ clock, copyBeforeMigrating: vacuumInto(), targetVersion: 4 }) as const;

function versionThreeContents(client: Database.Database = db.$client) {
  return contentsOf(client, VERSION_3_TABLES, 3);
}

function schemaVersion(client: Database.Database = db.$client): number {
  return client.prepare('SELECT max(version) FROM schema_migration').pluck().get() as number;
}

/** The synced tables that have the marker column, sorted by name. */
function tablesWithMarker(): string[] {
  return db.$client
    .prepare(
      `SELECT m.name FROM sqlite_schema AS m, pragma_table_info(m.name) AS c
       WHERE m.type = 'table' AND c.name = ? ORDER BY m.name`,
    )
    .pluck()
    .all(MARKER) as string[];
}

/** The marker column of `table` as `pragma_table_info` declares it. */
function markerDeclaration(table: string): unknown {
  return db.$client
    .prepare('SELECT type, "notnull", dflt_value, pk FROM pragma_table_info(?) WHERE name = ?')
    .get(table, MARKER);
}

/** The storage type of the marker in every row of `table`. */
function markerTypes(table: string): string[] {
  return db.$client
    .prepare(`SELECT typeof(${quoted(MARKER)}) FROM ${quoted(table)} ORDER BY rowid`)
    .pluck()
    .all() as string[];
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

/** Every object of the stored schema, as ADR-0012 R4 (c) compares it. */
function schemaObjects(database: TestDatabase): unknown[] {
  return database.all(sql`SELECT type, name, tbl_name, sql FROM sqlite_schema ORDER BY type, name`);
}

describe('migration 0004 on a filled version-3 database', () => {
  it('U1: adds a nullable TEXT marker without default to all 19 synced tables, every marker NULL', () => {
    const before = versionThreeContents();

    const run = runMigrations(db, toVersionFour());

    expect(run).toMatchObject({ fromVersion: 3, toVersion: 4, appliedVersions: [4] });
    expect(tablesWithMarker()).toEqual([...SYNCED_ENTITIES].sort());
    for (const table of SYNCED_ENTITIES) {
      expect(markerDeclaration(table), table).toEqual({
        type: 'TEXT',
        notnull: 0,
        dflt_value: null,
        pk: 0,
      });
    }
    const after = versionThreeContents();
    expect(withoutColumn(after, MARKER)).toEqual(withoutColumn(before, MARKER));
    for (const table of SYNCED_ENTITIES) {
      const rows = after.rows[table] ?? [];
      expect(rows.length, table).toBeGreaterThan(0);
      expect(markerTypes(table), table).toEqual(rows.map(() => 'null'));
    }
    expect(db.all(sql`PRAGMA foreign_key_check`)).toEqual([]);
    expect(db.all(sql`PRAGMA integrity_check`)).toEqual([{ integrity_check: 'ok' }]);
    expect(db.$client.prepare('SELECT * FROM schema_migration WHERE version = 4').all()).toEqual([
      { version: 4, name: MARKER, checksum: bundledMigration(4).checksum, applied_at: NOW },
    ]);
  });

  // The seed has rows in the trash in most synced tables; 0004 must neither restore nor purge them.
  it('U2: keeps the trashed rows in the trash, with deleted_at unchanged', () => {
    const trashed = (): unknown[] =>
      SYNCED_ENTITIES.flatMap((table) =>
        db.$client
          .prepare(
            `SELECT ? AS tbl, id, deleted_at FROM ${quoted(table)} WHERE deleted_at IS NOT NULL ORDER BY id`,
          )
          .all(table),
      );
    const before = trashed();
    expect(before.length).toBeGreaterThanOrEqual(8);

    runMigrations(db, toVersionFour());

    expect(trashed()).toEqual(before);
  });

  it('U3: leaves the copy before migrating at version 3 with every row as it was', () => {
    const before = versionThreeContents();

    const run = runMigrations(db, toVersionFour());

    expect(run.snapshotPath).toBe(join(directory, 'pre-migration-3-4.db'));
    const copy = openFileDatabase(join(directory, 'pre-migration-3-4.db'));
    try {
      expect(schemaVersion(copy.$client)).toBe(3);
      expect(versionThreeContents(copy.$client)).toEqual(before);
    } finally {
      copy.$client.close();
    }
  });

  // The colliding column makes the last statement of 0004 fail, after the 18 other ALTER TABLE
  // ran: the whole migration rolls back (ADR-0026, "Failure path").
  it('U4: rolls back to version 3 with every row and table unchanged when its last statement fails', () => {
    const lastStatement = splitStatements(bundledMigration(4).sql).at(-1);
    expect(lastStatement?.text).toContain('ALTER TABLE `wall` ADD `trash_group_id` text');
    db.$client.exec(COLLIDING_COLUMN);
    const before = versionThreeContents();

    const error = migrationErrorOf(() => runMigrations(db, toVersionFour()));

    expect(error.detail).toMatchObject({
      code: 'migration-failed',
      step: 'statement',
      version: 4,
      statementIndex: lastStatement?.index,
    });
    expect(schemaVersion()).toBe(3);
    expect(tablesWithMarker()).toEqual(['wall']);
    expect(versionThreeContents()).toEqual(before);
    // The database is provably unchanged, so the run removed its copy again.
    expect(existsSync(join(directory, 'pre-migration-3-4.db'))).toBe(false);
  });

  // The rollback leaves nothing behind that a second run trips over, e.g. after the user tapped
  // "retry" in safe mode (ADR-0011, point 7; ADR-0012, amendment 4).
  it('U5: applies 0004 on a retry once the cause of the failure is gone', () => {
    const before = versionThreeContents();
    db.$client.exec(COLLIDING_COLUMN);
    const error = migrationErrorOf(() => runMigrations(db, toVersionFour()));
    expect(error.detail).toMatchObject({ code: 'migration-failed', version: 4 });
    db.$client.exec(`ALTER TABLE wall DROP COLUMN ${MARKER}`);

    const run = runMigrations(db, toVersionFour());

    expect(run).toMatchObject({ fromVersion: 3, toVersion: 4, appliedVersions: [4] });
    expect(tablesWithMarker()).toEqual([...SYNCED_ENTITIES].sort());
    expect(withoutColumn(versionThreeContents(), MARKER)).toEqual(withoutColumn(before, MARKER));
  });

  // ADR-0012 R4 (c) compares a staged backup's schema with one built from scratch, so an upgraded
  // database must not differ from a fresh install in any schema object.
  it('U6: ends with the same schema as a fresh install', () => {
    runMigrations(db, toVersionFour());
    const fresh = openInMemoryDatabase();
    try {
      runMigrations(fresh, { clock, copyBeforeMigrating: { kind: 'none' }, targetVersion: 4 });

      expect(schemaObjects(db)).toEqual(schemaObjects(fresh));
    } finally {
      fresh.$client.close();
    }
  });
});
