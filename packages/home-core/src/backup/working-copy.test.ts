import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import Database from 'better-sqlite3';
import { sql, type SQLWrapper } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { SqlitePrimaryCode } from '../database/driver-error';
import { DatabaseError, type DatabaseErrorDetail } from '../database/errors';
import type { SyncDatabase } from '../database/types';
import { runMigrations } from '../migrations/runner';
import { PARTIAL_SUFFIX } from '../migrations/snapshot';
import { TIMESTAMP_LIMIT } from '../schema/timestamp-columns';
import type { Clock } from '../sync';
import { vacuumIntoError } from '../testing/expo-like-database';
import {
  expoSqliteDriverError,
  failingWhen,
  sqliteDriverError,
  sqlTextOf,
} from '../testing/failing-database';
import { openFileDatabase, type TestDatabase } from '../testing/file-database';
import { nodeBackupFiles, recordingBackupFiles } from '../testing/node-backup-files';
import { databaseErrorOf } from '../testing/repository-test-kit';
import {
  fillVersionTwo,
  insertRawRow,
  quoted,
  VERSION_2_SEED_IDS,
} from '../testing/upgrade-fixtures';
import { findFilePathColumns, readReferencedFilePaths } from './file-paths';
import { isStoredFilePath } from './path-rule';
import {
  collectSnapshotFiles,
  InvalidPortResultError,
  STORAGE_RESERVE_BYTES,
  writeWorkingCopy,
  type BackupSnapshotFiles,
  type WorkingCopy,
} from './working-copy';

// B2 and B4 of ADR-0012 §3 with the failure mapping of ADR-0013 (#123). The live database is a WAL
// file with every table filled, the stored files sit in a folder of their own. Synthetic data only.

const NOW = Date.parse('2026-11-26T12:00:00.000Z');
const clock: Clock = { now: () => new Date(NOW) };
const noCopy = { clock, copyBeforeMigrating: { kind: 'none' } } as const;

/** The stored files that exist below `files/`, with their sizes; the seed references four more. */
const PRESENT_FILES: Readonly<Record<string, number>> = {
  'document/document-1.pdf': 300,
  'photo/photo-trashed.jpg': 2_000,
  'photo/photo-wall-1.jpg': 1_000,
};
const PRESENT_FILE_BYTES = 3_300;

/** Every path the seed references, sorted: the files of trashed rows count too. */
const REFERENCED_PATHS = [
  'document/document-1.pdf',
  'document/document-2.jpg',
  'photo/photo-property.jpg',
  'photo/photo-room.jpg',
  'photo/photo-trashed.jpg',
  'photo/photo-wall-1.jpg',
  'photo/photo-wall-2.jpg',
];

/** The copy ports `writeSnapshot` calls; B2 checks free storage before any of them writes. */
const WRITING_PORTS = new Set(['rename', 'remove']);

let directory: string;
let dataDir: string;
let filesDir: string;
let workDir: string;
let livePath: string;
let copyPath: string;
let live: TestDatabase;
let probes: number;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'home-core-working-copy-'));
  dataDir = join(directory, 'data');
  filesDir = join(dataDir, 'files');
  workDir = join(directory, 'backup-work');
  livePath = join(dataDir, 'home.db');
  copyPath = join(workDir, 'database.sqlite');
  mkdirSync(workDir);
  for (const [storedPath, size] of Object.entries(PRESENT_FILES)) {
    mkdirSync(dirname(join(filesDir, storedPath)), { recursive: true });
    writeFileSync(join(filesDir, storedPath), Buffer.alloc(size, 7));
  }
  live = openFileDatabase(livePath);
  fillEveryTable(live);
  probes = 0;
});

afterEach(() => {
  live.$client.close();
  rmSync(directory, { recursive: true, force: true });
});

/**
 * Fills every table of the bundled schema: the version-2 seed, then the tables of 0003. The seed
 * writes through raw SQL, so `{ kind: 'none' }` is enough here: nothing to keep a copy of.
 */
function fillEveryTable(db: TestDatabase): void {
  runMigrations(db, { ...noCopy, targetVersion: 2 });
  fillVersionTwo(db.$client);
  runMigrations(db, noCopy);
  const ids = VERSION_2_SEED_IDS;
  const sync = (id: string, deletedAt: number | null = null) => ({
    id,
    created_at: NOW,
    updated_at: NOW,
    deleted_at: deletedAt,
  });
  insertRawRow(db.$client, 'event', {
    ...sync('event-1'),
    property_id: ids.property,
    room_id: ids.room,
    title: 'Bad saniert',
    kind: 'renovation',
    started_on: '2027-03-01',
  });
  insertRawRow(db.$client, 'event_photo', {
    ...sync('event-photo-1', NOW),
    event_id: 'event-1',
    photo_id: ids.trashedPhoto,
  });
  insertRawRow(db.$client, 'event_material', {
    ...sync('event-material-1'),
    event_id: 'event-1',
    material_id: ids.material,
  });
  insertRawRow(db.$client, 'event_document', {
    ...sync('event-document-1'),
    event_id: 'event-1',
    document_id: ids.document,
  });
  insertRawRow(db.$client, 'setting', { ...sync('setting-1'), key: 'theme', value: '"dark"' });
}

const backupFiles = (overrides: Partial<BackupSnapshotFiles> = {}): BackupSnapshotFiles => ({
  ...nodeBackupFiles({ filesDir }),
  ...overrides,
});

/** `page_count × page_size` of `db`, as SQLite reports it. */
function databaseBytes(db: TestDatabase): number {
  const pageCount = Number(db.$client.pragma('page_count', { simple: true }));
  const pageSize = Number(db.$client.pragma('page_size', { simple: true }));
  return pageCount * pageSize;
}

/** B2 with the defaults of these tests. */
const writeCopy = (
  database: SyncDatabase = live,
  files: BackupSnapshotFiles = backupFiles(),
  copyClock: Clock = clock,
): WorkingCopy => writeWorkingCopy(database, { path: copyPath, clock: copyClock, files });

/** What `storedContents` reads. */
interface StoredContents {
  readonly rows: Readonly<Record<string, readonly Readonly<Record<string, unknown>>[]>>;
  readonly schema: readonly unknown[];
}

/** The rows of every table of the database at `path`, ordered by primary key, with their types. */
function storedContents(path: string): StoredContents {
  const client = new Database(path, { readonly: true });
  try {
    const tables = client
      .prepare("SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name")
      .pluck()
      .all() as string[];
    const rows: Record<string, Readonly<Record<string, unknown>>[]> = {};
    for (const table of tables) rows[table] = rowsByKey(client, table);
    const schema = client
      .prepare('SELECT type, name, tbl_name, sql FROM sqlite_schema ORDER BY type, name')
      .all();
    return { rows, schema };
  } finally {
    client.close();
  }
}

/**
 * Every row of `table` with the storage type of each value, by primary key: ADR-0011 point 6 lets
 * `VACUUM INTO` change implicit rowids, so rows are never compared by rowid. A table without one
 * (`sqlite_sequence`) is ordered by all its columns. Names come from the schema, quoted.
 */
function rowsByKey(client: Database.Database, table: string): Readonly<Record<string, unknown>>[] {
  const columns = client
    .prepare('SELECT name, pk FROM pragma_table_info(?) ORDER BY cid')
    .all(table) as { name: string; pk: number }[];
  const keys = columns.filter(({ pk }) => pk > 0).sort((a, b) => a.pk - b.pk);
  const order = (keys.length > 0 ? keys : columns).map(({ name }) => quoted(name)).join(', ');
  const types = columns
    .map(({ name }) => `typeof(${quoted(name)}) AS ${quoted(`typeof:${name}`)}`)
    .join(', ');
  return client
    .prepare(`SELECT *, ${types} FROM ${quoted(table)} ORDER BY ${order}`)
    .all() as Readonly<Record<string, unknown>>[];
}

/** Entries in `backup-work/`: neither the copy nor a partial file may be there after a failure. */
const workDirEntries = (): string[] => readdirSync(workDir);

/**
 * SQLite's shared-memory index of the WAL. Every reader updates its read marks, so its content can
 * change on a read; it holds no data and is rebuilt from the WAL when it is missing.
 */
const SHARED_MEMORY_INDEX = 'home.db-shm';

/**
 * Every entry below `folder` by relative path, with its size, or `folder` for a folder; without
 * `SHARED_MEMORY_INDEX`.
 */
function listingOf(folder: string): Record<string, number | 'folder'> {
  const listing: Record<string, number | 'folder'> = {};
  for (const entry of readdirSync(folder, { recursive: true, encoding: 'utf8' }).sort()) {
    if (entry === SHARED_MEMORY_INDEX) continue;
    const stats = lstatSync(join(folder, entry));
    listing[entry] = stats.isDirectory() ? 'folder' : stats.size;
  }
  return listing;
}

/** After a failure, the live connection is outside a transaction, reads, and can be copied. */
function expectLiveStillUsable(): void {
  expect(live.$client.inTransaction).toBe(false);
  expect(live.all(sql`SELECT count(*) AS count FROM property`)).toEqual([{ count: 2 }]);
  expect(vacuumIntoError(live, join(directory, `probe-${probes++}.db`))).toBeNull();
}

/** Matches the SQL text of a statement that starts with `prefix`. */
const startsWith =
  (prefix: string) =>
  (text: string): boolean =>
    text.startsWith(prefix);

/** The `snapshot-damaged` of B2: no table, column or count. */
const DAMAGED: DatabaseErrorDetail = {
  code: 'snapshot-damaged',
  check: 'snapshot',
  table: null,
  column: null,
  count: null,
};

const b2Error = (resultCode: SqlitePrimaryCode | null): DatabaseErrorDetail => ({
  code: 'snapshot-failed',
  step: 'B2',
  reason: 'error',
  resultCode,
});

const b2StorageFull = (bytesNeeded: number): DatabaseErrorDetail => ({
  code: 'snapshot-failed',
  step: 'B2',
  reason: 'storage-full',
  bytesNeeded,
});

describe('writeWorkingCopy (B2)', () => {
  it('copies every table, row and storage type of the live database, trash included (AC 2)', () => {
    const expectedBytes = databaseBytes(live) + PRESENT_FILE_BYTES + STORAGE_RESERVE_BYTES;

    const copy = writeCopy();

    expect(copy).toEqual({ path: copyPath, createdAt: NOW, bytesNeeded: expectedBytes });
    expect(Object.isFrozen(copy)).toBe(true);
    expect(workDirEntries()).toEqual(['database.sqlite']);
    const copied = storedContents(copyPath);
    expect(copied).toEqual(storedContents(livePath));
    // Not a comparison of empty tables: the seed filled each, the trash and every op included.
    for (const [table, tableRows] of Object.entries(copied.rows)) {
      expect(tableRows.length, table).toBeGreaterThan(0);
    }
    expect(copied.rows['photo']).toContainEqual(expect.objectContaining({ id: 'photo-trashed' }));
    expect(new Set(copied.rows['change_log']?.map((row) => row['op']))).toEqual(
      new Set(['insert', 'update', 'delete', 'purge']),
    );
    expectLiveStillUsable();
  });

  it('leaves the live file byte-identical, its WAL empty and data/ unchanged (AC 2)', () => {
    live.$client.pragma('wal_checkpoint(TRUNCATE)');
    const before = readFileSync(livePath);
    const dataBefore = listingOf(dataDir);
    expect(statSync(`${livePath}-wal`).size).toBe(0);
    expect(dataBefore).toMatchObject({
      'home.db': before.length,
      'home.db-wal': 0,
      'files/photo/photo-wall-1.jpg': 1_000,
    });

    writeCopy();

    expect(readFileSync(livePath).equals(before)).toBe(true);
    expect(statSync(`${livePath}-wal`).size).toBe(0);
    expect(listingOf(dataDir)).toEqual(dataBefore);
  });

  it('refuses too little storage: storage-full with bytes needed, nothing written (AC 1)', () => {
    live.$client.pragma('wal_checkpoint(TRUNCATE)');
    const before = readFileSync(livePath);
    const bytesNeeded = databaseBytes(live) + PRESENT_FILE_BYTES + STORAGE_RESERVE_BYTES;
    const { files, calls } = recordingBackupFiles(
      nodeBackupFiles({ filesDir, availableBytes: bytesNeeded - 1 }),
    );

    const error = databaseErrorOf(() => writeCopy(live, files));

    expect(error.detail).toEqual(b2StorageFull(bytesNeeded));
    expect('cause' in error).toBe(false);
    expect(workDirEntries()).toEqual([]);
    expect(calls.filter(({ port }) => WRITING_PORTS.has(port))).toEqual([]);
    expect(calls.at(-1)).toEqual({ port: 'availableBytes', args: [] });
    expect(readFileSync(livePath).equals(before)).toBe(true);
    expectLiveStillUsable();
  });

  it('writes the copy when exactly the bytes needed are free', () => {
    const bytesNeeded = databaseBytes(live) + PRESENT_FILE_BYTES + STORAGE_RESERVE_BYTES;

    const copy = writeCopy(live, nodeBackupFiles({ filesDir, availableBytes: bytesNeeded }));

    expect(copy.bytesNeeded).toBe(bytesNeeded);
    expect(existsSync(copyPath)).toBe(true);
  });

  it('counts only present files, and never hands a path that breaks the rule to the port', () => {
    // One invalid value names a present file; passed on, it would count that file twice.
    const setPath = live.$client.prepare('UPDATE photo SET file_path = ? WHERE id = ?');
    setPath.run('photo/../photo/photo-wall-1.jpg', 'photo-wall-2');
    setPath.run('Photo/photo-room.jpg', 'photo-room');
    const { files, calls } = recordingBackupFiles(backupFiles());

    const copy = writeCopy(live, files);

    const asked = calls.filter(({ port }) => port === 'storedFileSize').flatMap(({ args }) => args);
    expect(asked).toEqual(
      REFERENCED_PATHS.filter(
        (path) => path !== 'photo/photo-wall-2.jpg' && path !== 'photo/photo-room.jpg',
      ),
    );
    expect(asked.every(isStoredFilePath)).toBe(true);
    expect(copy.bytesNeeded).toBe(databaseBytes(live) + PRESENT_FILE_BYTES + STORAGE_RESERVE_BYTES);
  });

  it.each(['-wal', '-shm', '-journal'])(
    'refuses a stale %s file beside the copy with target-exists, before anything else',
    (suffix) => {
      writeFileSync(`${copyPath}${suffix}`, 'synthetic stale file');
      const { files, calls } = recordingBackupFiles(backupFiles());

      const error = databaseErrorOf(() => writeCopy(live, files));

      expect(error.detail).toEqual({
        code: 'snapshot-failed',
        step: 'B2',
        reason: 'target-exists',
      });
      expect(calls.every(({ port }) => port === 'exists')).toBe(true);
      expect(workDirEntries()).toEqual([`database.sqlite${suffix}`]);
      expectLiveStillUsable();
    },
  );

  it('never overwrites a file at the copy path: target-exists', () => {
    writeFileSync(copyPath, 'synthetic earlier copy');

    const error = databaseErrorOf(() => writeCopy());

    expect(error.detail).toEqual({ code: 'snapshot-failed', step: 'B2', reason: 'target-exists' });
    expect(readFileSync(copyPath, 'utf8')).toBe('synthetic earlier copy');
  });

  it('replaces a partial file left over from a crash', () => {
    writeFileSync(`${copyPath}${PARTIAL_SUFFIX}`, 'synthetic half-written copy');

    writeCopy();

    expect(workDirEntries()).toEqual(['database.sqlite']);
    expect(storedContents(copyPath)).toEqual(storedContents(livePath));
  });

  it('treats an estimate past the safe integers as storage-full, before asking for storage', () => {
    const { files, calls } = recordingBackupFiles(
      backupFiles({ storedFileSize: () => Number.MAX_SAFE_INTEGER }),
    );

    const error = databaseErrorOf(() => writeCopy(live, files));

    expect(error.detail).toEqual(b2StorageFull(Number.MAX_SAFE_INTEGER));
    expect(calls.some(({ port }) => port === 'availableBytes')).toBe(false);
    expect(workDirEntries()).toEqual([]);
  });

  it('reads the clock once, right before the copy, and keeps a time at the bound', () => {
    let readings = 0;
    const boundClock: Clock = {
      now: () => {
        readings += 1;
        expect(existsSync(`${copyPath}${PARTIAL_SUFFIX}`) || existsSync(copyPath)).toBe(false);
        return new Date(-TIMESTAMP_LIMIT);
      },
    };

    const copy = writeCopy(live, backupFiles(), boundClock);

    expect([readings, copy.createdAt]).toEqual([1, -TIMESTAMP_LIMIT]);
  });

  // ADR-0013 §8, #123: what SQLite reports while B2 reads or copies the live database.
  describe('maps a failure of the live database by its result code', () => {
    const VACUUM = startsWith('VACUUM INTO');
    const PAGE_COUNT = startsWith('PRAGMA page_count');
    const SCHEMA = (text: string) => text.includes('sqlite_schema');
    const PATH_VALUES = (text: string) => text.includes('GROUP BY');

    it.each<[string, (text: string) => boolean, unknown, DatabaseErrorDetail]>([
      ['SQLITE_CORRUPT from VACUUM INTO', VACUUM, sqliteDriverError('SQLITE_CORRUPT'), DAMAGED],
      [
        'SQLITE_CORRUPT_INDEX from VACUUM INTO',
        VACUUM,
        sqliteDriverError('SQLITE_CORRUPT_INDEX'),
        DAMAGED,
      ],
      ['SQLITE_NOTADB from VACUUM INTO', VACUUM, sqliteDriverError('SQLITE_NOTADB'), DAMAGED],
      ["expo's error code 11 from VACUUM INTO", VACUUM, expoSqliteDriverError(11), DAMAGED],
      [
        'SQLITE_CORRUPT from PRAGMA page_count',
        PAGE_COUNT,
        sqliteDriverError('SQLITE_CORRUPT'),
        DAMAGED,
      ],
      [
        'SQLITE_NOTADB from reading the schema',
        SCHEMA,
        sqliteDriverError('SQLITE_NOTADB'),
        DAMAGED,
      ],
      [
        'SQLITE_CORRUPT from reading the file paths',
        PATH_VALUES,
        sqliteDriverError('SQLITE_CORRUPT'),
        DAMAGED,
      ],
      [
        'SQLITE_IOERR_READ from VACUUM INTO',
        VACUUM,
        sqliteDriverError('SQLITE_IOERR_READ'),
        b2Error('SQLITE_IOERR'),
      ],
      [
        'SQLITE_IOERR from reading the file paths',
        PATH_VALUES,
        sqliteDriverError('SQLITE_IOERR'),
        b2Error('SQLITE_IOERR'),
      ],
      [
        'SQLITE_ERROR from VACUUM INTO',
        VACUUM,
        sqliteDriverError('SQLITE_ERROR'),
        b2Error('SQLITE_ERROR'),
      ],
      [
        'SQLITE_CONSTRAINT from VACUUM INTO',
        VACUUM,
        sqliteDriverError('SQLITE_CONSTRAINT'),
        b2Error('SQLITE_CONSTRAINT'),
      ],
      [
        'SQLITE_TOOBIG from VACUUM INTO',
        VACUUM,
        sqliteDriverError('SQLITE_TOOBIG'),
        b2Error('SQLITE_TOOBIG'),
      ],
      [
        'SQLITE_BUSY from PRAGMA page_count',
        PAGE_COUNT,
        sqliteDriverError('SQLITE_BUSY'),
        b2Error('SQLITE_BUSY'),
      ],
      ['an error without a code from VACUUM INTO', VACUUM, new Error('synthetic'), b2Error(null)],
      ['a TypeError from reading the schema', SCHEMA, new TypeError('synthetic'), b2Error(null)],
      [
        'SQLITE_FULL from PRAGMA page_count',
        PAGE_COUNT,
        sqliteDriverError('SQLITE_FULL'),
        b2StorageFull(STORAGE_RESERVE_BYTES),
      ],
    ])('%s', (_name, matches, failure, expected) => {
      const error = databaseErrorOf(() =>
        writeCopy(failingWhen(live, { matches, error: failure })),
      );

      expect(error.detail).toEqual(expected);
      expect(error.cause).toBe(failure);
      expect(JSON.stringify(error)).not.toContain('synthetic');
      expect(workDirEntries()).toEqual([]);
      expectLiveStillUsable();
    });

    it('reports SQLITE_FULL from the file paths with the database size and the reserve', () => {
      const failure = sqliteDriverError('SQLITE_FULL');

      const error = databaseErrorOf(() =>
        writeCopy(failingWhen(live, { matches: PATH_VALUES, error: failure })),
      );

      expect(error.detail).toEqual(b2StorageFull(databaseBytes(live) + STORAGE_RESERVE_BYTES));
      expectLiveStillUsable();
    });

    it('reports SQLITE_FULL mid-way through VACUUM INTO as storage-full, partial removed', () => {
      const failure = sqliteDriverError('SQLITE_FULL');
      const bytesNeeded = databaseBytes(live) + PRESENT_FILE_BYTES + STORAGE_RESERVE_BYTES;
      const failing = failingWhen(live, { matches: VACUUM, error: failure, afterRunning: true });
      const { files, calls } = recordingBackupFiles(backupFiles());

      const error = databaseErrorOf(() => writeCopy(failing, files));

      expect(error.detail).toEqual(b2StorageFull(bytesNeeded));
      expect(error.cause).toBe(failure);
      expect(calls).toContainEqual({ port: 'remove', args: [`${copyPath}${PARTIAL_SUFFIX}`] });
      expect(workDirEntries()).toEqual([]);
      expectLiveStillUsable();
    });

    it('keeps the error of removing the partial file apart, for damage too', () => {
      const failure = sqliteDriverError('SQLITE_CORRUPT');
      const removeError = new Error('synthetic remove error');
      const failing = failingWhen(live, { matches: VACUUM, error: failure, afterRunning: true });
      const files = backupFiles({
        remove: () => {
          throw removeError;
        },
      });

      const error = databaseErrorOf(() => writeCopy(failing, files));

      expect(error.detail).toEqual(DAMAGED);
      expect(error.cause).toBe(failure);
      expect(error.cleanupError).toBe(removeError);
    });

    it('reads the code through a DatabaseError the driver call threw', () => {
      const failure = new DatabaseError(
        { code: 'read-failed', entity: 'photo' },
        { cause: sqliteDriverError('SQLITE_NOTADB') },
      );

      const error = databaseErrorOf(() =>
        writeCopy(failingWhen(live, { matches: VACUUM, error: failure })),
      );

      expect(error.detail).toEqual(DAMAGED);
      expect(error.cause).toBe(failure);
    });

    // A reason no writeSnapshot reports today, built past the type on purpose.
    const unknownReason = {
      code: 'snapshot-failed',
      reason: 'timeout',
    } as unknown as DatabaseErrorDetail;

    it('maps a snapshot-failed of VACUUM INTO with an unknown reason by its causes', () => {
      const failure = new DatabaseError(unknownReason, {
        cause: sqliteDriverError('SQLITE_NOTADB'),
      });

      const error = databaseErrorOf(() =>
        writeCopy(failingWhen(live, { matches: VACUUM, error: failure })),
      );

      expect(error.detail).toEqual(DAMAGED);
      expect(error.cause).toBe(failure.cause);
    });

    it('maps an unknown reason without a cause to error, never to damage', () => {
      const failure = new DatabaseError(unknownReason);

      const error = databaseErrorOf(() =>
        writeCopy(failingWhen(live, { matches: VACUUM, error: failure })),
      );

      expect(error.detail).toEqual(b2Error(null));
      expect('cause' in error).toBe(false);
    });

    // SQLite itself refuses `VACUUM INTO` inside a transaction ("cannot VACUUM from within a
    // transaction"); Drizzle wraps the driver's error in a DrizzleError.
    it('reports a real SQLITE_ERROR in a transaction as error, through the DrizzleError', () => {
      live.run(sql`BEGIN`);

      const error = databaseErrorOf(() => writeCopy());

      expect(error.detail).toEqual(b2Error('SQLITE_ERROR'));
      expect(error.cause).toMatchObject({ cause: { code: 'SQLITE_ERROR' } });
      expect(workDirEntries()).toEqual([]);
      live.run(sql`ROLLBACK`);
      expectLiveStillUsable();
    });

    it('reports a database size that is no count as error', () => {
      const error = databaseErrorOf(() => writeCopy(answeringNoRow(live, PAGE_COUNT)));

      expect(error.detail).toEqual(b2Error(null));
      expect(error.cause).toBeInstanceOf(TypeError);
      expectLiveStillUsable();
    });
  });

  // ADR-0013 §2: a port is never the data, whatever it throws.
  describe('maps a failing port to error or storage-full, never to damage', () => {
    const corrupt = sqliteDriverError('SQLITE_CORRUPT');
    const throwing = (): never => {
      throw corrupt;
    };
    /** `exists`, throwing on its `call`-th call (1-based) only. */
    const existsThrowingOnCall = (call: number): BackupSnapshotFiles['exists'] => {
      let calls = 0;
      return (path) => {
        calls += 1;
        if (calls === call) throw corrupt;
        return nodeBackupFiles({ filesDir }).exists(path);
      };
    };

    it.each<[string, Partial<BackupSnapshotFiles>]>([
      ['exists, checking for stale sidecars', { exists: existsThrowingOnCall(1) }],
      ['storedFileSize', { storedFileSize: throwing }],
      ['availableBytes', { availableBytes: throwing }],
      ['exists, checking the copy path', { exists: existsThrowingOnCall(4) }],
      ['rename', { rename: throwing }],
    ])('%s', (_name, overrides) => {
      const error = databaseErrorOf(() => writeCopy(live, backupFiles(overrides)));

      expect(error.detail).toEqual(b2Error('SQLITE_CORRUPT'));
      expect(error.cause).toBe(corrupt);
      expect(workDirEntries()).toEqual([]);
      expectLiveStillUsable();
    });

    it('remove, of a stale partial file', () => {
      writeFileSync(`${copyPath}${PARTIAL_SUFFIX}`, 'synthetic half-written copy');

      const error = databaseErrorOf(() => writeCopy(live, backupFiles({ remove: throwing })));

      expect(error.detail).toEqual(b2Error('SQLITE_CORRUPT'));
      expect(error.cause).toBe(corrupt);
      expect(existsSync(copyPath)).toBe(false);
    });

    it('the clock', () => {
      const error = databaseErrorOf(() => writeCopy(live, backupFiles(), { now: throwing }));

      expect(error.detail).toEqual(b2Error('SQLITE_CORRUPT'));
      expect(error.cause).toBe(corrupt);
      expect(workDirEntries()).toEqual([]);
    });

    it('a DatabaseError a port threw, which writeSnapshot passes on as it is', () => {
      const portError = new DatabaseError({ code: 'read-failed', entity: 'photo' });
      const files = backupFiles({
        rename: () => {
          throw portError;
        },
      });

      const error = databaseErrorOf(() => writeCopy(live, files));

      expect(error.detail).toEqual(b2Error(null));
      expect(error.cause).toBe(portError);
      // writeSnapshot passes a DatabaseError on without removing its partial file; B9 deletes it.
      expect(workDirEntries()).toEqual([`database.sqlite${PARTIAL_SUFFIX}`]);
    });

    it('keeps the error of removing the partial file after a failed rename apart', () => {
      const removeError = new Error('synthetic remove error');
      const files = backupFiles({
        rename: throwing,
        remove: () => {
          throw removeError;
        },
      });

      const error = databaseErrorOf(() => writeCopy(live, files));

      expect(error.detail).toEqual(b2Error('SQLITE_CORRUPT'));
      expect(error.cause).toBe(corrupt);
      expect(error.cleanupError).toBe(removeError);
    });

    it('SQLITE_FULL from rename is storage-full with the estimate', () => {
      const full = sqliteDriverError('SQLITE_FULL');
      const files = backupFiles({
        rename: () => {
          throw full;
        },
      });

      const error = databaseErrorOf(() => writeCopy(live, files));

      expect(error.detail).toEqual(
        b2StorageFull(databaseBytes(live) + PRESENT_FILE_BYTES + STORAGE_RESERVE_BYTES),
      );
      expect(error.cause).toBe(full);
      expect(workDirEntries()).toEqual([]);
    });

    it('SQLITE_FULL from storedFileSize is storage-full with the part known by then', () => {
      const files = backupFiles({
        storedFileSize: () => {
          throw sqliteDriverError('SQLITE_FULL');
        },
      });

      const error = databaseErrorOf(() => writeCopy(live, files));

      expect(error.detail).toEqual(b2StorageFull(databaseBytes(live) + STORAGE_RESERVE_BYTES));
    });

    it('SQLITE_FULL from the stale sidecar check is storage-full with the reserve', () => {
      const files = backupFiles({
        exists: () => {
          throw sqliteDriverError('SQLITE_FULL');
        },
      });

      const error = databaseErrorOf(() => writeCopy(live, files));

      expect(error.detail).toEqual(b2StorageFull(STORAGE_RESERVE_BYTES));
    });
  });

  describe('refuses a port result outside its contract as error', () => {
    it.each<[string, Partial<BackupSnapshotFiles>]>([
      ['free storage NaN', { availableBytes: () => Number.NaN }],
      ['free storage -1', { availableBytes: () => -1 }],
      ['free storage 1.5', { availableBytes: () => 1.5 }],
      ['a file size -1', { storedFileSize: () => -1 }],
      ['a file size past the safe integers', { storedFileSize: () => 2 ** 53 }],
    ])('%s', (_name, overrides) => {
      const error = databaseErrorOf(() => writeCopy(live, backupFiles(overrides)));

      expect(error.detail).toEqual(b2Error(null));
      expect(error.cause).toBeInstanceOf(InvalidPortResultError);
      expect(workDirEntries()).toEqual([]);
    });

    it.each<[string, Clock]>([
      ['an invalid date', { now: () => new Date(Number.NaN) }],
      ['a time past TIMESTAMP_LIMIT', { now: () => dateReading(TIMESTAMP_LIMIT + 1) }],
      ['a time that is no integer', { now: () => dateReading(NOW + 0.5) }],
    ])('the clock returning %s', (_name, badClock) => {
      const error = databaseErrorOf(() => writeCopy(live, backupFiles(), badClock));

      expect(error.detail).toEqual(b2Error(null));
      expect(error.cause).toMatchObject({ code: 'invalidPortResult', port: 'clock' });
      expect(workDirEntries()).toEqual([]);
    });
  });
});

describe('collectSnapshotFiles (B4)', () => {
  /** B2's estimate, as B4 gets it with the copy. */
  const B2_ESTIMATE = 123_456_789;
  const copyAt = (path: string) => ({ path, bytesNeeded: B2_ESTIMATE });

  it('lists present files with their size and missing ones apart, sorted, each once (AC 3)', () => {
    mkdirSync(join(filesDir, 'photo', 'folder.jpg'));
    const paths = ['photo/photo-wall-1.jpg', 'photo/folder.jpg', ...REFERENCED_PATHS].reverse();

    const collected = collectSnapshotFiles(copyAt(copyPath), paths, backupFiles());

    expect(collected).toEqual({
      files: [
        { storedPath: 'document/document-1.pdf', size: 300 },
        { storedPath: 'photo/photo-trashed.jpg', size: 2_000 },
        { storedPath: 'photo/photo-wall-1.jpg', size: 1_000 },
      ],
      missingFiles: [
        'document/document-2.jpg',
        'photo/folder.jpg',
        'photo/photo-property.jpg',
        'photo/photo-room.jpg',
        'photo/photo-wall-2.jpg',
      ],
    });
    expect(Object.isFrozen(collected)).toBe(true);
    expect(Object.isFrozen(collected.files)).toBe(true);
    expect(Object.isFrozen(collected.files[0])).toBe(true);
    expect(Object.isFrozen(collected.missingFiles)).toBe(true);
  });

  it('collects the files the working copy references once its connection is closed', () => {
    const copy = writeCopy();
    const copyDb = openFileDatabase(copyPath);
    const { paths } = readReferencedFilePaths(copyDb, findFilePathColumns(copyDb));
    copyDb.$client.close();

    const collected = collectSnapshotFiles(copy, paths, backupFiles());

    expect(collected.files.map(({ storedPath }) => storedPath)).toEqual(
      Object.keys(PRESENT_FILES).sort(),
    );
    expect(collected.missingFiles).toHaveLength(REFERENCED_PATHS.length - 3);
  });

  it('refuses the working copy while a connection to it is open: not-closed (AC 4)', () => {
    const copy = writeCopy();
    // The connection setup switches the copy to WAL, as B3's does; from the first read on, SQLite
    // keeps a -wal file beside it until the connection closes.
    const copyDb = openFileDatabase(copyPath);
    try {
      expect(copyDb.all(sql`SELECT count(*) AS count FROM photo`)).toEqual([{ count: 5 }]);
      expect(existsSync(`${copyPath}-wal`)).toBe(true);
      const { files, calls } = recordingBackupFiles(backupFiles());

      const error = databaseErrorOf(() => collectSnapshotFiles(copy, REFERENCED_PATHS, files));

      expect(error.detail).toEqual({ code: 'snapshot-failed', step: 'B4', reason: 'not-closed' });
      expect(calls.some(({ port }) => port === 'storedFileSize')).toBe(false);
    } finally {
      copyDb.$client.close();
    }
  });

  it.each(['-wal', '-shm', '-journal'])('refuses a leftover %s file: not-closed', (suffix) => {
    writeFileSync(copyPath, 'synthetic copy');
    writeFileSync(`${copyPath}${suffix}`, 'synthetic leftover');

    const error = databaseErrorOf(() =>
      collectSnapshotFiles(copyAt(copyPath), REFERENCED_PATHS, backupFiles()),
    );

    expect(error.detail).toEqual({ code: 'snapshot-failed', step: 'B4', reason: 'not-closed' });
  });

  it('returns nothing for no referenced paths', () => {
    expect(collectSnapshotFiles(copyAt(copyPath), [], backupFiles())).toEqual({
      files: [],
      missingFiles: [],
    });
  });

  it.each<[string, Partial<BackupSnapshotFiles>, string | null]>([
    [
      'storedFileSize throws an error without a code',
      { storedFileSize: throwingError(new Error('synthetic')) },
      null,
    ],
    [
      'storedFileSize throws SQLITE_CORRUPT',
      { storedFileSize: throwingError(sqliteDriverError('SQLITE_CORRUPT')) },
      'SQLITE_CORRUPT',
    ],
    [
      'exists throws SQLITE_IOERR',
      { exists: throwingError(sqliteDriverError('SQLITE_IOERR')) },
      'SQLITE_IOERR',
    ],
  ])('reports a port failure as error, never as damage: %s', (_name, overrides, resultCode) => {
    const error = databaseErrorOf(() =>
      collectSnapshotFiles(copyAt(copyPath), REFERENCED_PATHS, backupFiles(overrides)),
    );

    expect(error.detail).toEqual({
      code: 'snapshot-failed',
      step: 'B4',
      reason: 'error',
      resultCode,
    });
    expect(JSON.stringify(error)).not.toContain('synthetic');
  });

  it("reports a port's SQLITE_FULL as storage-full with B2's estimate", () => {
    const full = sqliteDriverError('SQLITE_FULL');
    const files = backupFiles({ storedFileSize: throwingError(full) });

    const error = databaseErrorOf(() =>
      collectSnapshotFiles(copyAt(copyPath), REFERENCED_PATHS, files),
    );

    expect(error.detail).toEqual({
      code: 'snapshot-failed',
      step: 'B4',
      reason: 'storage-full',
      bytesNeeded: B2_ESTIMATE,
    });
    expect(error.cause).toBe(full);
  });

  it.each([-1, 1.5, Number.NaN, 2 ** 53])('refuses a file size of %s as error', (size) => {
    const files = backupFiles({ storedFileSize: () => size });

    const error = databaseErrorOf(() =>
      collectSnapshotFiles(copyAt(copyPath), REFERENCED_PATHS, files),
    );

    expect(error.detail).toEqual({
      code: 'snapshot-failed',
      step: 'B4',
      reason: 'error',
      resultCode: null,
    });
    expect(error.cause).toMatchObject({ code: 'invalidPortResult', port: 'storedFileSize' });
  });

  it('refuses a path that breaks the path rule before the port sees it', () => {
    const { files, calls } = recordingBackupFiles(backupFiles());

    const error = databaseErrorOf(() =>
      collectSnapshotFiles(copyAt(copyPath), ['../home.db'], files),
    );

    expect(error.detail).toEqual({
      code: 'snapshot-failed',
      step: 'B4',
      reason: 'error',
      resultCode: null,
    });
    expect(error.cause).toBeInstanceOf(RangeError);
    expect(calls.filter(({ port }) => port === 'storedFileSize')).toEqual([]);
  });
});

/**
 * A `Date` whose `getTime` returns `time`, which a real `Date` cannot hold: one past
 * `TIMESTAMP_LIMIT`, or a fraction of a millisecond. A fake clock could return it.
 */
function dateReading(time: number): Date {
  return new (class extends Date {
    override getTime(): number {
      return time;
    }
  })();
}

/** Answers of `exists` that are no boolean, as a broken adapter could give them. */
const NO_BOOLEANS: readonly (readonly [string, unknown])[] = [
  ['undefined', undefined],
  ['1', 1],
  ["'false'", 'false'],
  ['a promise', Promise.resolve(false)],
];

/** `exists` that gives `answer` on its `call`-th call (1-based), else asks the file system. */
function existsAnswering(call: number, answer: unknown): BackupSnapshotFiles['exists'] {
  let calls = 0;
  return (path) => {
    calls += 1;
    // Past the port's type on purpose: the adapter is the app's code.
    return calls === call ? (answer as boolean) : backupFiles().exists(path);
  };
}

describe.each(NO_BOOLEANS)('an answer %s of exists', (_name, answer) => {
  const refusedByExists = (error: DatabaseError) => {
    expect(error.cause).toBeInstanceOf(InvalidPortResultError);
    expect(error.cause).toMatchObject({ port: 'exists' });
  };

  // Calls 1 to 3 check the -wal, -shm and -journal file beside the copy.
  it('fails B2 as error when it checks for stale sidecar files', () => {
    const files = backupFiles({ exists: existsAnswering(1, answer) });

    const error = databaseErrorOf(() => writeCopy(live, files));

    expect(error.detail).toEqual(b2Error(null));
    refusedByExists(error);
    expect(workDirEntries()).toEqual([]);
  });

  // Call 4 is writeSnapshot's check of the copy path.
  it('fails B2 as error when it checks the copy path', () => {
    const files = backupFiles({ exists: existsAnswering(4, answer) });

    const error = databaseErrorOf(() => writeCopy(live, files));

    expect(error.detail).toEqual(b2Error(null));
    refusedByExists(error);
    expect(workDirEntries()).toEqual([]);
    expectLiveStillUsable();
  });

  it('fails B4 as error when it checks that the copy closed', () => {
    const files = backupFiles({ exists: existsAnswering(1, answer) });

    const error = databaseErrorOf(() => collectSnapshotFiles(writeCopy(), REFERENCED_PATHS, files));

    expect(error.detail).toEqual({
      code: 'snapshot-failed',
      step: 'B4',
      reason: 'error',
      resultCode: null,
    });
    refusedByExists(error);
  });
});

/** A port call that throws `error`. */
function throwingError(error: unknown): () => never {
  return () => {
    throw error;
  };
}

/**
 * `db`, except that `all` answers a statement that `matches` with no row, as a driver that lost
 * the value would. Everything else goes to `db`.
 */
function answeringNoRow<T extends SyncDatabase>(db: T, matches: (text: string) => boolean): T {
  const all = (query: SQLWrapper | string): unknown[] =>
    matches(sqlTextOf(query)) ? [] : db.all(query);
  return new Proxy(db, {
    get: (target, property, receiver) =>
      property === 'all' ? all : Reflect.get(target, property, receiver),
  });
}
