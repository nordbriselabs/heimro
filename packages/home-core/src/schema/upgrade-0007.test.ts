import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type Database from 'better-sqlite3';
import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DatabaseError } from '../database/errors';
import { DOCUMENT_KINDS } from '../entities/document';
import { bundledMigrations } from '../migrations/bundle.generated';
import type { Migration } from '../migrations/migration';
import { runMigrations } from '../migrations/runner';
import type { CopyBeforeMigrating } from '../migrations/snapshot';
import { splitStatements } from '../migrations/statements';
import type { Clock } from '../sync';
import { openFileDatabase, type TestDatabase } from '../testing/file-database';
import { openInMemoryDatabase } from '../testing/in-memory-database';
import { nodeSnapshotFiles } from '../testing/node-snapshot-files';
import {
  contentsOf,
  fillVersionSix,
  VERSION_6_TABLES,
  withoutColumn,
} from '../testing/upgrade-fixtures';

// Migration 0007 (`document_kind`) is permanent once merged (ADR-0011). It adds `document.kind` as
// `TEXT NOT NULL DEFAULT 'other'` with one `ADD COLUMN` (ADR-0059 §1, §4) and carries the new
// contact trades of #468, which need no SQL. Upgrading a filled version-6 database – documents,
// devices and contacts, active and trashed – must keep every row, value and storage type, and
// every document must read the text `other` (ADR-0059 §2). The seed goes through raw SQL
// (`fillVersionSix`), and every run that asserts on 0007 pins its `targetVersion`, so this file
// keeps testing exactly 0007 when later migrations come. The runs use a database file and the
// `VACUUM INTO` copy the live database takes (ADR-0011, point 6). Synthetic data only.

const NOW = Date.parse('2026-12-27T08:00:00.000Z');
const clock: Clock = { now: () => new Date(NOW) };

const TABLE = 'document';
const COLUMN = 'kind';

/** The same column, added before the run: makes the statement of 0007 fail as a duplicate. */
const COLLIDING_COLUMN = `ALTER TABLE ${TABLE} ADD COLUMN ${COLUMN} TEXT`;

let directory: string;
let db: TestDatabase;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'home-core-upgrade-0007-'));
  db = openFileDatabase(join(directory, 'home.db'));
  runMigrations(db, { clock, copyBeforeMigrating: { kind: 'none' }, targetVersion: 6 });
  fillVersionSix(db.$client);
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

const toVersionSeven = () =>
  ({ clock, copyBeforeMigrating: vacuumInto(), targetVersion: 7 }) as const;

function versionSixContents(client: Database.Database = db.$client) {
  return contentsOf(client, VERSION_6_TABLES, 6);
}

function schemaVersion(client: Database.Database = db.$client): number {
  return client.prepare('SELECT max(version) FROM schema_migration').pluck().get() as number;
}

/** Every `table.kind` column of the stored schema, sorted. */
function tablesWithKind(): string[] {
  return db.$client
    .prepare(
      `SELECT m.name FROM sqlite_schema AS m, pragma_table_info(m.name) AS c
       WHERE m.type = 'table' AND c.name = ? ORDER BY m.name`,
    )
    .pluck()
    .all(COLUMN) as string[];
}

/** `document.kind` of every row with its storage type, by ID. */
function storedKinds(): unknown[] {
  return db.$client
    .prepare(
      `SELECT id, kind, typeof(kind) AS type, deleted_at IS NOT NULL AS trashed
       FROM document ORDER BY id`,
    )
    .all();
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

describe('migration 0007 on a filled version-6 database', () => {
  // ADR-0059 §4: exactly the statement drizzle-kit writes for the new column – no rebuild, no
  // UPDATE, no DROP, no RENAME.
  it('U1: is one ADD COLUMN on document and nothing else', () => {
    const migration = bundledMigration(7);

    expect(migration.name).toBe('document_kind');
    expect(splitStatements(migration.sql).map(({ text }) => text)).toEqual([
      "ALTER TABLE `document` ADD `kind` text DEFAULT 'other' NOT NULL;",
    ]);
  });

  it('U2: raises the version to 7, keeps every row, value and storage type, and every document reads other', () => {
    const before = versionSixContents();
    expect(before.rows[TABLE]).toHaveLength(4);
    expect(before.rows['device']).toHaveLength(2);
    expect(before.rows['contact']).toHaveLength(3);

    const run = runMigrations(db, toVersionSeven());

    expect(run).toMatchObject({ fromVersion: 6, toVersion: 7, appliedVersions: [7] });
    const after = versionSixContents();
    expect(withoutColumn(after, COLUMN, TABLE)).toEqual(withoutColumn(before, COLUMN, TABLE));
    expect(storedKinds()).toEqual([
      { id: 'document-1', kind: 'other', type: 'text', trashed: 0 },
      { id: 'document-2', kind: 'other', type: 'text', trashed: 0 },
      { id: 'document-3', kind: 'other', type: 'text', trashed: 0 },
      { id: 'document-trashed', kind: 'other', type: 'text', trashed: 1 },
    ]);
    expect(DOCUMENT_KINDS).toContain('other');
    expect(db.all(sql`PRAGMA foreign_key_check`)).toEqual([]);
    expect(db.all(sql`PRAGMA integrity_check`)).toEqual([{ integrity_check: 'ok' }]);
    expect(db.$client.prepare('SELECT * FROM schema_migration WHERE version = 7').all()).toEqual([
      {
        version: 7,
        name: 'document_kind',
        checksum: bundledMigration(7).checksum,
        applied_at: NOW,
      },
    ]);
  });

  it('U3: adds the column to document only, as TEXT NOT NULL DEFAULT other, and no index', () => {
    const before = versionSixContents();
    expect(tablesWithKind()).toEqual(['annotation', 'event']);

    runMigrations(db, toVersionSeven());

    expect(tablesWithKind()).toEqual(['annotation', 'document', 'event']);
    expect(
      db.$client
        .prepare('SELECT type, "notnull", dflt_value, pk FROM pragma_table_info(?) WHERE name = ?')
        .get(TABLE, COLUMN),
    ).toEqual({ type: 'TEXT', notnull: 1, dflt_value: "'other'", pk: 0 });
    // Only the CREATE TABLE text of `document` differs; every index and other table is as before.
    const changed = versionSixContents().schema.filter(
      (object, index) => JSON.stringify(object) !== JSON.stringify(before.schema[index]),
    );
    expect(changed).toEqual([expect.objectContaining({ type: 'table', name: TABLE })]);
    expect(versionSixContents().schema).toHaveLength(before.schema.length);
  });

  // The trades of #468 come with this version and change no stored row.
  it('U4: leaves every stored contact trade as it was', () => {
    const trades = () =>
      db.$client.prepare('SELECT id, trade FROM contact ORDER BY id').all() as unknown[];
    const before = trades();
    expect(before).toEqual([
      { id: 'contact-1', trade: 'electrical' },
      { id: 'contact-2', trade: 'other' },
      { id: 'contact-trashed', trade: 'roofing' },
    ]);

    runMigrations(db, toVersionSeven());

    expect(trades()).toEqual(before);
  });

  it('U5: keeps the trashed rows in the trash, with deleted_at and trash group unchanged', () => {
    const trashed = (): unknown[] =>
      ['document', 'device', 'contact', 'reminder'].flatMap((table) =>
        db.$client
          .prepare(
            `SELECT ? AS tbl, id, deleted_at, trash_group_id FROM "${table}"
             WHERE deleted_at IS NOT NULL ORDER BY id`,
          )
          .all(table),
      );
    const before = trashed();
    expect(before).toHaveLength(5);

    runMigrations(db, toVersionSeven());

    expect(trashed()).toEqual(before);
  });

  it('U6: leaves the copy before migrating at version 6 with every row as it was', () => {
    const before = versionSixContents();

    const run = runMigrations(db, toVersionSeven());

    expect(run.snapshotPath).toBe(join(directory, 'pre-migration-6-7.db'));
    const copy = openFileDatabase(join(directory, 'pre-migration-6-7.db'));
    try {
      expect(schemaVersion(copy.$client)).toBe(6);
      expect(versionSixContents(copy.$client)).toEqual(before);
    } finally {
      copy.$client.close();
    }
  });

  // The colliding column makes the statement of 0007 fail: the migration rolls back and the
  // database stays at version 6 (ADR-0059 §4).
  it('U7: stays at version 6 with every row and table unchanged when the migration fails', () => {
    db.$client.exec(COLLIDING_COLUMN);
    const before = versionSixContents();

    const error = migrationErrorOf(() => runMigrations(db, toVersionSeven()));

    expect(error.detail).toMatchObject({
      code: 'migration-failed',
      step: 'statement',
      version: 7,
      statementIndex: 0,
    });
    expect(schemaVersion()).toBe(6);
    expect(versionSixContents()).toEqual(before);
    expect(db.$client.prepare('SELECT count(*) FROM schema_migration').pluck().get()).toBe(7);
    // The database is provably unchanged, so the run removed its copy again.
    expect(existsSync(join(directory, 'pre-migration-6-7.db'))).toBe(false);
  });

  // The rollback leaves nothing behind that a second run trips over, e.g. after "retry" in safe
  // mode (ADR-0011, point 7).
  it('U8: applies 0007 on a retry once the cause of the failure is gone', () => {
    const before = versionSixContents();
    db.$client.exec(COLLIDING_COLUMN);
    const error = migrationErrorOf(() => runMigrations(db, toVersionSeven()));
    expect(error.detail).toMatchObject({ code: 'migration-failed', version: 7 });
    db.$client.exec(`ALTER TABLE ${TABLE} DROP COLUMN ${COLUMN}`);

    const run = runMigrations(db, toVersionSeven());

    expect(run).toMatchObject({ fromVersion: 6, toVersion: 7, appliedVersions: [7] });
    expect(withoutColumn(versionSixContents(), COLUMN, TABLE)).toEqual(
      withoutColumn(before, COLUMN, TABLE),
    );
    expect(storedKinds().map((row) => (row as { kind: string }).kind)).toEqual([
      'other',
      'other',
      'other',
      'other',
    ]);
  });

  // ADR-0012 R4 (c) compares a staged backup's schema with one built from scratch, so an upgraded
  // database must not differ from a fresh install in any schema object.
  it('U9: ends with the same schema as a fresh install', () => {
    runMigrations(db, toVersionSeven());
    const fresh = openInMemoryDatabase();
    try {
      runMigrations(fresh, { clock, copyBeforeMigrating: { kind: 'none' }, targetVersion: 7 });

      expect(schemaObjects(db)).toEqual(schemaObjects(fresh));
    } finally {
      fresh.$client.close();
    }
  });

  // A row written after the upgrade without a kind gets the SQL default; one with a kind keeps it.
  it('U10: stores other for an insert that names no kind, and a named kind as given', () => {
    runMigrations(db, toVersionSeven());

    db.$client
      .prepare(
        `INSERT INTO document (id, property_id, title, file_path, file_type, created_at, updated_at)
         VALUES ('document-new', 'property-1', 'Beleg', 'document/document-new.pdf', 'pdf', ?, ?)`,
      )
      .run(NOW, NOW);
    db.$client.prepare("UPDATE document SET kind = 'invoice' WHERE id = 'document-1'").run();

    expect(
      db.$client
        .prepare(
          "SELECT id, kind FROM document WHERE id IN ('document-1', 'document-new') ORDER BY id",
        )
        .all(),
    ).toEqual([
      { id: 'document-1', kind: 'invoice' },
      { id: 'document-new', kind: 'other' },
    ]);
  });
});
