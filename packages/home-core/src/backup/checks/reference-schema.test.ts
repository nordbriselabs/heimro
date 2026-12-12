import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { sql, type SQLWrapper } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { describe, expect, it } from 'vitest';
import { sqliteErrorCode } from '../../database/driver-error';
import { DatabaseError } from '../../database/errors';
import type { SyncDatabase } from '../../database/types';
import { bundledMigrations } from '../../migrations/bundle.generated';
import type { Migration } from '../../migrations/migration';
import { applyMigrations, runMigrations } from '../../migrations/runner';
import type { Clock } from '../../sync';
import { openExpoLikeDatabase } from '../../testing/expo-like-database';
import { fixtureMigration } from '../../testing/fixture-migrations';
import { openInMemoryDatabase } from '../../testing/in-memory-database';
import { openNodeScratchDatabase } from '../../testing/scratch-database';
import { filePathColumnsIn, findFilePathColumns } from '../file-paths';
import {
  buildReferenceSchema,
  NotAScratchDatabaseError,
  readSchemaObjects,
  type OpenScratchDatabase,
  type ReferenceSchema,
  type SchemaObject,
  type ScratchDatabase,
} from './reference-schema';

// The reference schema of ADR-0012 R4 (c), built on scratch databases. Synthetic data only.

const clock: Clock = { now: () => new Date(Date.parse('2026-11-26T10:00:00.000Z')) };

/** The highest bundled version; the bundle test keeps the versions 0, 1, 2 … without gaps. */
const LATEST_VERSION = bundledMigrations.length - 1;

const BUNDLED_VERSIONS = bundledMigrations.map(({ version }) => version);

/** A statement SQLite cannot parse, for a migration that fails. */
const BROKEN_STATEMENT = 'CREATE TABLE plan (id INTEGER PRIMARY';

/** The tables migration 0002 creates. */
const RECORD_TABLES = ['contact', 'device', 'document', 'material', 'reminder'];

/** The checked-in dump of the bundled schema, which `src/schema/schema.test.ts` keeps current. */
const SCHEMA_SNAPSHOT = new URL('../../schema/sqlite-schema.snapshot.txt', import.meta.url);

/** `objects` in the format of the checked-in dump (`src/schema/schema.test.ts`). */
const dumpOf = (objects: readonly SchemaObject[]): string =>
  objects
    .map((row) => `-- ${row.type} ${row.name} on ${row.tbl_name}\n${row.sql ?? '(no sql)'}\n`)
    .join('\n');

/** A database migrated to `version` on the app's own path, for comparison. */
function migratedTo(version: number) {
  const db = openInMemoryDatabase();
  runMigrations(db, { clock, copyBeforeMigrating: { kind: 'none' }, targetVersion: version });
  return db;
}

/** What the scratch databases an opener handed out went through. */
interface ScratchLog {
  opened: number;
  closed: number;
}

/** `open` with every database it opens and closes counted; `close` runs `onClose` first. */
function counting(
  open: OpenScratchDatabase = openNodeScratchDatabase,
  onClose: (scratch: ScratchDatabase) => void = () => undefined,
): { readonly open: OpenScratchDatabase; readonly log: ScratchLog } {
  const log: ScratchLog = { opened: 0, closed: 0 };
  return {
    log,
    open: () => {
      const scratch = open();
      log.opened += 1;
      return {
        db: scratch.db,
        close: () => {
          onClose(scratch);
          scratch.close();
          log.closed += 1;
        },
      };
    },
  };
}

/** A scratch opener whose `close` closes the database and then throws `error`. */
const closingWith =
  (error: Error): OpenScratchDatabase =>
  () => {
    const scratch = openNodeScratchDatabase();
    return {
      db: scratch.db,
      close: () => {
        scratch.close();
        throw error;
      },
    };
  };

/** Every object, array and column of `reference` is frozen. */
function expectDeeplyFrozen(reference: ReferenceSchema): void {
  expect(Object.isFrozen(reference)).toBe(true);
  expect(Object.isFrozen(reference.objects)).toBe(true);
  expect(reference.objects.every((object) => Object.isFrozen(object))).toBe(true);
  expect(Object.isFrozen(reference.tables)).toBe(true);
  for (const table of reference.tables) {
    expect(Object.isFrozen(table)).toBe(true);
    expect(Object.isFrozen(table.columns)).toBe(true);
    expect(table.columns.every((column) => Object.isFrozen(column))).toBe(true);
  }
}

describe('buildReferenceSchema', () => {
  it('builds the bundled schema exactly as the checked-in dump has it', () => {
    const reference = buildReferenceSchema(openNodeScratchDatabase, LATEST_VERSION);

    expect(reference.version).toBe(LATEST_VERSION);
    expect(dumpOf(reference.objects)).toBe(readFileSync(SCHEMA_SNAPSHOT, 'utf8'));
    expectDeeplyFrozen(reference);
  });

  it('records the most bytes any of its values has', () => {
    const reference = buildReferenceSchema(openNodeScratchDatabase, LATEST_VERSION);
    const bytes = reference.objects.flatMap((object) =>
      [object.type, object.name, object.tbl_name, object.sql ?? ''].map((value) =>
        Buffer.byteLength(value, 'utf8'),
      ),
    );

    expect(reference.longestValueBytes).toBe(Math.max(...bytes));
  });

  it.each(BUNDLED_VERSIONS)(
    'at version %i, equals the same query on a database migrated to it',
    (version) => {
      const db = migratedTo(version);
      try {
        const reference = buildReferenceSchema(openNodeScratchDatabase, version);

        const read = readSchemaObjects(db, {
          longestValueBytes: reference.longestValueBytes,
          maxRows: Number.POSITIVE_INFINITY,
        });
        expect(read).toEqual({ total: reference.objects.length, objects: reference.objects });
        // The file path columns the reference names are the ones a database at that version has.
        expect(filePathColumnsIn(reference.tables)).toEqual(findFilePathColumns(db));
      } finally {
        db.$client.close();
      }
    },
  );

  it('stops at the version asked for', () => {
    const reference = buildReferenceSchema(openNodeScratchDatabase, 1);
    const tableNames = reference.tables.map(({ name }) => name);

    expect(tableNames).toContain('annotation');
    for (const name of RECORD_TABLES) expect(tableNames).not.toContain(name);
    expect(reference.objects.some((object) => RECORD_TABLES.includes(object.tbl_name))).toBe(false);
  });

  it('lists every table with its columns, sqlite_sequence and schema_migration included', () => {
    const { tables } = buildReferenceSchema(openNodeScratchDatabase, LATEST_VERSION);

    expect(tables.map(({ name }) => name)).toEqual([...tables.map(({ name }) => name)].sort());
    expect(tables.find(({ name }) => name === 'schema_migration')).toEqual({
      name: 'schema_migration',
      isVirtual: false,
      columns: [
        { name: 'version', type: 'integer', notNull: false, primaryKey: true, hidden: 0 },
        { name: 'name', type: 'text', notNull: true, primaryKey: false, hidden: 0 },
        { name: 'checksum', type: 'text', notNull: true, primaryKey: false, hidden: 0 },
        { name: 'applied_at', type: 'integer', notNull: true, primaryKey: false, hidden: 0 },
      ],
    });
    expect(tables.find(({ name }) => name === 'sqlite_sequence')).toEqual({
      name: 'sqlite_sequence',
      isVirtual: false,
      columns: [
        { name: 'name', type: '', notNull: false, primaryKey: false, hidden: 0 },
        { name: 'seq', type: '', notNull: false, primaryKey: false, hidden: 0 },
      ],
    });
    expect(tables.find(({ name }) => name === 'photo')?.columns).toContainEqual({
      name: 'file_path',
      type: 'text',
      notNull: true,
      primaryKey: false,
      hidden: 0,
    });
    expect(tables.every(({ isVirtual }) => !isVirtual)).toBe(true);
  });

  it('marks virtual tables and lists generated columns, as file path discovery reads them', () => {
    const migrations: readonly Migration[] = [
      fixtureMigration(0, 'plan', [
        `CREATE TABLE plan (id INTEGER PRIMARY KEY, name TEXT NOT NULL,
          preview_file_path TEXT GENERATED ALWAYS AS ('preview/' || name) VIRTUAL,
          stored_file_path TEXT GENERATED ALWAYS AS ('stored/' || name) STORED)`,
        'CREATE VIRTUAL TABLE plan_search USING fts5(file_path, note)',
      ]),
    ];
    const db = openInMemoryDatabase();
    try {
      applyMigrations(db, migrations, { clock, copyBeforeMigrating: { kind: 'none' } });

      const reference = buildReferenceSchema(openNodeScratchDatabase, 0, migrations);

      const plan = reference.tables.find(({ name }) => name === 'plan');
      expect(plan?.columns.map(({ name, hidden }) => [name, hidden])).toEqual([
        ['id', 0],
        ['name', 0],
        ['preview_file_path', 2],
        ['stored_file_path', 3],
      ]);
      // FTS5 adds two hidden columns, the table's own name and `rank`.
      const search = reference.tables.find(({ name }) => name === 'plan_search');
      expect(search?.isVirtual).toBe(true);
      expect(search?.columns.map(({ name, hidden }) => [name, hidden])).toEqual([
        ['file_path', 0],
        ['note', 0],
        ['plan_search', 1],
        ['rank', 1],
      ]);
      expect(filePathColumnsIn(reference.tables)).toEqual(findFilePathColumns(db));
      expect(filePathColumnsIn(reference.tables)).toEqual([
        { table: 'plan', column: 'preview_file_path' },
        { table: 'plan', column: 'stored_file_path' },
      ]);
    } finally {
      db.$client.close();
    }
  });

  it('closes the scratch database after a build', () => {
    const { open, log } = counting();

    buildReferenceSchema(open, LATEST_VERSION);

    expect(log).toEqual({ opened: 1, closed: 1 });
  });

  it('runs the connection setup on the scratch database, which the app opens without it', () => {
    let foreignKeys: unknown;
    const { open } = counting(
      () => {
        const expoLike = openExpoLikeDatabase(':memory:');
        return { db: expoLike.db, close: () => expoLike.close() };
      },
      (scratch) => {
        foreignKeys = scratch.db.all(sql`PRAGMA foreign_keys`);
      },
    );

    buildReferenceSchema(open, LATEST_VERSION);

    expect(foreignKeys).toEqual([{ foreign_keys: 1 }]);
  });

  it('closes the scratch database and rethrows when a migration fails', () => {
    const { open, log } = counting();
    const migrations = [fixtureMigration(0, 'broken', [BROKEN_STATEMENT])];

    expect(() => buildReferenceSchema(open, 0, migrations)).toThrow(
      expect.objectContaining({ detail: expect.objectContaining({ code: 'migration-failed' }) }),
    );
    expect(log).toEqual({ opened: 1, closed: 1 });
  });

  it('closes the scratch database and rethrows when the setup refuses it', () => {
    const { open, log } = counting(() => {
      const scratch = openNodeScratchDatabase();
      // Inside a transaction, the setup always refuses a connection.
      scratch.db.run(sql`BEGIN`);
      return scratch;
    });

    let thrown: unknown;
    try {
      buildReferenceSchema(open, LATEST_VERSION);
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(DatabaseError);
    expect(thrown).toMatchObject({ detail: { code: 'connection-setup-failed' } });
    expect(log).toEqual({ opened: 1, closed: 1 });
  });

  it.each([LATEST_VERSION + 1, -1, 1.5])(
    'closes the scratch database and throws a RangeError for version %d',
    (version) => {
      const { open, log } = counting();

      expect(() => buildReferenceSchema(open, version)).toThrow(RangeError);
      expect(log).toEqual({ opened: 1, closed: 1 });
    },
  );

  it('throws what the opener throws, with nothing to close', () => {
    const openError = new Error('synthetic: cannot open an in-memory database');

    expect(() =>
      buildReferenceSchema(() => {
        throw openError;
      }, LATEST_VERSION),
    ).toThrow(openError);
  });

  it('throws when closing fails after a build, rather than return the reference', () => {
    const closeError = new Error('synthetic: cannot close');

    expect(() => buildReferenceSchema(closingWith(closeError), LATEST_VERSION)).toThrow(closeError);
  });

  it('throws both errors when closing fails after a failed build', () => {
    const closeError = new Error('synthetic: cannot close');
    const migrations = [fixtureMigration(0, 'broken', [BROKEN_STATEMENT])];

    let thrown: unknown;
    try {
      buildReferenceSchema(closingWith(closeError), 0, migrations);
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(AggregateError);
    // The build's error first, then the close's.
    expect(thrown).toMatchObject({
      errors: [{ detail: { code: 'migration-failed' } }, closeError],
    });
  });

  // Such a driver would read every value as the empty text; the reference refuses that.
  it('refuses a scratch database whose driver returns every BLOB as null', () => {
    const { open, log } = counting(() => {
      const scratch = openNodeScratchDatabase();
      return { db: withBlobsAsNull(scratch.db), close: scratch.close };
    });

    expect(() => buildReferenceSchema(open, LATEST_VERSION)).toThrow(
      new TypeError('the reference schema holds an empty value'),
    );
    expect(log).toEqual({ opened: 1, closed: 1 });
  });

  it('keeps a SQLITE_FULL visible as the cause when closing fails after it', () => {
    const closeError = new Error('synthetic: cannot close');
    const open = (): ScratchDatabase => {
      const scratch = closingWith(closeError)();
      // One page: the first table of the migrations no longer fits.
      scratch.db.all(sql`PRAGMA max_page_count = 1`);
      return scratch;
    };

    let thrown: unknown;
    try {
      buildReferenceSchema(open, LATEST_VERSION);
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(AggregateError);
    expect(sqliteErrorCode(thrown)).toBe('SQLITE_FULL');
    expect(thrown).toMatchObject({
      errors: [{ detail: { code: 'migration-failed' } }, closeError],
    });
    // Not enumerable, like the native `cause`, so serialising the error leaves it out.
    expect(Object.prototype.propertyIsEnumerable.call(thrown, 'cause')).toBe(false);
  });

  it.each([
    ['a value of its schema that is not text', 'statement', { isText: 0 }, 'not text'],
    ['no longest value', 'longest', { longest: null }, 'no longest value'],
    ['more rows than its bound reads', 'total', { total: 9999 }, 'its own bound leaves out'],
  ])('refuses a scratch database that reads back %s', (_case, column, patch, message) => {
    const { open, log } = counting(() => {
      const scratch = openNodeScratchDatabase();
      return { db: withFirstRowPatched(scratch.db, column, patch), close: scratch.close };
    });

    expect(() => buildReferenceSchema(open, LATEST_VERSION)).toThrow(TypeError);
    expect(log).toEqual({ opened: 1, closed: 1 });
    expect(() => buildReferenceSchema(open, LATEST_VERSION)).toThrow(message);
  });
});

// The port must hand out a new, empty in-memory database. A handle that is not one may be the live
// database, so it gets no setup, no migration and no close.
describe('buildReferenceSchema refuses a database that is no scratch database', () => {
  it('refuses a database backed by a file', () => {
    const directory = mkdtempSync(join(tmpdir(), 'home-core-scratch-'));
    const client = new Database(join(directory, 'home.db'));
    try {
      const { open, log } = counting(() => ({
        db: drizzle({ client }),
        close: () => client.close(),
      }));

      expect(() => buildReferenceSchema(open, LATEST_VERSION)).toThrow(NotAScratchDatabaseError);
      expect(log).toEqual({ opened: 1, closed: 0 });
      expect(client.open).toBe(true);
      // No setup (it would switch to WAL) and no migration.
      expect(client.pragma('journal_mode', { simple: true })).toBe('delete');
      expect(client.prepare('SELECT count(*) AS count FROM sqlite_schema').get()).toEqual({
        count: 0,
      });
    } finally {
      client.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('refuses an in-memory database that already has a schema', () => {
    const expoLike = openExpoLikeDatabase(':memory:');
    try {
      expoLike.db.run(sql`CREATE TABLE note (id INTEGER PRIMARY KEY)`);
      const { open, log } = counting(() => ({ db: expoLike.db, close: () => expoLike.close() }));

      expect(() => buildReferenceSchema(open, LATEST_VERSION)).toThrow(
        expect.objectContaining({
          code: 'notAScratchDatabase',
          message:
            'the database opened for the reference schema is not a new, empty in-memory database',
        }),
      );
      expect(log).toEqual({ opened: 1, closed: 0 });
      // No setup (foreign keys stay off on the stand-in) and no migration.
      expect(expoLike.db.all(sql`PRAGMA foreign_keys`)).toEqual([{ foreign_keys: 0 }]);
      expect(expoLike.db.all(sql`SELECT name FROM sqlite_schema`)).toEqual([{ name: 'note' }]);
    } finally {
      expoLike.close();
    }
  });

  // A temporary table would shadow the table of the same name the migrations create.
  it('refuses an in-memory database with a temporary table', () => {
    const expoLike = openExpoLikeDatabase(':memory:');
    try {
      expoLike.db.run(sql`CREATE TEMP TABLE floor (id TEXT PRIMARY KEY NOT NULL,
        property_id TEXT NOT NULL, name TEXT NOT NULL, sort_order INTEGER NOT NULL,
        created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, deleted_at INTEGER)`);
      const { open, log } = counting(() => ({ db: expoLike.db, close: () => expoLike.close() }));

      expect(() => buildReferenceSchema(open, LATEST_VERSION)).toThrow(NotAScratchDatabaseError);
      expect(log).toEqual({ opened: 1, closed: 0 });
      // No setup (foreign keys stay off on the stand-in) and no migration.
      expect(expoLike.db.all(sql`PRAGMA foreign_keys`)).toEqual([{ foreign_keys: 0 }]);
      expect(expoLike.db.all(sql`SELECT count(*) AS count FROM main.sqlite_schema`)).toEqual([
        { count: 0 },
      ]);
    } finally {
      expoLike.close();
    }
  });
});

/** `db`, except that `all` returns every BLOB as null, as a driver might a zero-length one. */
function withBlobsAsNull(db: SyncDatabase): SyncDatabase {
  const all = (query: SQLWrapper | string): unknown[] =>
    db
      .all<Readonly<Record<string, unknown>>>(query)
      .map((row) =>
        Object.fromEntries(
          Object.entries(row).map(([key, value]) => [
            key,
            value instanceof Uint8Array ? null : value,
          ]),
        ),
      );
  return new Proxy(db, {
    get: (target, property, receiver) =>
      property === 'all' ? all : Reflect.get(target, property, receiver),
  });
}

/**
 * `db`, except that in each result of `all`, the first row with the column `column` gets `patch`:
 * a stand-in for a bug or a driver that returns another shape than the query selects.
 */
function withFirstRowPatched(
  db: SyncDatabase,
  column: string,
  patch: Readonly<Record<string, unknown>>,
): SyncDatabase {
  const all = (query: SQLWrapper | string): unknown[] => {
    const rows = db.all<Readonly<Record<string, unknown>>>(query);
    const index = rows.findIndex((row) => column in row);
    return rows.map((row, at) => (at === index ? { ...row, ...patch } : row));
  };
  return new Proxy(db, {
    get: (target, property, receiver) =>
      property === 'all' ? all : Reflect.get(target, property, receiver),
  });
}
