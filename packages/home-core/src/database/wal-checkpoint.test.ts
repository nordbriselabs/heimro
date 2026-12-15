/**
 * `checkpointWal` (ADR-0028 §2): `PRAGMA wal_checkpoint(TRUNCATE)` with a typed outcome. Real
 * SQLite through better-sqlite3 and the expo double, synthetic data only.
 */
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { sql, type SQLWrapper } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openExpoLikeDatabase } from '../testing/expo-like-database';
import { failingWhen, sqliteDriverError, sqlTextOf } from '../testing/failing-database';
import { openFileDatabase, type TestDatabase } from '../testing/file-database';
import { openInMemoryDatabase } from '../testing/in-memory-database';
import { setUpConnection } from './connection';
import { DatabaseError } from './errors';
import type { SyncDatabase } from './types';
import { checkpointWal } from './wal-checkpoint';

/** A page is 4096 bytes by default; this value spills into overflow pages. */
const LARGE_VALUE_BYTES = 12 * 1024;

// Synthetic markers, unlikely to occur in SQLite's own bytes.
const SHORT_MARKER = 'synthetic-marker-short-7f3a';
const LARGE_MARKER = 'synthetic-marker-large-9c1e';

let dir: string;
let path: string;
const open: { close(): void }[] = [];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'wal-checkpoint-'));
  path = join(dir, 'home.db');
});

afterEach(() => {
  for (const handle of open.splice(0)) handle.close();
  rmSync(dir, { recursive: true, force: true });
});

/** A file database set up like the app's, with `busy_timeout` 0 so a blocked test returns at once. */
function openLive() {
  const db = openFileDatabase(path, (client) => {
    client.pragma('busy_timeout = 0');
  });
  open.push(db.$client);
  return db;
}

const walBytes = (): number => statSync(`${path}-wal`).size;

function writeRows(db: TestDatabase, count: number): void {
  db.run(sql`CREATE TABLE IF NOT EXISTS item (id INTEGER PRIMARY KEY, value TEXT NOT NULL)`);
  for (let index = 0; index < count; index += 1) {
    db.run(sql`INSERT INTO item (value) VALUES (${`synthetic value ${index}`})`);
  }
}

/** The error `fn` throws; fails the test when it throws none. */
function thrownBy(fn: () => unknown): unknown {
  try {
    fn();
  } catch (error) {
    return error;
  }
  throw new Error('expected a throw');
}

function expectCheckpointFailed(error: unknown, cause: unknown): void {
  expect(error).toBeInstanceOf(DatabaseError);
  expect((error as DatabaseError).detail).toEqual({ code: 'checkpoint-failed' });
  expect((error as DatabaseError).cause).toBe(cause);
}

/** `db`, except that `all` of the checkpoint pragma returns `rows` instead of running it. */
function answeringCheckpointWith(db: SyncDatabase, rows: unknown): SyncDatabase {
  return new Proxy(db, {
    get: (target, property, receiver) =>
      property === 'all'
        ? (query: SQLWrapper | string): unknown =>
            sqlTextOf(query).includes('wal_checkpoint') ? rows : target.all(query)
        : Reflect.get(target, property, receiver),
  });
}

describe('checkpointWal', () => {
  it('returns truncated and leaves a write-ahead log of 0 bytes', () => {
    const db = openLive();
    writeRows(db, 50);
    expect(walBytes()).toBeGreaterThan(0);

    expect(checkpointWal(db)).toBe('truncated');
    expect(walBytes()).toBe(0);
    expect(db.all(sql`SELECT count(*) AS n FROM item`)).toEqual([{ n: 50 }]);
  });

  it('returns truncated on a log that is already empty', () => {
    const db = openLive();
    expect(checkpointWal(db)).toBe('truncated');
    expect(checkpointWal(db)).toBe('truncated');
  });

  it('returns blocked while a second connection holds a read, and keeps the log', () => {
    const db = openLive();
    writeRows(db, 10);
    const reader = new Database(path);
    open.push(reader);
    reader.exec('BEGIN');
    reader.prepare('SELECT count(*) FROM item').get();
    db.run(sql`INSERT INTO item (value) VALUES ('synthetic after read')`);
    const before = walBytes();

    expect(checkpointWal(db)).toBe('blocked');
    expect(walBytes()).toBe(before);

    reader.exec('COMMIT');
    expect(checkpointWal(db)).toBe('truncated');
    expect(walBytes()).toBe(0);
  });

  it('returns not-wal for an in-memory database', () => {
    const db = openInMemoryDatabase();
    open.push(db.$client);
    expect(checkpointWal(db)).toBe('not-wal');
  });

  it('returns truncated on the expo double and leaves no statement active', () => {
    const expo = openExpoLikeDatabase(path);
    open.push(expo);
    setUpConnection(expo.db);
    expo.db.run(sql`CREATE TABLE item (id INTEGER PRIMARY KEY, value TEXT NOT NULL)`);
    expo.db.run(sql`INSERT INTO item (value) VALUES ('synthetic')`);
    expect(walBytes()).toBeGreaterThan(0);

    expect(checkpointWal(expo.db)).toBe('truncated');
    expect(walBytes()).toBe(0);
    expect(expo.activeStatements()).toBe(0);
  });

  describe('throws checkpoint-failed with the cause kept, never blocked', () => {
    it('while a statement is still active on the same connection', () => {
      const db = openLive();
      writeRows(db, 3);
      const rows = db.$client.prepare('SELECT * FROM item').iterate();
      rows.next();
      let error: unknown;
      try {
        error = thrownBy(() => checkpointWal(db));
      } finally {
        rows.return?.();
      }

      // better-sqlite3 13 answers a read (`all`) of the pragma with `SQLITE_LOCKED` here; its
      // `TypeError` ("busy executing a query") comes for `run` and `pragma()`. Either is kept.
      expect(error).toBeInstanceOf(DatabaseError);
      expect((error as DatabaseError).detail).toEqual({ code: 'checkpoint-failed' });
      expect((error as { cause?: { code?: unknown } }).cause?.code).toBe('SQLITE_LOCKED');
    });

    it('with the TypeError of better-sqlite3 for a busy connection', () => {
      const busy = new TypeError('This database connection is busy executing a query');
      const db = failingWhen(openLive(), {
        matches: (text) => text.includes('wal_checkpoint'),
        error: busy,
      });
      expectCheckpointFailed(
        thrownBy(() => checkpointWal(db)),
        busy,
      );
    });

    it('inside a transaction that has read', () => {
      const db = openLive();
      writeRows(db, 3);
      db.run(sql`BEGIN`);
      db.all(sql`SELECT count(*) FROM item`);

      const error = thrownBy(() => checkpointWal(db));
      expect(error).toBeInstanceOf(DatabaseError);
      expect((error as DatabaseError).detail).toEqual({ code: 'checkpoint-failed' });
      expect((error as { cause?: { code?: unknown } }).cause?.code).toBe('SQLITE_LOCKED');
      db.run(sql`ROLLBACK`);
    });

    it('on an I/O error of the driver', () => {
      const ioError = sqliteDriverError('SQLITE_IOERR_WRITE');
      const db = failingWhen(openLive(), {
        matches: (text) => text.includes('wal_checkpoint'),
        error: ioError,
      });
      expectCheckpointFailed(
        thrownBy(() => checkpointWal(db)),
        ioError,
      );
    });

    it('on an error that is no SQLite error', () => {
      const plain = new Error('synthetic driver failure');
      const db = failingWhen(openLive(), {
        matches: (text) => text.includes('wal_checkpoint'),
        error: plain,
      });
      expectCheckpointFailed(
        thrownBy(() => checkpointWal(db)),
        plain,
      );
    });

    it('on a thrown value that is not an Error', () => {
      const db = failingWhen(openLive(), {
        matches: (text) => text.includes('wal_checkpoint'),
        error: 'synthetic string',
      });
      expectCheckpointFailed(
        thrownBy(() => checkpointWal(db)),
        'synthetic string',
      );
    });

    it.each([
      ['no row', []],
      ['not an array', null],
      ['a row that is null', [null]],
      ['a row without busy', [{ log: 0, checkpointed: 0 }]],
      ['busy as text', [{ busy: '0', log: 0, checkpointed: 0 }]],
      ['busy 2', [{ busy: 2, log: 0, checkpointed: 0 }]],
      ['log below -1', [{ busy: 0, log: -2, checkpointed: 0 }]],
      ['log not an integer', [{ busy: 0, log: 0.5, checkpointed: 0 }]],
      ['checkpointed missing', [{ busy: 0, log: 0 }]],
      ['log -1 with checkpointed 0', [{ busy: 0, log: -1, checkpointed: 0 }]],
      ['log 0 with checkpointed -1', [{ busy: 0, log: 0, checkpointed: -1 }]],
      ['checkpointed above log', [{ busy: 0, log: 1, checkpointed: 2 }]],
      ['blocked with log -1 and checkpointed 0', [{ busy: 1, log: -1, checkpointed: 0 }]],
      ['blocked with log 0 and checkpointed -1', [{ busy: 1, log: 0, checkpointed: -1 }]],
      ['blocked with checkpointed above log', [{ busy: 1, log: 1, checkpointed: 2 }]],
      [
        'two rows',
        [
          { busy: 0, log: 0, checkpointed: 0 },
          { busy: 0, log: 0, checkpointed: 0 },
        ],
      ],
    ])('for a result of the wrong shape: %s', (_name, rows) => {
      const db = answeringCheckpointWith(openLive(), rows);
      const error = thrownBy(() => checkpointWal(db));
      expect(error).toBeInstanceOf(DatabaseError);
      expect((error as DatabaseError).detail).toEqual({ code: 'checkpoint-failed' });
    });

    it('never serialises the cause', () => {
      const plain = new Error('synthetic secret value');
      const db = failingWhen(openLive(), {
        matches: (text) => text.includes('wal_checkpoint'),
        error: plain,
      });
      const error = thrownBy(() => checkpointWal(db));
      expect(JSON.stringify(error)).not.toContain('synthetic secret value');
      expect(Object.keys(error as object)).not.toContain('cause');
    });
  });

  it('accepts a blocked result that checkpointed only part of the log', () => {
    const db = answeringCheckpointWith(openLive(), [{ busy: 1, log: 5, checkpointed: 3 }]);
    expect(checkpointWal(db)).toBe('blocked');
  });

  it('returns blocked when another connection runs a checkpoint (busy 1 without counts)', () => {
    const db = answeringCheckpointWith(openLive(), [{ busy: 1, log: -1, checkpointed: -1 }]);
    expect(checkpointWal(db)).toBe('blocked');
  });
});

/** How often `marker` occurs in the bytes of the file at `filePath`. */
function occurrences(filePath: string, marker: string): number {
  const bytes = readFileSync(filePath);
  const needle = Buffer.from(marker, 'utf8');
  let count = 0;
  for (let at = bytes.indexOf(needle); at !== -1; at = bytes.indexOf(needle, at + 1)) count += 1;
  return count;
}

/** Writes the two marker rows, checkpoints them into `home.db`, deletes them and checkpoints again. */
function deleteMarkersAndCheckpoint(db: TestDatabase): void {
  db.run(sql`CREATE TABLE note (id INTEGER PRIMARY KEY, body TEXT NOT NULL)`);
  for (let index = 0; index < 20; index += 1) {
    db.run(sql`INSERT INTO note (body) VALUES (${`synthetic filler ${index}`})`);
  }
  db.run(sql`INSERT INTO note (id, body) VALUES (1000, ${SHORT_MARKER})`);
  const large = LARGE_MARKER + 'x'.repeat(LARGE_VALUE_BYTES) + LARGE_MARKER;
  db.run(sql`INSERT INTO note (id, body) VALUES (1001, ${large})`);
  expect(checkpointWal(db)).toBe('truncated');
  expect(occurrences(path, SHORT_MARKER)).toBeGreaterThan(0);
  expect(occurrences(path, LARGE_MARKER)).toBeGreaterThan(0);

  db.run(sql`DELETE FROM note WHERE id IN (1000, 1001)`);
  expect(checkpointWal(db)).toBe('truncated');
}

describe('checkpointWal with secure_delete (#49 criterion 2)', () => {
  it('leaves no byte of a deleted short or overflowing value in home.db or -wal', () => {
    // The connection setup turns secure_delete on (ADR-0028 §1); read it back to be sure.
    const db = openLive();
    expect(db.$client.pragma('secure_delete', { simple: true })).toBe(1);
    deleteMarkersAndCheckpoint(db);

    expect(walBytes()).toBe(0);
    for (const marker of [SHORT_MARKER, LARGE_MARKER]) {
      expect(occurrences(path, marker)).toBe(0);
      expect(occurrences(`${path}-wal`, marker)).toBe(0);
    }
  });

  it('control: without secure_delete the deleted values stay in home.db', () => {
    // Turned off after the connection setup, which turns it on (ADR-0028 §1).
    const db = openLive();
    db.$client.pragma('secure_delete = OFF');
    deleteMarkersAndCheckpoint(db);

    expect(occurrences(path, SHORT_MARKER) + occurrences(path, LARGE_MARKER)).toBeGreaterThan(0);
  });
});
