import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SQLWrapper } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  DatabaseError,
  type DatabaseErrorDetail,
  type MigrationFailure,
  type MigrationFailurePosition,
} from '../database/errors';
import type { Clock } from '../sync';
import { openFileDatabase, type TestDatabase } from '../testing/file-database';
import { fixtureMigration } from '../testing/fixture-migrations';
import { openInMemoryDatabase } from '../testing/in-memory-database';
import { nodeSnapshotFiles } from '../testing/node-snapshot-files';
import { bundledMigrations } from './bundle.generated';
import { SCHEMA_MIGRATION_DDL } from './history';
import type { Migration } from './migration';
import { applyMigrations, runMigrations, type RunMigrationsOptions } from './runner';
import {
  PARTIAL_SUFFIX,
  type CopyBeforeMigrating,
  type SnapshotFiles,
  type SnapshotRange,
} from './snapshot';

// Every test runs synthetic fixture migrations on real SQLite, except the trusted_schema test,
// which runs the real bundle.

const APPLIED_AT = 1_795_107_600_000;
const clock: Clock = { now: () => new Date(APPLIED_AT) };

const createNote = fixtureMigration(0, 'note', [
  'CREATE TABLE note (id TEXT PRIMARY KEY, body TEXT NOT NULL)',
]);
const createTag = fixtureMigration(1, 'tag', [
  'CREATE TABLE tag (id TEXT PRIMARY KEY, note_id TEXT NOT NULL REFERENCES note (id))',
  'CREATE INDEX tag_note_id ON tag (note_id)',
]);
const addPinned = fixtureMigration(2, 'note_pinned', [
  'ALTER TABLE note ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0',
  "UPDATE note SET pinned = 1 WHERE id = 'n1'",
]);
const fixtures = [createNote, createTag, addPinned];

/** A statement that always fails: the table does not exist. */
const FAILING_STATEMENT = 'INSERT INTO missing_table VALUES (1)';

/**
 * The DDL of `schema_migration`, as a literal. It must never change: R4 (c) compares the schema
 * of every backup on a device against the one the runner builds (ADR-0012, R4 (c) and §12), so a
 * changed text would turn every existing backup into a mismatch.
 */
const PINNED_SCHEMA_MIGRATION_DDL =
  'CREATE TABLE schema_migration (version INTEGER PRIMARY KEY, name TEXT NOT NULL, checksum TEXT NOT NULL, applied_at INTEGER NOT NULL)';

/** A driver error with SQLite's "database or disk is full" code. */
const storageFullError = (): Error =>
  Object.assign(new Error('synthetic: database or disk is full'), { code: 'SQLITE_FULL' });

const noCopy: RunMigrationsOptions = { clock, copyBeforeMigrating: { kind: 'none' } };

let directory: string;
let openDatabases: TestDatabase[];

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'home-core-runner-'));
  openDatabases = [];
});

afterEach(() => {
  for (const db of openDatabases) if (db.$client.open) db.$client.close();
  rmSync(directory, { recursive: true, force: true });
});

const track = (db: TestDatabase): TestDatabase => {
  openDatabases.push(db);
  return db;
};

const openMemory = (): TestDatabase => track(openInMemoryDatabase());

/** `db` at version 0 with synthetic notes. */
function withNotes(db: TestDatabase): TestDatabase {
  applyMigrations(db, [createNote], noCopy);
  db.run("INSERT INTO note VALUES ('n1', 'first synthetic note'), ('n2', 'second synthetic note')");
  return db;
}

/** An in-memory database at version 0 with synthetic notes. */
const databaseWithNotes = (): TestDatabase => withNotes(openMemory());

/** The database file in the test's folder, at version 0 with synthetic notes. */
const databasePath = (): string => join(directory, 'home.db');
const fileDatabaseWithNotes = (): TestDatabase =>
  withNotes(track(openFileDatabase(databasePath())));

/** The database size the runner reads: `page_count * page_size`. */
function sizeInBytes(db: TestDatabase): number {
  const { page_size: pageSize } = db.get<{ page_size: number }>('PRAGMA page_size');
  const { page_count: pageCount } = db.get<{ page_count: number }>('PRAGMA page_count');
  return pageSize * pageCount;
}

/** Everything SQLite stores: the schema, every row of every table and the change counter. */
function contents(db: TestDatabase): unknown {
  const schema = db.all<{ type: string; name: string; sql: string | null }>(
    'SELECT type, name, tbl_name, sql FROM sqlite_schema ORDER BY type, name',
  );
  const rows = schema
    .filter(({ type, name }) => type === 'table' && !name.startsWith('sqlite_'))
    .map(({ name }) => [name, db.all(`SELECT * FROM "${name}" ORDER BY 1`)]);
  return { schema, rows };
}

/** Counts every row change on the connection, so a test can show that nothing was written. */
const totalChanges = (db: TestDatabase): number =>
  db.get<{ changes: number }>('SELECT total_changes() AS changes').changes;

/** The `DatabaseError` that `run` throws; fails the test on anything else. */
function runError(run: () => unknown): DatabaseError {
  try {
    run();
  } catch (error) {
    if (error instanceof DatabaseError) return error;
    throw error;
  }
  throw new Error('expected a DatabaseError');
}

/** `db`, except that `run` throws `error` for SQL text equal to `statement`. */
function failingOn(db: TestDatabase, statement: string, error: Error): TestDatabase {
  const run = (query: SQLWrapper | string): unknown => {
    if (query === statement) throw error;
    return db.run(query);
  };
  return new Proxy(db, {
    get: (target, property, receiver) =>
      property === 'run' ? run : Reflect.get(target, property, receiver),
  });
}

/** The path `copyInto` picks for a copy from version 0 to `toVersion`. */
const copyPath = (toVersion: number): string =>
  join(directory, `pre-migration-0-${toVersion}-${APPLIED_AT}.db`);

/** A copy option over a real folder that records the ranges it was asked for. */
function copyInto(
  folder: string,
  files: SnapshotFiles = nodeSnapshotFiles,
): { copy: CopyBeforeMigrating; ranges: SnapshotRange[] } {
  const ranges: SnapshotRange[] = [];
  const copy: CopyBeforeMigrating = {
    kind: 'vacuum-into',
    files,
    pathFor: (range) => {
      ranges.push(range);
      return join(folder, `pre-migration-${range.fromVersion}-${range.toVersion}-${APPLIED_AT}.db`);
    },
  };
  return { copy, ranges };
}

const migrationFailed = (
  detail: MigrationFailurePosition & MigrationFailure,
): DatabaseErrorDetail => ({ code: 'migration-failed', ...detail });

describe('runMigrations on an empty database', () => {
  it('applies every migration, creates schema_migration with its exact DDL and takes no copy', () => {
    const db = openMemory();
    const { copy, ranges } = copyInto(directory);

    const run = applyMigrations(db, fixtures, { clock, copyBeforeMigrating: copy });

    expect(run).toEqual({
      fromVersion: null,
      toVersion: 2,
      appliedVersions: [0, 1, 2],
      snapshotPath: null,
      database: db,
    });
    expect(run.database).toBe(db);
    expect(ranges).toEqual([]);
    expect(SCHEMA_MIGRATION_DDL).toBe(PINNED_SCHEMA_MIGRATION_DDL);
    expect(db.get("SELECT sql FROM sqlite_schema WHERE name = 'schema_migration'")).toEqual({
      sql: PINNED_SCHEMA_MIGRATION_DDL,
    });
    expect(db.all('SELECT * FROM schema_migration ORDER BY version')).toEqual(
      fixtures.map(({ version, name, checksum }) => ({
        version,
        name,
        checksum,
        applied_at: APPLIED_AT,
      })),
    );
  });

  it('does nothing without migrations, not even create the history table or brand the database', () => {
    const db = openMemory();

    expect(applyMigrations(db, [], noCopy)).toEqual({
      fromVersion: null,
      toVersion: null,
      appliedVersions: [],
      snapshotPath: null,
      database: null,
    });
    expect(db.all('SELECT name FROM sqlite_schema')).toEqual([]);
  });

  it('skips chunks that hold only comments, and a migration of comments only', () => {
    const db = openMemory();
    const commented = fixtureMigration(0, 'commented', [
      '-- Synthetic comment before the statement.',
      'CREATE TABLE note (id TEXT PRIMARY KEY)',
      '/* synthetic block comment */',
    ]);
    const commentsOnly = fixtureMigration(1, 'custom', ['-- Custom SQL migration file']);

    const run = applyMigrations(db, [commented, commentsOnly], noCopy);

    expect(run.appliedVersions).toEqual([0, 1]);
    expect(db.all('SELECT version FROM schema_migration ORDER BY version')).toEqual([
      { version: 0 },
      { version: 1 },
    ]);
  });
});

describe('runMigrations on a database with data', () => {
  it('copies the database first, then migrates every row along', () => {
    const db = track(openFileDatabase(join(directory, 'home.db')));
    applyMigrations(db, [createNote], noCopy);
    db.run("INSERT INTO note VALUES ('n1', 'first synthetic note')");
    const { copy, ranges } = copyInto(directory);

    const run = applyMigrations(db, fixtures, { clock, copyBeforeMigrating: copy });

    const snapshotPath = join(directory, `pre-migration-0-2-${APPLIED_AT}.db`);
    expect(run).toEqual({
      fromVersion: 0,
      toVersion: 2,
      appliedVersions: [1, 2],
      snapshotPath,
      database: db,
    });
    expect(ranges).toEqual([{ fromVersion: 0, toVersion: 2 }]);
    expect(existsSync(`${snapshotPath}${PARTIAL_SUFFIX}`)).toBe(false);
    const snapshot = track(openFileDatabase(snapshotPath));
    expect(snapshot.all('SELECT version FROM schema_migration')).toEqual([{ version: 0 }]);
    expect(snapshot.all('SELECT * FROM note')).toEqual([
      { id: 'n1', body: 'first synthetic note' },
    ]);
    expect(db.all('SELECT * FROM note')).toEqual([
      { id: 'n1', body: 'first synthetic note', pinned: 1 },
    ]);
  });

  it('migrates a staged backup copy without a copy (ADR-0012, R5)', () => {
    const db = databaseWithNotes();

    const run = applyMigrations(db, fixtures, noCopy);

    expect(run).toMatchObject({ appliedVersions: [1, 2], snapshotPath: null });
  });

  it('stops exactly after targetVersion, and a later run goes on from there', () => {
    const db = track(openFileDatabase(join(directory, 'home.db')));
    const { copy, ranges } = copyInto(directory);
    const options = { clock, copyBeforeMigrating: copy };

    // Below the highest version the schema is not the one repositories expect: no database.
    expect(applyMigrations(db, fixtures, { ...options, targetVersion: 1 })).toMatchObject({
      toVersion: 1,
      appliedVersions: [0, 1],
      database: null,
    });
    expect(db.all("SELECT name FROM pragma_table_info('note')")).toEqual([
      { name: 'id' },
      { name: 'body' },
    ]);

    const rest = applyMigrations(db, fixtures, options);
    expect(rest).toMatchObject({ appliedVersions: [2] });
    expect(rest.database).toBe(db);
    expect(ranges).toEqual([{ fromVersion: 1, toVersion: 2 }]);
    expect(applyMigrations(db, fixtures, { ...options, targetVersion: 2 }).database).toBe(db);
  });

  it('does nothing on a second run: no write, no copy', () => {
    const db = databaseWithNotes();
    applyMigrations(db, fixtures, noCopy);
    const before = contents(db);
    const changesBefore = totalChanges(db);
    const { copy, ranges } = copyInto(directory);

    const run = applyMigrations(db, fixtures, { clock, copyBeforeMigrating: copy });

    expect(run).toEqual({
      fromVersion: 2,
      toVersion: 2,
      appliedVersions: [],
      snapshotPath: null,
      database: db,
    });
    expect(run.database).toBe(db);
    expect(ranges).toEqual([]);
    expect(contents(db)).toEqual(before);
    expect(totalChanges(db)).toBe(changesBefore);
  });
});

describe('runMigrations when it must not migrate', () => {
  it('reports a database newer than the app with both versions and changes nothing', () => {
    const db = databaseWithNotes();
    applyMigrations(db, fixtures, noCopy);
    const before = contents(db);
    const changesBefore = totalChanges(db);
    const { copy, ranges } = copyInto(directory);

    const error = runError(() =>
      applyMigrations(db, [createNote, createTag], { clock, copyBeforeMigrating: copy }),
    );

    expect(error.detail).toEqual({
      code: 'database-newer-than-app',
      databaseVersion: 2,
      appVersion: 1,
    });
    expect(ranges).toEqual([]);
    expect(contents(db)).toEqual(before);
    expect(totalChanges(db)).toBe(changesBefore);
  });

  it('reports a changed migration as a history mismatch and changes nothing', () => {
    const db = databaseWithNotes();
    const before = contents(db);
    const changed = fixtureMigration(0, 'note', ['CREATE TABLE note (id TEXT PRIMARY KEY)']);

    const error = runError(() => applyMigrations(db, [changed, createTag], noCopy));

    expect(error.detail).toEqual({
      code: 'migration-history-mismatch',
      reason: 'checksum',
      version: 0,
    });
    expect(contents(db)).toEqual(before);
  });

  it('reports tables without a history and changes nothing', () => {
    const db = openMemory();
    db.run('CREATE TABLE note (id TEXT PRIMARY KEY)');
    const before = contents(db);

    const error = runError(() => applyMigrations(db, fixtures, noCopy));

    expect(error.detail).toEqual({
      code: 'migration-history-mismatch',
      reason: 'tables-without-history',
    });
    expect(contents(db)).toEqual(before);
  });

  it('runs no migration when the copy fails', () => {
    const db = track(openFileDatabase(join(directory, 'home.db')));
    applyMigrations(db, [createNote], noCopy);
    db.run("INSERT INTO note VALUES ('n1', 'first synthetic note')");
    const before = contents(db);
    const { copy } = copyInto(directory);
    writeFileSync(copyPath(2), 'synthetic old copy');

    const error = runError(() =>
      applyMigrations(db, fixtures, { clock, copyBeforeMigrating: copy }),
    );

    expect(error.detail).toEqual({ code: 'snapshot-failed', reason: 'target-exists' });
    expect(contents(db)).toEqual(before);
    expect(readFileSync(copyPath(2), 'utf8')).toBe('synthetic old copy');
  });

  it('reports an unreadable database before it writes anything', () => {
    const db = openMemory();
    const readError = new Error('synthetic read error');
    const failingRead = new Proxy(db, {
      get: (target, property, receiver) =>
        property === 'all'
          ? () => {
              throw readError;
            }
          : Reflect.get(target, property, receiver),
    });

    const error = runError(() => applyMigrations(failingRead, fixtures, noCopy));

    expect(error.detail).toEqual(
      migrationFailed({
        step: 'read-history',
        version: null,
        statementIndex: null,
        reason: 'error',
      }),
    );
    expect(error.cause).toBe(readError);
  });

  it('rejects a targetVersion that is not bundled before it reads the database', () => {
    expect(() => applyMigrations(openMemory(), fixtures, { ...noCopy, targetVersion: 3 })).toThrow(
      RangeError,
    );
  });
});

describe('runMigrations rolls back', () => {
  // Acceptance criterion 1: whichever statement fails, schema and rows stay as they were.
  const migrationSteps = [
    'ALTER TABLE note ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0',
    "UPDATE note SET body = 'changed'",
    'CREATE INDEX note_body ON note (body)',
  ];
  it.each([0, 1, 2, 3])('every change when statement %i of a migration fails', (failingIndex) => {
    const db = databaseWithNotes();
    const before = contents(db);
    const statements = [
      ...migrationSteps.slice(0, failingIndex),
      FAILING_STATEMENT,
      ...migrationSteps.slice(failingIndex),
    ];
    const failing = fixtureMigration(2, 'failing', statements);

    const error = runError(() => applyMigrations(db, [createNote, createTag, failing], noCopy));

    expect(error.detail).toEqual(
      migrationFailed({
        step: 'statement',
        version: 2,
        statementIndex: failingIndex,
        reason: 'error',
      }),
    );
    expect(error.cause).toMatchObject({ cause: { code: 'SQLITE_ERROR' } });
    expect(contents(db)).toEqual(before);
    expect(db.$client.inTransaction).toBe(false);
  });

  it('the migrations before the failing one too, on an empty database', () => {
    const db = openMemory();
    const failing = fixtureMigration(2, 'failing', [FAILING_STATEMENT]);

    const error = runError(() => applyMigrations(db, [createNote, createTag, failing], noCopy));

    expect(error.detail).toMatchObject({ step: 'statement', version: 2 });
    expect(db.all('SELECT name FROM sqlite_schema')).toEqual([]);
  });

  // Acceptance criterion 4, immediate: the statement itself fails.
  it('a statement that breaks a foreign key', () => {
    const db = databaseWithNotes();
    const before = contents(db);
    const orphan = fixtureMigration(2, 'orphan', ["INSERT INTO tag VALUES ('t1', 'no-such-note')"]);

    const error = runError(() => applyMigrations(db, [createNote, createTag, orphan], noCopy));

    expect(error.detail).toEqual(
      migrationFailed({ step: 'statement', version: 2, statementIndex: 0, reason: 'error' }),
    );
    expect(error.cause).toMatchObject({ cause: { code: 'SQLITE_CONSTRAINT_FOREIGNKEY' } });
    expect(contents(db)).toEqual(before);
  });

  // Acceptance criterion 4, deferred: PRAGMA defer_foreign_keys lets the statement pass, and
  // PRAGMA foreign_key_check catches it before the COMMIT.
  it('a deferred foreign key violation, found by the foreign key check', () => {
    const db = databaseWithNotes();
    const before = contents(db);
    const orphans = fixtureMigration(2, 'orphans', [
      'PRAGMA defer_foreign_keys = ON',
      "INSERT INTO tag VALUES ('t1', 'no-such-note'), ('t2', 'no-such-note')",
    ]);

    const error = runError(() => applyMigrations(db, [createNote, createTag, orphans], noCopy));

    expect(error.detail).toEqual(
      migrationFailed({
        step: 'foreign-key-check',
        version: 2,
        statementIndex: null,
        reason: 'foreign-key-violation',
        violations: 2,
      }),
    );
    expect('cause' in error).toBe(false);
    expect(contents(db)).toEqual(before);
    expect(db.get('PRAGMA defer_foreign_keys')).toEqual({ defer_foreign_keys: 0 });
  });

  it('when the history row cannot be inserted', () => {
    const db = databaseWithNotes();
    const before = contents(db);
    const clash = fixtureMigration(1, 'clash', [
      "INSERT INTO schema_migration VALUES (1, 'clash', 'synthetic', 0)",
    ]);

    const error = runError(() => applyMigrations(db, [createNote, clash], noCopy));

    expect(error.detail).toEqual(
      migrationFailed({
        step: 'record-history',
        version: 1,
        statementIndex: null,
        reason: 'error',
      }),
    );
    expect(contents(db)).toEqual(before);
  });

  it('when storage runs out, with the bytes needed: once the size without a copy', () => {
    const db = databaseWithNotes();
    const before = contents(db);
    const pageSize = db.get<{ page_size: number }>('PRAGMA page_size').page_size;
    const pageCount = db.get<{ page_count: number }>('PRAGMA page_count').page_count;
    // The database may not grow, so the migration's insert runs out of storage like a full disk.
    db.run(`PRAGMA max_page_count = ${pageCount}`);
    const grow = fixtureMigration(1, 'grow', [
      'CREATE TABLE filler (body TEXT)',
      'INSERT INTO filler SELECT zeroblob(100000) FROM (SELECT 1 UNION ALL SELECT 2)',
    ]);

    const error = runError(() => applyMigrations(db, [createNote, grow], noCopy));

    expect(error.detail).toMatchObject({
      code: 'migration-failed',
      version: 1,
      reason: 'storage-full',
      bytesNeeded: pageSize * pageCount,
    });
    expect(error.cause).toMatchObject({ cause: { code: 'SQLITE_FULL' } });
    expect(contents(db)).toEqual(before);
  });

  it('when the COMMIT fails', () => {
    const db = databaseWithNotes();
    const before = contents(db);
    const commitError = new Error('synthetic commit error');

    const error = runError(() =>
      applyMigrations(failingOn(db, 'COMMIT', commitError), fixtures, noCopy),
    );

    expect(error.detail).toEqual(
      migrationFailed({ step: 'commit', version: 2, statementIndex: null, reason: 'error' }),
    );
    expect(error.cause).toBe(commitError);
    expect(contents(db)).toEqual(before);
  });

  it('and keeps the first error when the ROLLBACK fails too', () => {
    const db = databaseWithNotes();
    const rollbackError = new Error('synthetic: cannot rollback - no transaction is active');
    const failing = fixtureMigration(1, 'failing', [FAILING_STATEMENT]);

    const error = runError(() =>
      applyMigrations(failingOn(db, 'ROLLBACK', rollbackError), [createNote, failing], noCopy),
    );

    expect(error.detail).toMatchObject({ step: 'statement', version: 1, reason: 'error' });
    expect(error.cause).toMatchObject({ cause: { code: 'SQLITE_ERROR' } });
    expect(error.cleanupError).toBe(rollbackError);
    db.run('ROLLBACK');
  });
});

// Acceptance criterion 1 on the storage the app uses: a WAL file with synchronous FULL, read back on
// a new connection, so the rollback is shown on disk, not only in the connection's cache.
describe('runMigrations rolls back on a WAL file, as a new connection sees it', () => {
  /** Runs `migration` on version 0 with a copy first, closes the file and reopens it. */
  function failAndReopen(
    migration: Migration,
    limitGrowth: boolean,
  ): { error: DatabaseError; before: unknown; bytesNeeded: number; reopened: TestDatabase } {
    const db = fileDatabaseWithNotes();
    expect(db.get('PRAGMA journal_mode')).toEqual({ journal_mode: 'wal' });
    expect(db.get('PRAGMA synchronous')).toEqual({ synchronous: 2 });
    const before = contents(db);
    const size = sizeInBytes(db);
    // The database may not grow, so the migration runs out of storage like on a full disk.
    if (limitGrowth) {
      const { page_count: pageCount } = db.get<{ page_count: number }>('PRAGMA page_count');
      db.run(`PRAGMA max_page_count = ${pageCount}`);
    }
    const { copy } = copyInto(directory);

    const error = runError(() =>
      applyMigrations(db, [createNote, migration], { clock, copyBeforeMigrating: copy }),
    );
    db.$client.close();
    const reopened = track(openFileDatabase(databasePath()));

    return { error, before, bytesNeeded: 2 * size, reopened };
  }

  function expectUnchanged(reopened: TestDatabase, before: unknown): void {
    expect(contents(reopened)).toEqual(before);
    expect(reopened.all('SELECT version FROM schema_migration')).toEqual([{ version: 0 }]);
    expect(existsSync(`${copyPath(1)}${PARTIAL_SUFFIX}`)).toBe(false);
    // The ROLLBACK succeeded, so the runner removed its copy (founder decision on #80).
    expect(existsSync(copyPath(1))).toBe(false);
  }

  it('after a failing statement', () => {
    const failing = fixtureMigration(1, 'failing', [
      "UPDATE note SET body = 'changed'",
      FAILING_STATEMENT,
    ]);

    const { error, before, reopened } = failAndReopen(failing, false);

    expect(error.detail).toEqual(
      migrationFailed({ step: 'statement', version: 1, statementIndex: 1, reason: 'error' }),
    );
    expect('cleanupError' in error).toBe(false);
    expectUnchanged(reopened, before);
  });

  it('after SQLITE_FULL, reporting room for the copy and the migration', () => {
    const grow = fixtureMigration(1, 'grow', [
      "UPDATE note SET body = 'changed'",
      'CREATE TABLE filler (body TEXT)',
      'INSERT INTO filler SELECT zeroblob(100000) FROM (SELECT 1 UNION ALL SELECT 2)',
    ]);

    const { error, before, bytesNeeded, reopened } = failAndReopen(grow, true);

    expect(error.detail).toMatchObject({
      code: 'migration-failed',
      step: 'statement',
      version: 1,
      reason: 'storage-full',
      bytesNeeded,
    });
    expect(error.detail).not.toHaveProperty('snapshotPath');
    expect(error.detail).not.toHaveProperty('snapshotKept');
    expect(error.cause).toMatchObject({ cause: { code: 'SQLITE_FULL' } });
    expect('cleanupError' in error).toBe(false);
    expectUnchanged(reopened, before);
  });
});

describe('runMigrations and the copy of a failed run', () => {
  const failing = fixtureMigration(1, 'failing', [FAILING_STATEMENT]);

  it('removes the copy when BEGIN fails, and asks room for the copy and the migration', () => {
    const db = fileDatabaseWithNotes();
    const bytesNeeded = 2 * sizeInBytes(db);
    const { copy } = copyInto(directory);

    const error = runError(() =>
      applyMigrations(failingOn(db, 'BEGIN IMMEDIATE', storageFullError()), [createNote, failing], {
        clock,
        copyBeforeMigrating: copy,
      }),
    );

    expect(error.detail).toEqual(
      migrationFailed({
        step: 'begin',
        version: null,
        statementIndex: null,
        reason: 'storage-full',
        bytesNeeded,
      }),
    );
    expect(existsSync(copyPath(1))).toBe(false);
  });

  it('keeps the copy and names it when the ROLLBACK fails', () => {
    const db = fileDatabaseWithNotes();
    const rollbackError = new Error('synthetic rollback error');
    const { copy } = copyInto(directory);

    const error = runError(() =>
      applyMigrations(failingOn(db, 'ROLLBACK', rollbackError), [createNote, failing], {
        clock,
        copyBeforeMigrating: copy,
      }),
    );
    db.run('ROLLBACK');

    expect(error.detail).toEqual({
      ...migrationFailed({ step: 'statement', version: 1, statementIndex: 0, reason: 'error' }),
      snapshotPath: copyPath(1),
      snapshotKept: 'rollback-failed',
    });
    expect(error.cause).toMatchObject({ cause: { code: 'SQLITE_ERROR' } });
    expect(error.cleanupError).toBe(rollbackError);
    expect(existsSync(copyPath(1))).toBe(true);
    const snapshot = track(openFileDatabase(copyPath(1)));
    expect(snapshot.all('SELECT version FROM schema_migration')).toEqual([{ version: 0 }]);
  });

  it('keeps the copy and names it when removing it fails', () => {
    const db = fileDatabaseWithNotes();
    const removeError = new Error('synthetic remove error');
    const { copy } = copyInto(directory, {
      ...nodeSnapshotFiles,
      remove: () => {
        throw removeError;
      },
    });

    const error = runError(() =>
      applyMigrations(db, [createNote, failing], { clock, copyBeforeMigrating: copy }),
    );

    expect(error.detail).toEqual({
      ...migrationFailed({ step: 'statement', version: 1, statementIndex: 0, reason: 'error' }),
      snapshotPath: copyPath(1),
      snapshotKept: 'remove-failed',
    });
    expect(error.cause).toMatchObject({ cause: { code: 'SQLITE_ERROR' } });
    expect(error.cleanupError).toBe(removeError);
    expect(existsSync(copyPath(1))).toBe(true);
  });

  // In WAL mode a COMMIT that throws may still be replayed by WAL recovery after a crash, so the
  // database is not provably unchanged even after a successful ROLLBACK (founder decision (A)).
  it('keeps the copy and names it when the COMMIT fails, even after a successful ROLLBACK', () => {
    const db = fileDatabaseWithNotes();
    const bytesNeeded = 2 * sizeInBytes(db);
    const { copy } = copyInto(directory);

    const error = runError(() =>
      applyMigrations(failingOn(db, 'COMMIT', storageFullError()), [createNote, createTag], {
        clock,
        copyBeforeMigrating: copy,
      }),
    );

    expect(error.detail).toEqual({
      ...migrationFailed({
        step: 'commit',
        version: 1,
        statementIndex: null,
        reason: 'storage-full',
        bytesNeeded,
      }),
      snapshotPath: copyPath(1),
      snapshotKept: 'commit-uncertain',
    });
    expect('cleanupError' in error).toBe(false);
    expect(db.$client.inTransaction).toBe(false);
    expect(existsSync(copyPath(1))).toBe(true);
    const snapshot = track(openFileDatabase(copyPath(1)));
    expect(snapshot.all('SELECT version FROM schema_migration')).toEqual([{ version: 0 }]);
  });

  it('reports a failed COMMIT as uncertain also when the ROLLBACK fails after it', () => {
    const db = fileDatabaseWithNotes();
    const commitError = new Error('synthetic commit error');
    const rollbackError = new Error('synthetic rollback error');
    const { copy } = copyInto(directory);
    const failingTwice = failingOn(failingOn(db, 'COMMIT', commitError), 'ROLLBACK', rollbackError);

    const error = runError(() =>
      applyMigrations(failingTwice, [createNote, createTag], { clock, copyBeforeMigrating: copy }),
    );
    db.run('ROLLBACK');

    expect(error.detail).toMatchObject({
      step: 'commit',
      snapshotPath: copyPath(1),
      snapshotKept: 'commit-uncertain',
    });
    expect(error.cause).toBe(commitError);
    expect(error.cleanupError).toBe(rollbackError);
    expect(existsSync(copyPath(1))).toBe(true);
  });

  it('takes no copy of a database without history, and asks room for the migration only', () => {
    const db = track(openFileDatabase(databasePath()));
    const size = sizeInBytes(db);
    expect(size).toBeGreaterThan(0);
    const { copy, ranges } = copyInto(directory);

    const error = runError(() =>
      applyMigrations(failingOn(db, 'BEGIN IMMEDIATE', storageFullError()), fixtures, {
        clock,
        copyBeforeMigrating: copy,
      }),
    );

    expect(error.detail).toEqual(
      migrationFailed({
        step: 'begin',
        version: null,
        statementIndex: null,
        reason: 'storage-full',
        bytesNeeded: size,
      }),
    );
    expect(ranges).toEqual([]);
  });

  it('asks room for the copy and the migration when the copy runs out of storage', () => {
    const db = fileDatabaseWithNotes();
    const before = contents(db);
    const bytesNeeded = 2 * sizeInBytes(db);
    const { copy } = copyInto(directory, {
      ...nodeSnapshotFiles,
      rename: () => {
        throw storageFullError();
      },
    });

    const error = runError(() =>
      applyMigrations(db, [createNote, failing], { clock, copyBeforeMigrating: copy }),
    );

    expect(error.detail).toEqual({ code: 'snapshot-failed', reason: 'storage-full', bytesNeeded });
    expect(contents(db)).toEqual(before);
  });

  it('reports a failing pathFor as snapshot-failed and runs no migration', () => {
    const db = fileDatabaseWithNotes();
    const before = contents(db);
    const pathError = new Error('synthetic pathFor error');
    const copy: CopyBeforeMigrating = {
      kind: 'vacuum-into',
      files: nodeSnapshotFiles,
      pathFor: () => {
        throw pathError;
      },
    };

    const error = runError(() =>
      applyMigrations(db, [createNote, failing], { clock, copyBeforeMigrating: copy }),
    );

    expect(error.detail).toEqual({ code: 'snapshot-failed', reason: 'error' });
    expect(error.cause).toBe(pathError);
    expect(JSON.parse(JSON.stringify(error))).toEqual({
      name: 'DatabaseError',
      detail: error.detail,
    });
    expect(contents(db)).toEqual(before);
  });
});

describe('runMigrations inside a transaction of the caller', () => {
  it("fails at BEGIN and leaves the caller's transaction and its writes alone", () => {
    const db = databaseWithNotes();
    db.run('BEGIN');
    db.run("INSERT INTO note VALUES ('n3', 'uncommitted synthetic note')");

    const error = runError(() => applyMigrations(db, fixtures, noCopy));

    expect(error.detail).toEqual(
      migrationFailed({ step: 'begin', version: null, statementIndex: null, reason: 'error' }),
    );
    expect(db.$client.inTransaction).toBe(true);
    expect(db.get("SELECT id FROM note WHERE id = 'n3'")).toEqual({ id: 'n3' });
    db.run('ROLLBACK');
  });
});

describe('runMigrations with the bundled migrations', () => {
  // ADR-0012 §12: schema objects use only innocuous functions, because staged backup copies are
  // migrated with trusted_schema OFF (R5).
  it('applies every bundled migration with trusted_schema OFF and cell_size_check ON', () => {
    const db = track(
      openFileDatabase(join(directory, 'staged.db'), (client) => {
        client.pragma('trusted_schema = OFF');
        client.pragma('cell_size_check = ON');
      }),
    );

    const run = runMigrations(db, noCopy);

    expect(run.appliedVersions).toEqual(bundledMigrations.map(({ version }) => version));
    expect(db.get('PRAGMA trusted_schema')).toEqual({ trusted_schema: 0 });
    expect(db.get('PRAGMA cell_size_check')).toEqual({ cell_size_check: 1 });
    expect(runMigrations(db, noCopy).appliedVersions).toEqual([]);
  });

  // Shows that the test above can fail: a function that is not innocuous is refused in a CHECK.
  it('refuses a schema object with an unsafe function under trusted_schema OFF', () => {
    const db = track(
      openFileDatabase(join(directory, 'staged.db'), (client) => {
        client.pragma('trusted_schema = OFF');
        client.function('synthetic_unsafe', (value: unknown) => value);
      }),
    );
    const unsafe = fixtureMigration(0, 'unsafe', [
      'CREATE TABLE note (id TEXT PRIMARY KEY CHECK (synthetic_unsafe(id) IS NOT NULL))',
    ]);

    const error = runError(() => applyMigrations(db, [unsafe], noCopy));

    expect(error.detail).toMatchObject({ step: 'statement', version: 0, statementIndex: 0 });
    expect(error.cause).toMatchObject({
      cause: { message: 'unsafe use of synthetic_unsafe()' },
    });
  });
});
