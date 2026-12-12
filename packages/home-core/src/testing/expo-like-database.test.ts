import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { eq, sql } from 'drizzle-orm';
import { sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setUpConnection } from '../database/connection';
import type { SyncDatabase } from '../database/types';
import { openExpoLikeDatabase, vacuumIntoError, type ExpoLikeDatabase } from './expo-like-database';
import { openInMemoryDatabase, type InMemoryDatabase } from './in-memory-database';

/** A table of the tests only, so the builder calls have columns to map. Synthetic data only. */
const note = sqliteTable('note', { id: text('id').primaryKey(), body: text('body').notNull() });

const VACUUM_REFUSED = 'cannot VACUUM - SQL statements in progress';
const COMMIT_REFUSED = 'cannot commit transaction - SQL statements in progress';
const SQLITE_BUSY = 5;
const SQLITE_LOCKED = 6;

/** Creates `note` with two rows. */
function seed(db: SyncDatabase): void {
  db.run(sql`CREATE TABLE note (id TEXT PRIMARY KEY, body TEXT NOT NULL)`);
  db.run(sql`INSERT INTO note (id, body) VALUES ('a', 'first'), ('b', 'second')`);
}

/** What `run` throws; fails the test if it returns. */
function thrownBy(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error('expected a throw');
}

describe('openExpoLikeDatabase (#127)', () => {
  let directory: string;
  let opened: ExpoLikeDatabase[];
  let reference: InMemoryDatabase | undefined;
  let copies: number;

  /** A database file in the test's folder, through the stand-in. */
  const open = (): ExpoLikeDatabase => {
    const database = openExpoLikeDatabase(join(directory, 'home.db'));
    opened.push(database);
    return database;
  };

  /** What `VACUUM INTO` a new file throws: null unless a statement is active. */
  const copyError = (db: SyncDatabase): unknown =>
    vacuumIntoError(db, join(directory, `copy-${copies++}.db`));

  /** The rows of `note` as a second connection sees them: only what was committed. */
  const committedNotes = (): unknown[] => {
    const other = new DatabaseSync(join(directory, 'home.db'), { readOnly: true });
    try {
      return other.prepare('SELECT id FROM note ORDER BY id').all();
    } finally {
      other.close();
    }
  };

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'home-core-expo-like-'));
    opened = [];
    reference = undefined;
    copies = 0;
  });

  afterEach(() => {
    for (const database of opened) database.close();
    reference?.$client.close();
    rmSync(directory, { recursive: true, force: true });
  });

  describe('keeps a statement active where expo-sqlite does', () => {
    it('after db.get returned a row, so VACUUM INTO fails', () => {
      const { db, activeStatements } = open();
      seed(db);

      expect(db.get(sql`SELECT id FROM note ORDER BY id`)).toEqual({ id: 'a' });

      expect(activeStatements()).toBe(1);
      expect(copyError(db)).toMatchObject({ cause: { message: VACUUM_REFUSED } });
    });

    it('after db.run of a statement that returns a row', () => {
      const { db, activeStatements } = open();
      seed(db);

      db.run(sql`SELECT id FROM note`);

      expect(activeStatements()).toBe(1);
      expect(copyError(db)).toMatchObject({ cause: { message: VACUUM_REFUSED } });
    });

    it('fails COMMIT with SQLITE_BUSY while PRAGMA journal_mode = WAL is active', () => {
      const { db } = open();
      seed(db);
      expect(db.get(sql`PRAGMA journal_mode = WAL`)).toEqual({ journal_mode: 'wal' });
      db.run(sql`BEGIN IMMEDIATE`);
      db.run(sql`INSERT INTO note (id, body) VALUES ('c', 'third')`);

      const error = thrownBy(() => db.run(sql`COMMIT`));

      expect(error).toMatchObject({ cause: { errcode: SQLITE_BUSY, message: COMMIT_REFUSED } });
      db.run(sql`ROLLBACK`);
      expect(committedNotes()).toEqual([{ id: 'a' }, { id: 'b' }]);
    });

    it('fails DROP TABLE with SQLITE_LOCKED while a reader is active', () => {
      const { db } = open();
      seed(db);
      db.run(sql`CREATE TABLE scratch (value INTEGER)`);
      db.get(sql`SELECT id FROM note`);

      const error = thrownBy(() => db.run(sql`DROP TABLE scratch`));

      expect(error).toMatchObject({ cause: { errcode: SQLITE_LOCKED } });
    });
  });

  describe('reads to the end where expo-sqlite does, so VACUUM INTO runs', () => {
    it.each<[string, (db: SyncDatabase) => unknown]>([
      ['db.all', (db) => db.all(sql`SELECT id FROM note`)],
      ['db.values', (db) => db.values(sql`SELECT id FROM note`)],
      ["a builder's .all()", (db) => db.select().from(note).all()],
      ["a builder's .get()", (db) => db.select().from(note).get()],
      [
        "a builder's .returning().all()",
        (db) => db.insert(note).values({ id: 'c', body: 'third' }).returning().all(),
      ],
      ['db.get without a row', (db) => db.get(sql`SELECT id FROM note WHERE id = 'none'`)],
      ['db.run without a row', (db) => db.run(sql`UPDATE note SET body = 'new' WHERE id = 'a'`)],
    ])('%s', (_, read) => {
      const { db, activeStatements } = open();
      seed(db);

      read(db);

      expect(activeStatements()).toBe(0);
      expect(copyError(db)).toBeNull();
    });

    it('stops a statement whose step failed, as SQLite does', () => {
      const { db, activeStatements } = open();

      // The smallest 64-bit integer has no absolute value, so the first step fails.
      expect(() => db.get(sql`SELECT abs(-9223372036854775807 - 1) AS value`)).toThrow(
        'integer overflow',
      );

      expect(activeStatements()).toBe(0);
      expect(copyError(db)).toBeNull();
    });
  });

  it('opens with foreign keys off, as expo-sqlite does, until setUpConnection turns them on', () => {
    const { db } = open();
    expect(db.all(sql`PRAGMA foreign_keys`)).toEqual([{ foreign_keys: 0 }]);

    setUpConnection(db);

    expect(db.all(sql`PRAGMA foreign_keys`)).toEqual([{ foreign_keys: 1 }]);
  });

  it('reads an unknown double-quoted name as a string only with doubleQuotedStrings', () => {
    const strict = open().db;
    const lenient = openExpoLikeDatabase(':memory:', { doubleQuotedStrings: true });
    opened.push(lenient);

    expect(() => strict.all(sql`SELECT "nope" AS value`)).toThrow(/no such column/);
    expect(lenient.db.all(sql`SELECT "nope" AS value`)).toEqual([{ value: 'nope' }]);
  });

  it('returns rows and run results as better-sqlite3 does', () => {
    const expoLike = open().db;
    reference = openInMemoryDatabase();
    const results = (db: SyncDatabase) => {
      seed(db);
      return {
        get: db.get(sql`SELECT id, body FROM note ORDER BY id`),
        all: db.all(sql`SELECT id, body FROM note ORDER BY id`),
        values: db.values(sql`SELECT id, body FROM note ORDER BY id`),
        builderAll: db.select().from(note).orderBy(note.id).all(),
        builderGet: db.select().from(note).where(eq(note.id, 'b')).get(),
        run: db.run(sql`INSERT INTO note (id, body) VALUES ('c', 'third')`),
        returning: db.insert(note).values({ id: 'd', body: 'fourth' }).returning().all(),
      };
    };

    const expected = results(reference);

    expect(results(expoLike)).toEqual(expected);
    expect(expected.run).toEqual({ changes: 1, lastInsertRowid: 3 });
  });
});
