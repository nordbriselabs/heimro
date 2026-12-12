import { sql } from 'drizzle-orm';
import { sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { sqliteErrorCode } from '../database/driver-error';
import {
  expoSqliteDriverError,
  failingWhen,
  sqliteDriverError,
  sqlTextOf,
} from './failing-database';
import { openInMemoryDatabase, type InMemoryDatabase } from './in-memory-database';

// Synthetic data only.

const note = sqliteTable('note', { id: text('id').primaryKey(), body: text('body') });

let db: InMemoryDatabase;

beforeEach(() => {
  db = openInMemoryDatabase();
  db.run(sql`CREATE TABLE note (id TEXT PRIMARY KEY, body TEXT)`);
});

afterEach(() => {
  db.$client.close();
});

const notes = (): unknown => db.all(sql`SELECT id FROM note ORDER BY id`);

describe('sqlTextOf', () => {
  it('renders a sql template with ? for its values, and keeps SQL text as it is', () => {
    expect(sqlTextOf(sql`SELECT ${'a'} AS x`)).toBe('SELECT ? AS x');
    expect(sqlTextOf('PRAGMA page_count')).toBe('PRAGMA page_count');
  });
});

describe('failingWhen', () => {
  const failure = sqliteDriverError('SQLITE_CORRUPT');

  it('throws the error from run, all, get and values on a match, before SQLite runs it', () => {
    const failing = failingWhen(db, { matches: (text) => text.includes('note'), error: failure });

    expect(() => failing.run(sql`INSERT INTO note (id) VALUES (${'n1'})`)).toThrow(failure);
    expect(() => failing.all(sql`SELECT * FROM note`)).toThrow(failure);
    expect(() => failing.get('SELECT * FROM note')).toThrow(failure);
    expect(() => failing.values(sql`SELECT id FROM note`)).toThrow(failure);
    expect(notes()).toEqual([]);
  });

  it('runs a matching statement first with afterRunning, then throws', () => {
    const failing = failingWhen(db, {
      matches: (text) => text.startsWith('INSERT'),
      error: failure,
      afterRunning: true,
    });

    expect(() => failing.run(sql`INSERT INTO note (id) VALUES (${'n1'})`)).toThrow(failure);
    expect(() => failing.all(sql`INSERT INTO note (id) VALUES (${'n2'}) RETURNING id`)).toThrow(
      failure,
    );
    expect(() => failing.get(sql`INSERT INTO note (id) VALUES (${'n3'}) RETURNING id`)).toThrow(
      failure,
    );
    expect(() => failing.values(sql`INSERT INTO note (id) VALUES (${'n4'}) RETURNING id`)).toThrow(
      failure,
    );
    expect(notes()).toEqual([{ id: 'n1' }, { id: 'n2' }, { id: 'n3' }, { id: 'n4' }]);
  });

  it('passes every other statement and the query builder through to the database', () => {
    const failing = failingWhen(db, { matches: (text) => text.includes('DELETE'), error: failure });

    failing.run(sql`INSERT INTO note (id, body) VALUES (${'n1'}, ${'synthetic'})`);
    failing.insert(note).values({ id: 'n2', body: null }).run();

    expect(failing.all(sql`SELECT id FROM note ORDER BY id`)).toEqual([{ id: 'n1' }, { id: 'n2' }]);
    expect(failing.get(sql`SELECT body FROM note WHERE id = ${'n1'}`)).toEqual({
      body: 'synthetic',
    });
    expect(failing.values(sql`SELECT id FROM note ORDER BY id`)).toEqual([['n1'], ['n2']]);
    expect(failing.select().from(note).all()).toHaveLength(2);
    expect(failing.$client).toBe(db.$client);
  });
});

describe('synthetic driver errors', () => {
  it('read as the result codes they name, in either driver shape', () => {
    expect(sqliteErrorCode(sqliteDriverError('SQLITE_IOERR_READ'))).toBe('SQLITE_IOERR');
    expect(sqliteErrorCode(expoSqliteDriverError(26))).toBe('SQLITE_NOTADB');
    expect(expoSqliteDriverError(13)).toMatchObject({
      code: 'ERR_INTERNAL_SQLITE_ERROR',
      message: 'Error code 13: synthetic',
    });
  });
});
