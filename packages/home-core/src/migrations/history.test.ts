import { describe, expect, it } from 'vitest';
import { DatabaseError, type DatabaseErrorDetail } from '../database/errors';
import { fixtureMigration } from '../testing/fixture-migrations';
import { openInMemoryDatabase } from '../testing/in-memory-database';
import {
  SCHEMA_MIGRATION_DDL,
  planMigrations,
  readDatabaseState,
  resolveTargetVersion,
  type DatabaseState,
} from './history';

const migrations = [
  fixtureMigration(0, 'note', ['CREATE TABLE note (id TEXT PRIMARY KEY)']),
  fixtureMigration(1, 'tag', ['CREATE TABLE tag (id TEXT PRIMARY KEY)']),
  fixtureMigration(2, 'label', ['CREATE TABLE label (id TEXT PRIMARY KEY)']),
];

/** A database with `versions` applied as the bundle has them. */
const stateWith = (versions: readonly number[], overrides: Partial<DatabaseState> = {}) => ({
  hasHistoryTable: true,
  history: versions.map((version) => ({ version, checksum: migrations[version]?.checksum })),
  otherSchemaObjects: versions.length,
  sizeInBytes: 8192,
  ...overrides,
});

const emptyState: DatabaseState = {
  hasHistoryTable: false,
  history: [],
  otherSchemaObjects: 0,
  sizeInBytes: 0,
};

/** The detail of the `DatabaseError` that `plan` throws; fails the test on anything else. */
function planError(plan: () => unknown): DatabaseErrorDetail {
  try {
    plan();
  } catch (error) {
    if (error instanceof DatabaseError) return error.detail;
    throw error;
  }
  throw new Error('expected a DatabaseError');
}

describe('resolveTargetVersion', () => {
  it('defaults to the highest version, or null without migrations', () => {
    expect(resolveTargetVersion(migrations, undefined)).toBe(2);
    expect(resolveTargetVersion([], undefined)).toBeNull();
  });

  it('accepts every bundled version', () => {
    expect([0, 1, 2].map((version) => resolveTargetVersion(migrations, version))).toEqual([
      0, 1, 2,
    ]);
  });

  it.each([-1, 3, 1.5, Number.NaN])('rejects %s as a caller mistake', (requested) => {
    expect(() => resolveTargetVersion(migrations, requested)).toThrow(RangeError);
  });

  it('rejects any target without migrations', () => {
    expect(() => resolveTargetVersion([], 0)).toThrow(RangeError);
  });
});

describe('planMigrations', () => {
  it('plans every migration for an empty database, with the history table', () => {
    expect(planMigrations(emptyState, migrations, 2)).toEqual({
      fromVersion: null,
      toVersion: 2,
      pending: migrations,
      createHistoryTable: true,
    });
  });

  it('plans only up to the target version', () => {
    const plan = planMigrations(emptyState, migrations, 1);

    expect(plan.pending.map(({ version }) => version)).toEqual([0, 1]);
    expect(plan.toVersion).toBe(1);
  });

  it('plans the migrations after the highest applied one', () => {
    const plan = planMigrations(stateWith([0]), migrations, 2);

    expect(plan).toMatchObject({ fromVersion: 0, toVersion: 2, createHistoryTable: false });
    expect(plan.pending.map(({ version }) => version)).toEqual([1, 2]);
  });

  it('plans nothing for an up-to-date database', () => {
    expect(planMigrations(stateWith([0, 1, 2]), migrations, 2)).toEqual({
      fromVersion: 2,
      toVersion: 2,
      pending: [],
      createHistoryTable: false,
    });
  });

  it('plans nothing without migrations and keeps an empty database without history', () => {
    expect(planMigrations(emptyState, [], null)).toMatchObject({ toVersion: null, pending: [] });
  });

  it('treats an empty history table on an empty database as fresh, without creating it again', () => {
    const plan = planMigrations({ ...emptyState, hasHistoryTable: true }, migrations, 2);

    expect(plan).toMatchObject({ fromVersion: null, createHistoryTable: false });
    expect(plan.pending).toHaveLength(3);
  });

  it('reports a database newer than the app with both versions', () => {
    expect(planError(() => planMigrations(stateWith([0, 1, 2, 3]), migrations, 2))).toEqual({
      code: 'database-newer-than-app',
      databaseVersion: 3,
      appVersion: 2,
    });
  });

  it('reports a database beyond the target version as newer', () => {
    expect(planError(() => planMigrations(stateWith([0, 1]), migrations, 0))).toEqual({
      code: 'database-newer-than-app',
      databaseVersion: 1,
      appVersion: 0,
    });
  });

  it('reports any history as newer when the app has no migrations', () => {
    expect(planError(() => planMigrations(stateWith([0]), [], null))).toEqual({
      code: 'database-newer-than-app',
      databaseVersion: 0,
      appVersion: null,
    });
  });

  it.each([
    { versions: [1, 2], missing: 0 },
    { versions: [0, 2], missing: 1 },
    { versions: [-1, 0], missing: 0 },
    { versions: [0, Number.NaN], missing: 1 },
  ])('reports a gap in $versions', ({ versions, missing }) => {
    const state = {
      ...stateWith([]),
      history: versions.map((version) => ({ version, checksum: migrations[0]?.checksum })),
    };

    expect(planError(() => planMigrations(state, migrations, 2))).toEqual({
      code: 'migration-history-mismatch',
      reason: 'gap',
      version: missing,
    });
  });

  it('reports an applied migration whose checksum differs, also when nothing is pending', () => {
    const state = stateWith([0, 1, 2]);
    const history = state.history.map((row) =>
      row.version === 1 ? { ...row, checksum: 'x' } : row,
    );
    const changed = { ...state, history };

    expect(planError(() => planMigrations(changed, migrations, 2))).toEqual({
      code: 'migration-history-mismatch',
      reason: 'checksum',
      version: 1,
    });
  });

  it('reports tables without a history', () => {
    const state = { ...emptyState, otherSchemaObjects: 1 };

    expect(planError(() => planMigrations(state, migrations, 2))).toEqual({
      code: 'migration-history-mismatch',
      reason: 'tables-without-history',
    });
  });
});

describe('readDatabaseState', () => {
  it('reads an empty database as fresh, with its size', () => {
    const db = openInMemoryDatabase();
    const pageSize = db.get<{ page_size: number }>('PRAGMA page_size').page_size;
    const pageCount = db.get<{ page_count: number }>('PRAGMA page_count').page_count;

    expect(readDatabaseState(db)).toEqual({
      hasHistoryTable: false,
      history: [],
      otherSchemaObjects: 0,
      sizeInBytes: pageSize * pageCount,
    });
    db.$client.close();
  });

  it('reads the history ordered by version and counts every other schema object', () => {
    const db = openInMemoryDatabase();
    db.run(SCHEMA_MIGRATION_DDL);
    db.run("INSERT INTO schema_migration VALUES (1, 'b', 'sum-1', 0), (0, 'a', 'sum-0', 0)");
    db.run('CREATE TABLE note (id TEXT PRIMARY KEY, body TEXT)');
    db.run('CREATE INDEX note_body ON note (body)');

    const state = readDatabaseState(db);

    expect(state.history).toEqual([
      { version: 0, checksum: 'sum-0' },
      { version: 1, checksum: 'sum-1' },
    ]);
    // The table and its index; `sqlite_autoindex_note_1` and the history table do not count.
    expect(state).toMatchObject({ hasHistoryTable: true, otherSchemaObjects: 2 });
    db.$client.close();
  });

  it('reads a version that is not a number as NaN, so it never matches', () => {
    const db = openInMemoryDatabase();
    db.run('CREATE TABLE schema_migration (version TEXT, checksum TEXT)');
    db.run("INSERT INTO schema_migration VALUES ('zero', 'sum')");

    expect(readDatabaseState(db).history).toEqual([{ version: Number.NaN, checksum: 'sum' }]);
    db.$client.close();
  });

  it('throws when SQLite returns no number', () => {
    const db = openInMemoryDatabase();
    db.run('CREATE TABLE schema_migration (version INTEGER PRIMARY KEY, checksum TEXT)');
    const noRows = new Proxy(db, {
      get: (target, property, receiver) =>
        property === 'all' ? () => [] : Reflect.get(target, property, receiver),
    });

    expect(() => readDatabaseState(noRows)).toThrow(TypeError);
    db.$client.close();
  });
});
