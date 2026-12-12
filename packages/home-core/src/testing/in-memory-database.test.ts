import type { BaseSQLiteDatabase } from 'drizzle-orm/sqlite-core';
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import { setUpConnection } from '../database/connection';
import { openInMemoryDatabase, type InMemoryDatabase } from './in-memory-database';

// The real setup, wrapped in a spy, so a test can see that the helper runs it.
vi.mock('../database/connection', async (importOriginal) => {
  const original = await importOriginal<typeof import('../database/connection')>();
  return { ...original, setUpConnection: vi.fn(original.setUpConnection) };
});

/** `RETURNING` needs 3.35.0, the minimum of ADR-0011 (point 5). */
const MINIMUM_SQLITE_VERSION = '3.35.0';

/**
 * `major.minor.patch` as one comparable number, the way SQLite builds `SQLITE_VERSION_NUMBER`
 * (major * 1,000,000 + minor * 1,000 + patch): 3.35.0 becomes 3035000.
 */
function versionNumber(version: string): number {
  const [major = 0, minor = 0, patch = 0] = version.split('.').map(Number);
  return major * 1_000_000 + minor * 1_000 + patch;
}

describe('openInMemoryDatabase', () => {
  let db: InMemoryDatabase;

  beforeEach(() => {
    db = openInMemoryDatabase();
  });

  afterEach(() => {
    db.$client.close();
  });

  it(`runs SQLite ${MINIMUM_SQLITE_VERSION} or newer`, () => {
    const { version } = db.get<{ version: string }>('SELECT sqlite_version() AS version');

    expect(versionNumber(version)).toBeGreaterThanOrEqual(versionNumber(MINIMUM_SQLITE_VERSION));
  });

  it('has FTS5', () => {
    db.run('CREATE VIRTUAL TABLE note_search USING fts5(body)');
    db.run(
      "INSERT INTO note_search (body) VALUES ('Feuchter Fleck hinter dem Schrank'), ('Steckdose locker')",
    );

    const found = db.all("SELECT body FROM note_search WHERE note_search MATCH 'schrank'");

    expect(found).toEqual([{ body: 'Feuchter Fleck hinter dem Schrank' }]);
  });

  // In memory, this build's defaults already equal the setup's values (foreign keys 1,
  // synchronous 2, journal `memory`), so only the call shows that the helper runs the setup.
  it('runs the connection setup', () => {
    const setUp = vi.mocked(setUpConnection);
    setUp.mockClear();
    const fresh = openInMemoryDatabase();

    try {
      expect(setUp).toHaveBeenCalledOnce();
      expect(setUp.mock.lastCall?.[0]).toBe(fresh);
    } finally {
      fresh.$client.close();
    }
  });

  // better-sqlite3's build turns foreign keys on by itself, so this checks the result, not the
  // pragma. `src/database/connection.test.ts` starts with them off to test the setup.
  it('has foreign keys on', () => {
    expect(db.get('PRAGMA foreign_keys')).toEqual({ foreign_keys: 1 });
  });

  it('rejects a row whose parent does not exist', () => {
    db.run('CREATE TABLE parent (id TEXT PRIMARY KEY)');
    db.run(
      'CREATE TABLE child (id TEXT PRIMARY KEY, parent_id TEXT NOT NULL REFERENCES parent (id))',
    );

    // Only `run()` on raw SQL (`db.run`, `tx.run`) wraps the driver's error in a `DrizzleError`,
    // with the SQLite code in `cause.code`. The query builder (`db.insert(…).run()`, also inside
    // `db.transaction`) and `all`/`get` throw better-sqlite3's `SqliteError` itself (`code`).
    expect(() => db.run("INSERT INTO child (id, parent_id) VALUES ('c1', 'missing')")).toThrow(
      expect.objectContaining({
        cause: expect.objectContaining({ code: 'SQLITE_CONSTRAINT_FOREIGNKEY' }),
      }),
    );
    expect(db.all('SELECT id FROM child')).toEqual([]);
  });

  it('opens a separate, empty database on every call', () => {
    db.run('CREATE TABLE only_in_first (id TEXT PRIMARY KEY)');
    const second = openInMemoryDatabase();

    try {
      expect(second.all('SELECT name FROM sqlite_schema')).toEqual([]);
    } finally {
      second.$client.close();
    }
  });

  // Checked by `pnpm typecheck` (tsconfig.test.json), not at runtime: home-core is typed against
  // Drizzle's synchronous SQLite database, which the app's Expo database extends too (ADR-0011,
  // point 2). The test database must fit the same type.
  it('fits the synchronous Drizzle SQLite type', () => {
    expectTypeOf(db).toExtend<BaseSQLiteDatabase<'sync', unknown>>();
  });
});
