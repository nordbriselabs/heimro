import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DatabaseError } from '../database/errors';
import { openFileDatabase, type TestDatabase } from '../testing/file-database';
import { nodeSnapshotFiles } from '../testing/node-snapshot-files';
import { PARTIAL_SUFFIX, writeSnapshot, type SnapshotFiles } from './snapshot';

const SIZE = 8192;

let directory: string;
let db: TestDatabase;
let copyPath: string;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'home-core-snapshot-'));
  db = openFileDatabase(join(directory, 'home.db'));
  db.run('CREATE TABLE note (id TEXT PRIMARY KEY, body TEXT NOT NULL)');
  db.run("INSERT INTO note VALUES ('n1', 'synthetic note')");
  copyPath = join(directory, 'pre-migration-0-1-1795107600000.db');
});

afterEach(() => {
  db.$client.close();
  rmSync(directory, { recursive: true, force: true });
});

/** `nodeSnapshotFiles` with some operations replaced. */
const filesWith = (overrides: Partial<SnapshotFiles>): SnapshotFiles => ({
  ...nodeSnapshotFiles,
  ...overrides,
});

/** The `DatabaseError` that `write` throws; fails the test on anything else. */
function snapshotError(write: () => void): DatabaseError {
  try {
    write();
  } catch (error) {
    if (error instanceof DatabaseError) return error;
    throw error;
  }
  throw new Error('expected a DatabaseError');
}

const readNotes = (path: string): unknown => {
  const copy = openFileDatabase(path);
  try {
    return copy.all('SELECT * FROM note');
  } finally {
    copy.$client.close();
  }
};

describe('writeSnapshot', () => {
  it('writes a consistent copy under the final name and leaves no partial file', () => {
    writeSnapshot(db, { path: copyPath, files: nodeSnapshotFiles, bytesNeeded: SIZE });

    expect(existsSync(`${copyPath}${PARTIAL_SUFFIX}`)).toBe(false);
    expect(readNotes(copyPath)).toEqual([{ id: 'n1', body: 'synthetic note' }]);
  });

  it('removes a partial file left over from a crash, then writes the copy', () => {
    writeFileSync(`${copyPath}${PARTIAL_SUFFIX}`, 'synthetic half-written copy');

    writeSnapshot(db, { path: copyPath, files: nodeSnapshotFiles, bytesNeeded: SIZE });

    expect(readNotes(copyPath)).toEqual([{ id: 'n1', body: 'synthetic note' }]);
    expect(existsSync(`${copyPath}${PARTIAL_SUFFIX}`)).toBe(false);
  });

  it('never overwrites an existing copy', () => {
    writeFileSync(copyPath, 'synthetic earlier copy');

    const error = snapshotError(() =>
      writeSnapshot(db, { path: copyPath, files: nodeSnapshotFiles, bytesNeeded: SIZE }),
    );

    expect(error.detail).toEqual({ code: 'snapshot-failed', reason: 'target-exists' });
    expect(readFileSync(copyPath, 'utf8')).toBe('synthetic earlier copy');
    expect(existsSync(`${copyPath}${PARTIAL_SUFFIX}`)).toBe(false);
  });

  // VACUUM INTO must run outside a transaction; SQLite refuses it before writing a byte.
  it('reports a failing VACUUM INTO with the driver error as cause', () => {
    db.run('BEGIN');

    const error = snapshotError(() =>
      writeSnapshot(db, { path: copyPath, files: nodeSnapshotFiles, bytesNeeded: SIZE }),
    );

    expect(error.detail).toEqual({ code: 'snapshot-failed', reason: 'error' });
    expect(error.cause).toMatchObject({ cause: { code: 'SQLITE_ERROR' } });
    expect('cleanupError' in error).toBe(false);
    expect(existsSync(copyPath)).toBe(false);
    db.run('ROLLBACK');
  });

  it('reports storage-full with the bytes needed and removes the partial file', () => {
    const full = Object.assign(new Error('synthetic: database or disk is full'), {
      code: 'SQLITE_FULL',
    });
    const files = filesWith({
      rename: (from) => {
        expect(existsSync(from)).toBe(true);
        throw full;
      },
    });

    const error = snapshotError(() =>
      writeSnapshot(db, { path: copyPath, files, bytesNeeded: SIZE }),
    );

    expect(error.detail).toEqual({
      code: 'snapshot-failed',
      reason: 'storage-full',
      bytesNeeded: SIZE,
    });
    expect(error.cause).toBe(full);
    expect(existsSync(`${copyPath}${PARTIAL_SUFFIX}`)).toBe(false);
    expect(existsSync(copyPath)).toBe(false);
  });

  it('keeps the first error as cause when removing the partial file fails too', () => {
    const renameError = new Error('synthetic rename error');
    const removeError = new Error('synthetic remove error');
    const files = filesWith({
      rename: () => {
        throw renameError;
      },
      remove: () => {
        throw removeError;
      },
    });

    const error = snapshotError(() =>
      writeSnapshot(db, { path: copyPath, files, bytesNeeded: SIZE }),
    );

    expect(error.detail).toEqual({ code: 'snapshot-failed', reason: 'error' });
    expect(error.cause).toBe(renameError);
    expect(error.cleanupError).toBe(removeError);
  });

  it('reports a failing file system check before it copies anything', () => {
    const existsError = new Error('synthetic exists error');
    let calls = 0;
    const files = filesWith({
      exists: (path) => {
        calls += 1;
        if (calls === 1) throw existsError;
        return nodeSnapshotFiles.exists(path);
      },
    });

    const error = snapshotError(() =>
      writeSnapshot(db, { path: copyPath, files, bytesNeeded: SIZE }),
    );

    expect(error.detail).toEqual({ code: 'snapshot-failed', reason: 'error' });
    expect(error.cause).toBe(existsError);
    expect(existsSync(`${copyPath}${PARTIAL_SUFFIX}`)).toBe(false);
  });
});
