import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import Database from 'better-sqlite3';
import { DrizzleError, type SQLWrapper } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PragmaNotSetError } from '../database/connection';
import { DatabaseError, type DatabaseErrorDetail } from '../database/errors';
import type { SyncDatabase } from '../database/types';
import { APP_SCHEMA_VERSION } from '../migrations/bundle-version';
import { bundledMigrations } from '../migrations/bundle.generated';
import { applyMigrations, runMigrations } from '../migrations/runner';
import { createPhotoRepository } from '../repositories/photo-repository';
import { createPropertyRepository } from '../repositories/property-repository';
import { createFloorRepository } from '../repositories/floor-repository';
import { createRoomRepository } from '../repositories/room-repository';
import { createWallRepository } from '../repositories/wall-repository';
import { ensureDeviceId } from '../store/device-id';
import type { Clock } from '../sync';
import {
  nodeCheckCopies,
  timedOutCheckCopy,
  type NodeCheckCopies,
  type NodeCheckCopyOptions,
} from '../testing/check-copy';
import {
  expoSqliteDriverError,
  failingWhen,
  sqliteDriverError,
  sqlTextOf,
} from '../testing/failing-database';
import { openFileDatabase, type TestDatabase } from '../testing/file-database';
import { openInMemoryDatabase } from '../testing/in-memory-database';
import { fixtureMigration } from '../testing/fixture-migrations';
import { nodeBackupFiles } from '../testing/node-backup-files';
import { steppingClock, trashRow, valueOf } from '../testing/repository-test-kit';
import { openNodeScratchDatabase } from '../testing/scratch-database';
import { fillVersionTwo } from '../testing/upgrade-fixtures';
import {
  IncompleteCheckpointError,
  SharedCheckConnectionError,
  UnhardenedCheckCopyError,
  type CheckCopy,
} from './check-copy';
import { APPLICATION_ID_OFFSET, USER_VERSION_OFFSET } from './checks/header';
import { buildReferenceSchema, type OpenScratchDatabase } from './checks/reference-schema';
import { checkStoredValues } from './checks/stored-values';
import { UnresolvedTableNameError } from './file-paths';
import { checkBackupManifestCaps } from './manifest-writer';
import { restoreNumberOf, writeRestoreNumber } from './restore-number';
import { createBackupSnapshot, type BackupSnapshot } from './snapshot';
import {
  InvalidPortResultError,
  STORAGE_RESERVE_BYTES,
  type BackupSnapshotFiles,
} from './working-copy';

// B3 and `createBackupSnapshot` (ADR-0012 B2–B4, ADR-0013 §1–§5 and §8 "#124"; plan for #56,
// tests P5-1 to P5-10). The live database is a WAL file, the stored files sit in a folder of their
// own, and the copy is checked on better-sqlite3 and on the stand-in for expo-sqlite. Synthetic
// data only.

const NOW = Date.parse('2026-11-26T18:00:00.000Z');
const clock: Clock = { now: () => new Date(NOW) };
const noCopy = { clock, copyBeforeMigrating: { kind: 'none' } } as const;

/** A synthetic value no error data and no snapshot file may hold. */
const MARKER = 'synthetic-marker-5c1e';

/** The stored files that exist, with their sizes: an active photo, a trashed one, an orphan. */
const PRESENT_FILES: Readonly<Record<string, number>> = {
  'photo/a.jpg': 1_000,
  'photo/b.jpg': 2_000,
  'photo/orphan.jpg': 4_000,
};

/** The files `VALID_ROWS` references that exist; `document/r.pdf` is referenced but missing. */
const EXPECTED_FILES = [
  { storedPath: 'photo/a.jpg', size: 1_000 },
  { storedPath: 'photo/b.jpg', size: 2_000 },
];

/**
 * Valid rows at the app's schema: a hierarchy, an active and a trashed photo, a document whose
 * file is missing, a `change_log` entry and a `device_local` row. No row in a table with a JSON
 * column: R6 checks those against their schemas (ADR-0041 for the drawing columns, ADR-0043 for
 * `photo_alignment`), and `setting` has none yet, so R6 rejects every row there.
 */
const VALID_ROWS: readonly string[] = [
  `INSERT INTO property (id, name, created_at, updated_at) VALUES ('p1', 'Haus', 1, 1)`,
  `INSERT INTO floor (id, property_id, name, sort_order, created_at, updated_at)
    VALUES ('f1', 'p1', 'EG', 0, 1, 1)`,
  `INSERT INTO room (id, floor_id, name, sort_order, created_at, updated_at)
    VALUES ('r1', 'f1', 'Küche', 0, 1, 1)`,
  `INSERT INTO wall (id, room_id, name, width_cm, height_cm, created_at, updated_at)
    VALUES ('w1', 'r1', 'Nord', NULL, 250, 1, 1)`,
  `INSERT INTO photo (id, property_id, room_id, wall_id, file_path, width_px, height_px, stage,
      taken_at, created_at, updated_at, deleted_at)
    VALUES ('ph1', 'p1', 'r1', 'w1', 'photo/a.jpg', 4000, 3000, 'shell', 1, 1, 1, NULL),
      ('ph2', 'p1', 'r1', 'w1', 'photo/b.jpg', 4000, 3000, 'finished', 1, 1, 1, 2)`,
  `INSERT INTO document (id, property_id, title, amount_cents, file_path, file_type,
      created_at, updated_at)
    VALUES ('d1', 'p1', 'Rechnung', 12999, 'document/r.pdf', 'pdf', 1, 1)`,
  `INSERT INTO change_log (entity, entity_id, op, changed_at, device_id)
    VALUES ('property', 'p1', 'insert', 1, 'device-1')`,
  `INSERT INTO device_local (key, value) VALUES ('device_id', 'device-1')`,
];

let directory: string;
let filesDir: string;
let livePath: string;
let copyPath: string;
let live: TestDatabase;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'home-core-snapshot-'));
  filesDir = join(directory, 'data', 'files');
  livePath = join(directory, 'data', 'home.db');
  copyPath = join(directory, 'backup-work', 'database.sqlite');
  mkdirSync(dirname(copyPath), { recursive: true });
  for (const [storedPath, size] of Object.entries(PRESENT_FILES)) {
    mkdirSync(dirname(join(filesDir, storedPath)), { recursive: true });
    writeFileSync(join(filesDir, storedPath), Buffer.alloc(size, 7));
  }
  live = openFileDatabase(livePath);
});

afterEach(() => {
  live.$client.close();
  rmSync(directory, { recursive: true, force: true });
});

/** Migrates `live` to the app's schema and fills it with `VALID_ROWS`. */
function fillLatest(): void {
  runMigrations(live, noCopy);
  for (const statement of VALID_ROWS) live.$client.exec(statement);
}

/** Runs `statement` on `live` with foreign keys off, as only a damaged or crafted file holds. */
function writeUnchecked(statement: string): void {
  live.$client.pragma('foreign_keys = OFF');
  live.$client.exec(statement);
  live.$client.pragma('foreign_keys = ON');
}

/** What `snapshot` passes, each part replaceable. */
interface SnapshotSetup {
  readonly copies?: NodeCheckCopyOptions;
  readonly openCheckCopy?: (path: string) => Promise<unknown>;
  readonly openScratchDatabase?: OpenScratchDatabase;
  readonly files?: BackupSnapshotFiles;
  readonly database?: SyncDatabase;
}

/** `createBackupSnapshot` with the defaults of these tests, and the check copies it opened. */
function snapshot(setup: SnapshotSetup = {}) {
  const copies = nodeCheckCopies(setup.copies);
  const result = createBackupSnapshot(setup.database ?? live, {
    snapshotPath: copyPath,
    clock,
    files: setup.files ?? nodeBackupFiles({ filesDir }),
    openCheckCopy: (setup.openCheckCopy ?? copies.open) as typeof copies.open,
    openScratchDatabase: setup.openScratchDatabase ?? openNodeScratchDatabase,
  });
  return { result, copies };
}

/** The `DatabaseError` `promise` rejects with; fails the test if it resolves or rejects otherwise. */
async function rejectionOf(promise: Promise<unknown>): Promise<DatabaseError> {
  const error: unknown = await promise.then(
    () => new Error('expected a rejection'),
    (rejected: unknown) => rejected,
  );
  expect(error).toBeInstanceOf(DatabaseError);
  return error as DatabaseError;
}

/** The detail `createBackupSnapshot` rejects with for `setup`. */
async function failureOf(setup: SnapshotSetup = {}): Promise<DatabaseErrorDetail> {
  return (await rejectionOf(snapshot(setup).result)).detail;
}

/** `page_count × page_size` of `live` plus the present referenced files and the reserve: B2's. */
function bytesNeededOfLive(fileBytes: number): number {
  const pageCount = Number(live.$client.pragma('page_count', { simple: true }));
  const pageSize = Number(live.$client.pragma('page_size', { simple: true }));
  return pageCount * pageSize + fileBytes + STORAGE_RESERVE_BYTES;
}

/** How many rows each table of the database at `path` holds. */
function rowCounts(path: string): Record<string, number> {
  const client = new Database(path, { readonly: true });
  try {
    const tables = client
      .prepare("SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name")
      .pluck()
      .all() as string[];
    return Object.fromEntries(
      tables.map((table) => [
        table,
        client.prepare(`SELECT count(*) FROM "${table}"`).pluck().get() as number,
      ]),
    );
  } finally {
    client.close();
  }
}

/** True if `value` and every object inside it is frozen. */
function isDeeplyFrozen(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return true;
  return Object.isFrozen(value) && Object.values(value).every(isDeeplyFrozen);
}

/** `db`, recording the SQL text of every `run`, `all`, `get` and `values` in `statements`. */
function recordingStatements(db: SyncDatabase, statements: string[]): SyncDatabase {
  return failingWhen(db, {
    matches: (text) => {
      statements.push(text);
      return false;
    },
    error: null,
  });
}

/** `db`, except that `all` with a statement matching `matches` returns `rows`. */
function answeringWhen(
  db: SyncDatabase,
  matches: (sqlText: string) => boolean,
  rows: readonly unknown[],
): SyncDatabase {
  return new Proxy(db, {
    get: (target, property, receiver) => {
      if (property !== 'all') return Reflect.get(target, property, receiver);
      return (query: SQLWrapper | string): unknown =>
        matches(sqlTextOf(query)) ? rows : target.all(query);
    },
  });
}

/** A copy option whose database fails every statement matching `matches` with `error`. */
const failingCopy = (
  matches: (sqlText: string) => boolean,
  error: unknown,
  copies: NodeCheckCopyOptions = {},
): NodeCheckCopyOptions => ({ ...copies, wrap: (db) => failingWhen(db, { matches, error }) });

const isIntegrityCheck = (text: string): boolean => text.includes('integrity_check');
const isCheckpoint = (text: string): boolean => text.includes('wal_checkpoint');

describe('createBackupSnapshot at the app schema version (P5-1)', () => {
  it.each(['better-sqlite3', 'expo-like'] as const)(
    'checks a valid copy in full on %s, closes it, and lists its files',
    async (driver) => {
      fillLatest();
      const { result, copies } = snapshot({ copies: { driver } });
      const taken = await result;

      expect(taken).toEqual<BackupSnapshot>({
        databasePath: copyPath,
        createdAt: NOW,
        schemaVersion: APP_SCHEMA_VERSION,
        checks: 'full',
        files: EXPECTED_FILES,
        missingFiles: ['document/r.pdf'],
        liveDataSynced: true,
      });
      expect(isDeeplyFrozen(taken)).toBe(true);
      expect(copies.opened).toEqual([copyPath]);
      expect(copies.closes).toEqual([{ activeStatements: 0 }]);
      for (const suffix of ['-wal', '-shm', '-journal']) {
        expect(existsSync(`${copyPath}${suffix}`)).toBe(false);
      }
      // Every row, trashed ones and the record tables included.
      const counts = rowCounts(copyPath);
      expect(counts).toEqual(rowCounts(livePath));
      expect(counts).toMatchObject({
        photo: 2,
        change_log: 1,
        device_local: 1,
        schema_migration: APP_SCHEMA_VERSION + 1,
      });
      // The manifest writer takes the snapshot as it is.
      expect(
        checkBackupManifestCaps(taken, { id: 'wallory', version: '1.0.0' }, 10_000),
      ).toBeNull();
    },
  );

  it('passes on rows written through the repositories and their write helpers', async () => {
    runMigrations(live, noCopy);
    const ids = {
      property: '019a8f3c-5e2b-7d41-9c3a-000000000001',
      floor: '019a8f3c-5e2b-7d41-9c3a-000000000002',
      room: '019a8f3c-5e2b-7d41-9c3a-000000000003',
      wall: '019a8f3c-5e2b-7d41-9c3a-000000000004',
      photo: '019a8f3c-5e2b-7d41-9c3a-000000000005',
      trashed: '019a8f3c-5e2b-7d41-9c3a-000000000006',
    };
    const migrated = live as unknown as Parameters<typeof ensureDeviceId>[0];
    const context = {
      db: migrated,
      clock: steppingClock(),
      deviceId: ensureDeviceId(migrated, () => '019a8f3c-5e2b-7d41-9c3a-0000000000d1'),
    };
    valueOf(createPropertyRepository(context).create(ids.property, { name: 'Haus am See' }));
    valueOf(
      createFloorRepository(context).create(ids.floor, { propertyId: ids.property, name: 'EG' }),
    );
    valueOf(createRoomRepository(context).create(ids.room, { floorId: ids.floor, name: 'Bad' }));
    valueOf(createWallRepository(context).create(ids.wall, { roomId: ids.room, name: 'Nord' }));
    const photos = createPhotoRepository(context);
    for (const [id, filePath] of [
      [ids.photo, 'photo/a.jpg'],
      [ids.trashed, 'photo/b.jpg'],
    ] as const) {
      valueOf(
        photos.create(id, {
          propertyId: ids.property,
          roomId: ids.room,
          wallId: ids.wall,
          filePath,
          widthPx: 4000,
          heightPx: 3000,
          stage: 'shell',
          takenAt: NOW,
          note: 'Fliesen – grün',
        }),
      );
    }
    photos.setCoverPhoto(ids.property, ids.photo);
    trashRow(context, 'photo', ids.trashed);

    const reference = buildReferenceSchema(openNodeScratchDatabase, APP_SCHEMA_VERSION);
    expect(checkStoredValues(live, reference)).toBeNull();
    const taken = await snapshot().result;
    expect(taken.checks).toBe('full');
    expect(taken.files).toEqual(EXPECTED_FILES);
    expect(taken.missingFiles).toEqual([]);
  });
});

describe('query statistics (P5-2)', () => {
  it.each(['better-sqlite3', 'expo-like'] as const)(
    'drops sqlite_stat1 and sqlite_stat4 and leaves no sample of a deleted row on %s',
    async (driver) => {
      fillLatest();
      const deletedId = `${MARKER}-deleted-room`;
      live.$client.exec(`INSERT INTO room (id, floor_id, name, sort_order, created_at, updated_at)
        VALUES ('${deletedId}', 'f1', 'Abstellraum', 1, 1, 1)`);
      live.$client.exec('ANALYZE');
      // A hard delete only a test makes: the samples of `sqlite_stat4` still hold its id.
      live.$client.exec(`DELETE FROM room WHERE id = '${deletedId}'`);
      const statistics = live.$client
        .prepare("SELECT name FROM sqlite_schema WHERE name LIKE 'sqlite_stat%' ORDER BY name")
        .pluck()
        .all();
      expect(statistics).toEqual(['sqlite_stat1', 'sqlite_stat4']);
      const samplesWithMarker = live.$client
        .prepare('SELECT count(*) FROM sqlite_stat4 WHERE instr(sample, ?) > 0')
        .pluck()
        .get(Buffer.from(MARKER));
      expect(samplesWithMarker).toBeGreaterThan(0);

      const taken = await snapshot({ copies: { driver } }).result;

      expect(taken.checks).toBe('full');
      const client = new Database(copyPath, { readonly: true });
      const left = client
        .prepare("SELECT name FROM sqlite_schema WHERE name LIKE 'sqlite_stat%'")
        .all();
      client.close();
      expect(left).toEqual([]);
      expect(readFileSync(copyPath).includes(MARKER)).toBe(false);
    },
  );
});

describe('safe mode (P5-3)', () => {
  it.each(['better-sqlite3', 'expo-like'] as const)(
    'checks a copy at version 2 in reduced mode on %s and leaves the live database as it was',
    async (driver) => {
      runMigrations(live, { ...noCopy, targetVersion: 2 });
      fillVersionTwo(live.$client);
      const before = [readFileSync(livePath), readFileSync(`${livePath}-wal`)];

      const taken = await snapshot({ copies: { driver } }).result;

      expect(taken.checks).toBe('reduced');
      expect(taken.schemaVersion).toBe(2);
      expect(taken.files).toEqual([]);
      expect(taken.missingFiles).toEqual([
        'document/document-1.pdf',
        'document/document-2.jpg',
        'photo/photo-property.jpg',
        'photo/photo-room.jpg',
        'photo/photo-trashed.jpg',
        'photo/photo-wall-1.jpg',
        'photo/photo-wall-2.jpg',
      ]);
      expect([readFileSync(livePath), readFileSync(`${livePath}-wal`)]).toEqual(before);
    },
  );

  it('checks a newer schema in reduced mode and finds its new file path column', async () => {
    fillLatest();
    const newer = fixtureMigration(APP_SCHEMA_VERSION + 1, 'thumbnails', [
      'ALTER TABLE photo ADD COLUMN thumbnail_file_path text',
      "UPDATE photo SET thumbnail_file_path = 'photo/orphan.jpg' WHERE id = 'ph1'",
    ]);
    applyMigrations(live, [...bundledMigrations, newer], noCopy);

    const taken = await snapshot().result;

    expect(taken.checks).toBe('reduced');
    expect(taken.schemaVersion).toBe(APP_SCHEMA_VERSION + 1);
    expect(taken.files).toEqual([
      ...EXPECTED_FILES,
      { storedPath: 'photo/orphan.jpg', size: 4_000 },
    ]);
  });

  it('skips a virtual table whose module this build lacks', async () => {
    runMigrations(live, { ...noCopy, targetVersion: 2 });
    live.$client.exec('CREATE VIRTUAL TABLE note_search USING fts5(file_path)');
    live.$client.unsafeMode(true);
    live.$client.exec(`PRAGMA writable_schema = ON;
      UPDATE sqlite_schema SET sql = 'CREATE VIRTUAL TABLE note_search USING missing_module(file_path)'
        WHERE name = 'note_search';
      PRAGMA writable_schema = RESET;`);
    live.$client.unsafeMode(false);

    const taken = await snapshot().result;

    expect(taken.checks).toBe('reduced');
    expect(taken.files).toEqual([]);
  });

  it('is a history finding when the copy has no usable schema version', async () => {
    runMigrations(live, noCopy);
    live.$client.exec('DELETE FROM schema_migration');

    expect(await failureOf()).toEqual({
      code: 'snapshot-damaged',
      check: 'history',
      table: 'schema_migration',
      column: null,
      count: null,
    });
  });

  it('is a history finding when schema_migration has no version column', async () => {
    live.$client.exec('CREATE TABLE schema_migration (name text)');

    expect(await failureOf()).toMatchObject({ code: 'snapshot-damaged', check: 'history' });
  });

  it('is a history finding when schema_migration is a view, whatever version it computes', async () => {
    live.$client.exec(`CREATE VIEW schema_migration AS SELECT ${APP_SCHEMA_VERSION} AS version`);

    expect(await failureOf()).toEqual({
      code: 'snapshot-damaged',
      check: 'history',
      table: 'schema_migration',
      column: null,
      count: null,
    });
  });
});

describe('damage a check finds (P5-4, P5-5)', () => {
  const brokenForeignKey = `INSERT INTO floor (id, property_id, name, sort_order, created_at,
    updated_at) VALUES ('f-orphan', 'p-missing', 'OG', 1, 1, 1)`;

  it.each([
    ['full', () => fillLatest()],
    [
      'reduced',
      () => {
        runMigrations(live, { ...noCopy, targetVersion: 2 });
        fillVersionTwo(live.$client);
      },
    ],
  ] as const)('a broken foreign key is foreign-key in %s mode', async (_mode, fill) => {
    fill();
    writeUnchecked(brokenForeignKey);

    expect(await failureOf()).toEqual({
      code: 'snapshot-damaged',
      check: 'foreign-key',
      table: 'floor',
      column: null,
      count: 1,
    });
  });

  it.each([
    ['full', () => fillLatest()],
    [
      'reduced',
      () => {
        runMigrations(live, { ...noCopy, targetVersion: 2 });
        fillVersionTwo(live.$client);
      },
    ],
  ] as const)('a path outside files/ is path in %s mode', async (_mode, fill) => {
    fill();
    live.$client.exec("UPDATE document SET file_path = '../home.db'");

    expect(await failureOf()).toMatchObject({
      code: 'snapshot-damaged',
      check: 'path',
      table: 'document',
      column: 'file_path',
    });
  });

  it('a wrong storage type is storage-type', async () => {
    fillLatest();
    live.$client.exec("UPDATE photo SET width_px = 'breit' WHERE id = 'ph1'");

    expect(await failureOf()).toEqual({
      code: 'snapshot-damaged',
      check: 'storage-type',
      table: 'photo',
      column: 'width_px',
      count: 1,
    });
  });

  it('a name outside snake_case is reported as null (P5-10)', async () => {
    fillLatest();
    const newer = fixtureMigration(APP_SCHEMA_VERSION + 1, 'odd_table', [
      'CREATE TABLE "Odd Table" (id text PRIMARY KEY, file_path text)',
      `INSERT INTO "Odd Table" VALUES ('o1', '../${MARKER}')`,
    ]);
    applyMigrations(live, [...bundledMigrations, newer], noCopy);

    const error = await rejectionOf(snapshot().result);

    expect(error.detail).toEqual({
      code: 'snapshot-damaged',
      check: 'path',
      table: null,
      column: 'file_path',
      count: 1,
    });
    expect(JSON.stringify(error)).not.toContain(MARKER);
  });

  it('a changed schema at the app version is schema, before integrity and history run', async () => {
    fillLatest();
    live.$client.exec('CREATE TRIGGER extra AFTER INSERT ON room BEGIN SELECT 1; END');
    const statements: string[] = [];

    const detail = await failureOf({
      copies: { wrap: (db) => recordingStatements(db, statements) },
    });

    expect(detail).toMatchObject({ code: 'snapshot-damaged', check: 'schema', count: 1 });
    expect(statements.some(isIntegrityCheck)).toBe(false);
  });
});

describe('the open of the copy (P5-6, ADR-0013 §2)', () => {
  it('a timeout is snapshot-failed with timeout, and no check runs', async () => {
    fillLatest();

    expect(await failureOf({ openCheckCopy: timedOutCheckCopy })).toEqual({
      code: 'snapshot-failed',
      step: 'B3',
      reason: 'timeout',
    });
  });

  it('a rejection is error, even with SQLITE_NOTADB', async () => {
    fillLatest();
    const cause = sqliteDriverError('SQLITE_NOTADB');

    const error = await rejectionOf(
      snapshot({ openCheckCopy: () => Promise.reject(cause) }).result,
    );

    expect(error.detail).toEqual({
      code: 'snapshot-failed',
      step: 'B3',
      reason: 'error',
      resultCode: 'SQLITE_NOTADB',
    });
    expect(error.cause).toBe(cause);
  });

  it.each([
    ['nothing', undefined],
    ['an unknown status', { status: 'busy' }],
    ['an opened result without a copy', { status: 'opened' }],
  ])('a result of another shape (%s) is error', async (_shape, result) => {
    fillLatest();

    const error = await rejectionOf(
      snapshot({ openCheckCopy: () => Promise.resolve(result) }).result,
    );

    expect(error.detail).toMatchObject({ code: 'snapshot-failed', step: 'B3', reason: 'error' });
    expect(error.cause).toBeInstanceOf(InvalidPortResultError);
  });

  /** An `openCheckCopy` that opens the copy and hands it over with `replace` applied. */
  const handingOver =
    (copies: NodeCheckCopies, replace: Readonly<Record<string, unknown>>) =>
    async (path: string): Promise<unknown> => {
      const opened = await copies.open(path);
      return opened.status === 'opened'
        ? { ...opened, copy: { ...opened.copy, ...replace } }
        : opened;
    };

  it('a copy with a wrong header is error, and its connection is closed once', async () => {
    fillLatest();
    const copies = nodeCheckCopies();

    const error = await rejectionOf(
      snapshot({ openCheckCopy: handingOver(copies, { header: 'not bytes' }) }).result,
    );

    expect(error.detail).toEqual({
      code: 'snapshot-failed',
      step: 'B3',
      reason: 'error',
      resultCode: null,
    });
    expect(error.cause).toBeInstanceOf(InvalidPortResultError);
    expect(error.cleanupError).toBeUndefined();
    expect(copies.closes).toHaveLength(1);
    expect(existsSync(`${copyPath}-wal`)).toBe(false);
  });

  it('a copy with a wrong header whose close fails is error, with the close as cleanupError', async () => {
    fillLatest();
    const closeError = new Error('synthetic close failure');
    const copies = nodeCheckCopies({ closeError });

    const error = await rejectionOf(
      snapshot({ openCheckCopy: handingOver(copies, { header: null }) }).result,
    );

    expect(error.detail).toMatchObject({ code: 'snapshot-failed', step: 'B3', reason: 'error' });
    expect(error.cause).toBeInstanceOf(InvalidPortResultError);
    expect(error.cleanupError).toBe(closeError);
    expect(copies.closes).toHaveLength(1);
  });

  it.each([
    ['without a close', { close: undefined }],
    ['with a close that is no function', { close: 'close' }],
  ])('a copy %s is error', async (_shape, replace) => {
    fillLatest();
    const copies = nodeCheckCopies();
    let handedOver: CheckCopy | undefined;
    const open = async (path: string): Promise<unknown> => {
      const opened = await copies.open(path);
      if (opened.status !== 'opened') return opened;
      handedOver = opened.copy;
      return { ...opened, copy: { ...opened.copy, ...replace } };
    };

    const error = await rejectionOf(snapshot({ openCheckCopy: open }).result);

    expect(error.detail).toMatchObject({ code: 'snapshot-failed', step: 'B3', reason: 'error' });
    expect(error.cause).toBeInstanceOf(InvalidPortResultError);
    // Nothing home-core could call: the adapter's own contract is to close it (`OpenCheckCopy`).
    expect(copies.closes).toHaveLength(0);
    await handedOver?.close();
  });
});

describe('a check connection that is not on a file of its own', () => {
  /** The pragmas B3 changes or reads on its connection, as `live` has them. */
  const livePragmas = (): Record<string, unknown> =>
    Object.fromEntries(
      ['secure_delete', 'trusted_schema', 'cell_size_check', 'foreign_keys', 'journal_mode'].map(
        (pragma) => [pragma, live.$client.pragma(pragma, { simple: true })],
      ),
    );

  /** The bytes of the live database and its WAL, right now. */
  const liveBytes = (): readonly Buffer[] => [
    readFileSync(livePath),
    readFileSync(`${livePath}-wal`),
  ];

  beforeEach(() => {
    fillLatest();
    live.$client.exec('ANALYZE');
  });

  it.each(['better-sqlite3', 'expo-like'] as const)(
    'a new connection to the live file on %s is error, and the live file stays as it was',
    async (driver) => {
      const statements: string[] = [];
      const copies = nodeCheckCopies({
        driver,
        wrap: (db) => recordingStatements(db, statements),
      });
      const bytesBefore = liveBytes();
      const pragmasBefore = livePragmas();
      let bytesAtClose: readonly Buffer[] = [];
      // Read before the port's close: closing a second SQLite library's connection to the same
      // file (node:sqlite beside better-sqlite3 in one process) may checkpoint the live WAL, which
      // says nothing about what home-core ran on it.
      const openLive = async (): Promise<unknown> => {
        const opened = await copies.open(livePath);
        if (opened.status !== 'opened') return opened;
        const { copy } = opened;
        const close = (): Promise<void> => {
          bytesAtClose = liveBytes();
          return copy.close();
        };
        return { status: 'opened', copy: { ...copy, close } };
      };

      const error = await rejectionOf(snapshot({ openCheckCopy: openLive }).result);

      expect(error.detail).toEqual({
        code: 'snapshot-failed',
        step: 'B3',
        reason: 'error',
        resultCode: null,
      });
      expect(error.cause).toBeInstanceOf(SharedCheckConnectionError);
      expect(statements).toEqual(['PRAGMA database_list']);
      expect(copies.closes).toHaveLength(1);
      expect(bytesAtClose).toEqual(bytesBefore);
      expect(livePragmas()).toEqual(pragmasBefore);
    },
  );

  it('the live connection itself is error, runs nothing else on it, and is closed only by the port', async () => {
    const statements: string[] = [];
    let closes = 0;
    const header = readFileSync(livePath).subarray(0, 100);
    const pragmasBefore = livePragmas();

    const error = await rejectionOf(
      snapshot({
        openCheckCopy: () =>
          Promise.resolve({
            status: 'opened',
            copy: {
              header,
              db: recordingStatements(live, statements),
              close: () => {
                closes += 1;
                return Promise.resolve();
              },
            },
          }),
      }).result,
    );

    expect(error.detail).toMatchObject({ code: 'snapshot-failed', step: 'B3', reason: 'error' });
    expect(error.cause).toBeInstanceOf(SharedCheckConnectionError);
    expect(statements).toEqual(['PRAGMA database_list']);
    expect(closes).toBe(1);
    expect(livePragmas()).toEqual(pragmasBefore);
    expect(
      live.$client
        .prepare("SELECT count(*) FROM sqlite_schema WHERE name LIKE 'sqlite_stat%'")
        .pluck()
        .get(),
    ).toBe(2);
  });

  it('a connection that names no file for main is error', async () => {
    const wrap = (db: SyncDatabase): SyncDatabase =>
      answeringWhen(db, (text) => text === 'PRAGMA database_list', [{ name: 'main', file: null }]);

    const error = await rejectionOf(snapshot({ copies: { wrap } }).result);

    expect(error.detail).toMatchObject({ code: 'snapshot-failed', step: 'B3', reason: 'error' });
    expect(error.cause).toBeInstanceOf(SharedCheckConnectionError);
  });

  it('an in-memory connection is error', async () => {
    const inMemory = openInMemoryDatabase();
    try {
      const error = await rejectionOf(
        snapshot({
          openCheckCopy: () =>
            Promise.resolve({
              status: 'opened',
              copy: {
                header: readFileSync(livePath).subarray(0, 100),
                db: inMemory,
                close: () => Promise.resolve(),
              },
            }),
        }).result,
      );

      expect(error.detail).toMatchObject({ code: 'snapshot-failed', step: 'B3', reason: 'error' });
      expect(error.cause).toBeInstanceOf(SharedCheckConnectionError);
    } finally {
      inMemory.$client.close();
    }
  });
});

describe('the mapping of ADR-0013 §8 (P5-7)', () => {
  beforeEach(fillLatest);

  it.each([
    ['the setup on the copy', (text: string) => text.includes('journal_mode')],
    ['the statistics drop', (text: string) => text.includes('DROP TABLE')],
    ['the checkpoint', isCheckpoint],
    ['a check', isIntegrityCheck],
  ])('SQLITE_FULL from %s is storage-full with B2 bytesNeeded', async (_source, matches) => {
    const expected = bytesNeededOfLive(3_000);

    expect(
      await failureOf({ copies: failingCopy(matches, sqliteDriverError('SQLITE_FULL')) }),
    ).toEqual({
      code: 'snapshot-failed',
      step: 'B3',
      reason: 'storage-full',
      bytesNeeded: expected,
    });
  });

  it('SQLITE_FULL from the scratch database is storage-full', async () => {
    const expected = bytesNeededOfLive(3_000);
    const fullScratch: OpenScratchDatabase = () => {
      const scratch = openNodeScratchDatabase();
      return {
        db: failingWhen(scratch.db, {
          matches: (text) => text.startsWith('CREATE TABLE'),
          error: sqliteDriverError('SQLITE_FULL'),
        }),
        close: () => scratch.close(),
      };
    };

    expect(await failureOf({ openScratchDatabase: fullScratch })).toEqual({
      code: 'snapshot-failed',
      step: 'B3',
      reason: 'storage-full',
      bytesNeeded: expected,
    });
  });

  it('SQLITE_FULL from the scratch database stays storage-full when its close fails too', async () => {
    const failingScratch: OpenScratchDatabase = () => {
      const scratch = openNodeScratchDatabase();
      return {
        db: failingWhen(scratch.db, {
          matches: (text) => text.startsWith('CREATE TABLE'),
          error: sqliteDriverError('SQLITE_FULL'),
        }),
        close: () => {
          scratch.close();
          throw new Error('synthetic close failure');
        },
      };
    };

    expect(await failureOf({ openScratchDatabase: failingScratch })).toMatchObject({
      reason: 'storage-full',
    });
  });

  it('SQLITE_FULL from the close of the copy is storage-full', async () => {
    expect(await failureOf({ copies: { closeError: expoSqliteDriverError(13) } })).toMatchObject({
      code: 'snapshot-failed',
      step: 'B3',
      reason: 'storage-full',
    });
  });

  const LISTED: readonly (readonly [string, string])[] = [
    ['SQLITE_ERROR', 'SQLITE_ERROR'],
    ['SQLITE_PERM', 'SQLITE_PERM'],
    ['SQLITE_BUSY', 'SQLITE_BUSY'],
    ['SQLITE_LOCKED', 'SQLITE_LOCKED'],
    ['SQLITE_NOMEM', 'SQLITE_NOMEM'],
    ['SQLITE_READONLY', 'SQLITE_READONLY'],
    ['SQLITE_INTERRUPT', 'SQLITE_INTERRUPT'],
    ['SQLITE_IOERR', 'SQLITE_IOERR'],
    ['SQLITE_CANTOPEN', 'SQLITE_CANTOPEN'],
    ['SQLITE_MISUSE', 'SQLITE_MISUSE'],
    ['SQLITE_RANGE', 'SQLITE_RANGE'],
    ['SQLITE_IOERR_READ', 'SQLITE_IOERR'],
    ['SQLITE_READONLY_DBMOVED', 'SQLITE_READONLY'],
  ];

  it.each(LISTED)('%s from a check is error with %s', async (code, primary) => {
    expect(
      await failureOf({ copies: failingCopy(isIntegrityCheck, sqliteDriverError(code)) }),
    ).toEqual({
      code: 'snapshot-failed',
      step: 'B3',
      reason: 'error',
      resultCode: primary,
    });
  });

  it.each(['SQLITE_CORRUPT', 'SQLITE_CORRUPT_INDEX', 'SQLITE_NOTADB', 'SQLITE_CONSTRAINT'])(
    '%s from a check is snapshot-damaged with that check',
    async (code) => {
      expect(
        await failureOf({ copies: failingCopy(isIntegrityCheck, sqliteDriverError(code)) }),
      ).toEqual({
        code: 'snapshot-damaged',
        check: 'integrity',
        table: null,
        column: null,
        count: null,
      });
    },
  );

  it('expo-sqlite shaped SQLITE_CORRUPT from an R6 check names that check', async () => {
    const matches = (text: string): boolean => text.includes('pragma_foreign_key_check');

    expect(
      await failureOf({ copies: failingCopy(matches, expoSqliteDriverError(11)) }),
    ).toMatchObject({
      code: 'snapshot-damaged',
      check: 'foreign-key',
    });
  });

  it('a DatabaseError → DrizzleError → driver chain with SQLITE_CORRUPT is damage', async () => {
    const chain = new DatabaseError(
      { code: 'read-failed', entity: 'photo' },
      {
        cause: new DrizzleError({
          message: `Failed to run the query '${MARKER}'`,
          cause: sqliteDriverError('SQLITE_CORRUPT'),
        }),
      },
    );

    expect(await failureOf({ copies: failingCopy(isIntegrityCheck, chain) })).toMatchObject({
      code: 'snapshot-damaged',
      check: 'integrity',
    });
  });

  it.each([
    ['a TypeError', new TypeError(`synthetic ${MARKER}`)],
    [
      'a closed-resource error',
      Object.assign(new Error('Access to closed resource'), { code: 'ERR_CLOSED' }),
    ],
  ])('%s in a check is error, never damage', async (_kind, thrown) => {
    const error = await rejectionOf(
      snapshot({ copies: failingCopy(isIntegrityCheck, thrown) }).result,
    );

    expect(error.detail).toEqual({
      code: 'snapshot-failed',
      step: 'B3',
      reason: 'error',
      resultCode: null,
    });
    expect(error.cause).toBe(thrown);
  });

  it.each(['SQLITE_BUSY', 'SQLITE_LOCKED'])(
    '%s ends the step without a retry and without counting as passed',
    async (code) => {
      let integrityChecks = 0;
      const detail = await failureOf({
        copies: failingCopy((text) => {
          if (isIntegrityCheck(text)) integrityChecks += 1;
          return isIntegrityCheck(text);
        }, sqliteDriverError(code)),
      });

      expect(detail).toMatchObject({ reason: 'error', resultCode: code });
      expect(integrityChecks).toBe(1);
    },
  );

  it('a scratch database that fails to open is error, and no check runs on the copy', async () => {
    const statements: string[] = [];
    const brokenScratch: OpenScratchDatabase = () => {
      throw new TypeError('synthetic scratch failure');
    };

    const detail = await failureOf({
      openScratchDatabase: brokenScratch,
      copies: { wrap: (db) => recordingStatements(db, statements) },
    });

    expect(detail).toEqual({
      code: 'snapshot-failed',
      step: 'B3',
      reason: 'error',
      resultCode: null,
    });
    expect(statements.some((text) => text.includes('sqlite_schema AS s'))).toBe(false);
    expect(statements.some(isIntegrityCheck)).toBe(false);
  });

  it('a migration failing on the scratch database is error, even with SQLITE_CORRUPT', async () => {
    const corruptScratch: OpenScratchDatabase = () => {
      const scratch = openNodeScratchDatabase();
      return {
        db: failingWhen(scratch.db, {
          matches: (text) => text.startsWith('CREATE TABLE'),
          error: sqliteDriverError('SQLITE_CORRUPT'),
        }),
        close: () => scratch.close(),
      };
    };

    expect(await failureOf({ openScratchDatabase: corruptScratch })).toMatchObject({
      code: 'snapshot-failed',
      reason: 'error',
    });
  });

  it.each([
    ['99 bytes', (header: Uint8Array) => header.subarray(0, 99)],
    [
      'the wrong magic',
      (header: Uint8Array) => Uint8Array.from(header, (byte, index) => (index === 0 ? 0 : byte)),
    ],
  ])('a header of %s is error', async (_kind, editHeader) => {
    expect(await failureOf({ copies: { editHeader } })).toEqual({
      code: 'snapshot-failed',
      step: 'B3',
      reason: 'error',
      resultCode: null,
    });
  });

  /** The header with the 4-byte big-endian field at `offset` set to `value`. */
  const withField = (offset: number, value: number) => (header: Uint8Array) => {
    const edited = Uint8Array.from(header);
    new DataView(edited.buffer).setUint32(offset, value);
    return edited;
  };

  it.each([
    ['a UTF-16 encoding', withField(56, 2)],
    ['a default cache size of 5', withField(48, 5)],
  ])('%s is snapshot-damaged with header', async (_kind, editHeader) => {
    expect(await failureOf({ copies: { editHeader } })).toEqual({
      code: 'snapshot-damaged',
      check: 'header',
      table: null,
      column: null,
      count: null,
    });
  });

  // ADR-0055 §5: the number of a passed restore, which B3 resets in the copy.
  it.each(['application_id', 'user_version'])(
    '%s reading back another value than 0 after the reset is error',
    async (pragma) => {
      const wrap = (db: SyncDatabase): SyncDatabase =>
        answeringWhen(db, (text) => text === `PRAGMA ${pragma}`, [{ [pragma]: 5 }]);

      const error = await rejectionOf(snapshot({ copies: { wrap } }).result);

      expect(error.detail).toEqual({
        code: 'snapshot-failed',
        step: 'B3',
        reason: 'error',
        resultCode: null,
      });
      expect(error.cause).toBeInstanceOf(PragmaNotSetError);
    },
  );

  it('SQLITE_CORRUPT during the reset of the header fields is damage with header', async () => {
    const matches = (text: string): boolean => text.startsWith('PRAGMA application_id =');

    expect(
      await failureOf({ copies: failingCopy(matches, sqliteDriverError('SQLITE_CORRUPT')) }),
    ).toMatchObject({ code: 'snapshot-damaged', check: 'header' });
  });

  it('the setup refusing for journal-mode is error', async () => {
    const wrap = (db: SyncDatabase): SyncDatabase =>
      answeringWhen(db, (text) => text.includes('journal_mode'), [{ journal_mode: 'delete' }]);

    expect(await failureOf({ copies: { wrap } })).toMatchObject({
      reason: 'error',
      resultCode: null,
    });
  });

  // ADR-0028 §1: the setup's fifth step, on the copy, describes how the app opened it.
  it('the setup refusing for secure-delete is error', async () => {
    const wrap = (db: SyncDatabase): SyncDatabase =>
      answeringWhen(db, (text) => text.includes('secure_delete'), [{ secure_delete: 0 }]);

    const error = await rejectionOf(snapshot({ copies: { wrap } }).result);

    expect(error.detail).toMatchObject({ reason: 'error', resultCode: null });
    expect(error.cause).toBeInstanceOf(DatabaseError);
    expect(error.cause).toMatchObject({
      detail: { code: 'connection-setup-failed', reason: 'secure-delete', actual: 0 },
    });
  });

  // The setup sets `secure_delete` first (ADR-0028 §1), so only B3's own read, the second one,
  // reads back 0 here: B3 step 3 still guards the copy's hardening by itself.
  it('secure_delete reading back 0 in B3 step 3 is error', async () => {
    const wrap = (db: SyncDatabase): SyncDatabase => {
      let reads = 0;
      return answeringWhen(db, (text) => text.includes('secure_delete') && ++reads === 2, [
        { secure_delete: 0 },
      ]);
    };

    const error = await rejectionOf(snapshot({ copies: { wrap } }).result);

    expect(error.detail).toMatchObject({ reason: 'error', resultCode: null });
    expect(error.cause).toBeInstanceOf(UnhardenedCheckCopyError);
  });

  it('a driver error with SQLITE_CORRUPT during the setup is snapshot-damaged with setup', async () => {
    const matches = (text: string): boolean => text.includes('PRAGMA foreign_keys = ON');

    expect(
      await failureOf({ copies: failingCopy(matches, sqliteDriverError('SQLITE_CORRUPT')) }),
    ).toMatchObject({
      code: 'snapshot-damaged',
      check: 'setup',
    });
  });

  it('a column list the copy cannot resolve in safe mode is error', async () => {
    const newer = fixtureMigration(APP_SCHEMA_VERSION + 1, 'noop', ['SELECT 1']);
    applyMigrations(live, [...bundledMigrations, newer], noCopy);
    const wrap = (db: SyncDatabase): SyncDatabase =>
      answeringWhen(db, (text) => text.includes('AS hidden'), []);

    const error = await rejectionOf(snapshot({ copies: { wrap } }).result);

    expect(error.detail).toEqual({
      code: 'snapshot-failed',
      step: 'B3',
      reason: 'error',
      resultCode: null,
    });
    expect(error.cause).toBeInstanceOf(UnresolvedTableNameError);
  });

  it('no error data holds the text of an error', async () => {
    const thrown = sqliteDriverError(`SQLITE_IOERR`);
    thrown.message = MARKER;
    const error = await rejectionOf(
      snapshot({ copies: failingCopy(isIntegrityCheck, thrown) }).result,
    );

    expect(JSON.stringify(error.detail)).not.toContain(MARKER);
    expect(JSON.stringify(error)).not.toContain(MARKER);
    expect(Object.keys(error)).not.toContain('cause');
  });
});

// The close of the copy checkpoints too, but SQLite reports no error of that one. Without a
// checkpoint of its own, B3 could pass a file that still holds the number of a passed restore.
describe('the checkpoint of what B3 wrote (ADR-0055 §5)', () => {
  describe.each(['better-sqlite3', 'expo-like'] as const)('on %s', (driver) => {
    it.each(['full', 'reduced'] as const)(
      'leaves the file complete before the copy closes (%s checks)',
      async (checks) => {
        const targetVersion = checks === 'full' ? APP_SCHEMA_VERSION : APP_SCHEMA_VERSION - 1;
        runMigrations(live, { ...noCopy, targetVersion });
        live.$client.exec('ANALYZE');
        writeRestoreNumber(live, NOW);
        const copies = nodeCheckCopies({ driver });
        let numberAtOpen: number | null = null;
        let beforeClose: { readonly file: Buffer; readonly walBytes: number } | undefined;
        const openCheckCopy = async (path: string): Promise<unknown> => {
          const opened = await copies.open(path);
          if (opened.status !== 'opened') return opened;
          const { copy } = opened;
          numberAtOpen = restoreNumberOf(copy.header);
          const close = (): Promise<void> => {
            beforeClose = { file: readFileSync(path), walBytes: statSync(`${path}-wal`).size };
            return copy.close();
          };
          return { ...opened, copy: { ...copy, close } };
        };

        const taken = await snapshot({ openCheckCopy }).result;

        expect(taken.checks).toBe(checks);
        expect(numberAtOpen).toBe(NOW);
        expect(beforeClose?.file.readUInt32BE(USER_VERSION_OFFSET)).toBe(0);
        expect(beforeClose?.file.readUInt32BE(APPLICATION_ID_OFFSET)).toBe(0);
        // B3 wrote nothing after its checkpoint, so the close has nothing left to bring over.
        expect(beforeClose?.walBytes).toBe(0);
        expect(beforeClose?.file.equals(readFileSync(copyPath))).toBe(true);
      },
    );
  });

  describe.each(['full', 'reduced'] as const)('a failure with %s checks', (checks) => {
    beforeEach(() => {
      const targetVersion = checks === 'full' ? APP_SCHEMA_VERSION : APP_SCHEMA_VERSION - 1;
      runMigrations(live, { ...noCopy, targetVersion });
    });

    it('a throw ends B3 with error and its result code, and closes the copy', async () => {
      const { result, copies } = snapshot({
        copies: failingCopy(isCheckpoint, sqliteDriverError('SQLITE_IOERR_WRITE')),
      });

      expect((await rejectionOf(result)).detail).toEqual({
        code: 'snapshot-failed',
        step: 'B3',
        reason: 'error',
        resultCode: 'SQLITE_IOERR',
      });
      expect(copies.closes).toHaveLength(1);
    });

    it.each([
      ['blocked', { busy: 1, log: 3, checkpointed: 1 }],
      ['not-wal', { busy: 0, log: -1, checkpointed: -1 }],
    ])('the outcome %s ends B3 with error', async (_outcome, row) => {
      const wrap = (db: SyncDatabase): SyncDatabase => answeringWhen(db, isCheckpoint, [row]);

      const { result, copies } = snapshot({ copies: { wrap } });
      const error = await rejectionOf(result);

      expect(error.detail).toEqual({
        code: 'snapshot-failed',
        step: 'B3',
        reason: 'error',
        resultCode: null,
      });
      expect(error.cause).toBeInstanceOf(IncompleteCheckpointError);
      expect(copies.closes).toHaveLength(1);
    });
  });

  // ADR-0013 §3: on the copy, a code off the list is damage with the step it came from.
  it('SQLITE_CORRUPT is snapshot-damaged with statistics', async () => {
    fillLatest();

    expect(
      await failureOf({ copies: failingCopy(isCheckpoint, sqliteDriverError('SQLITE_CORRUPT')) }),
    ).toMatchObject({ code: 'snapshot-damaged', check: 'statistics' });
  });
});

describe('the full sync of the data the backup holds (ADR-0054, addendum of #425)', () => {
  const PRAGMA_ON = 'PRAGMA checkpoint_fullfsync = ON';
  const migrateFor = (checks: 'full' | 'reduced'): void => {
    const targetVersion = checks === 'full' ? APP_SCHEMA_VERSION : APP_SCHEMA_VERSION - 1;
    runMigrations(live, { ...noCopy, targetVersion });
  };

  describe.each(['better-sqlite3', 'expo-like'] as const)('on %s', (driver) => {
    it.each(['full', 'reduced'] as const)(
      'is on before B3 writes, and its checkpoint has something to sync (%s checks)',
      async (checks) => {
        // Never restored: B3 then sets both header fields to the 0 they have already.
        migrateFor(checks);
        const liveBefore = readFileSync(livePath);
        const statements: string[] = [];
        let atCheckpoint: { readonly pragma: unknown; readonly walBytes: number } | undefined;
        const wrap = (db: SyncDatabase): SyncDatabase =>
          failingWhen(db, {
            matches: (text) => {
              statements.push(text);
              if (isCheckpoint(text)) {
                const [pragma] = db.all('PRAGMA checkpoint_fullfsync');
                atCheckpoint = { pragma, walBytes: statSync(`${copyPath}-wal`).size };
              }
              return false;
            },
            error: null,
          });

        const taken = await snapshot({ copies: { driver, wrap } }).result;

        expect(taken).toMatchObject({ checks, liveDataSynced: true });
        expect(atCheckpoint?.pragma).toEqual({ checkpoint_fullfsync: 1 });
        // SQLite syncs nothing in a checkpoint that has no frame to bring over.
        expect(atCheckpoint?.walBytes).toBeGreaterThan(0);
        const [on, firstWrite] = [PRAGMA_ON, 'PRAGMA journal_mode = WAL'].map((text) =>
          statements.indexOf(text),
        );
        expect(on).toBeGreaterThanOrEqual(0);
        expect(firstWrite).toBeGreaterThan(on ?? Number.NaN);
        const isSetter = (text: string): boolean => text.includes('checkpoint_fullfsync =');
        expect(statements.filter(isSetter)).toEqual([PRAGMA_ON]);
        // The live database is only read.
        expect(readFileSync(livePath).equals(liveBefore)).toBe(true);
      },
    );
  });

  describe.each(['full', 'reduced'] as const)('that was not possible (%s checks)', (checks) => {
    beforeEach(() => migrateFor(checks));

    it.each<[string, (db: SyncDatabase) => SyncDatabase]>([
      [
        'the pragma throws',
        (db) =>
          failingWhen(db, {
            matches: (text) => text === PRAGMA_ON,
            error: sqliteDriverError('SQLITE_ERROR'),
          }),
      ],
      [
        'the pragma reads back as off',
        (db) =>
          answeringWhen(db, (text) => text === 'PRAGMA checkpoint_fullfsync', [
            { checkpoint_fullfsync: 0 },
          ]),
      ],
      [
        'the pragma answers with no row',
        (db) => answeringWhen(db, (text) => text === 'PRAGMA checkpoint_fullfsync', []),
      ],
    ])('leaves a complete snapshot that says so: %s', async (_case, wrap) => {
      const { result, copies } = snapshot({ copies: { wrap } });

      expect(await result).toMatchObject({ checks, liveDataSynced: false });
      expect(copies.closes).toHaveLength(1);
      expect(rowCounts(copyPath)).toEqual(rowCounts(livePath));
    });

    // Its later checkpoints could then lose what this backup holds (#438).
    it('leaves a complete snapshot that says so: the pragma is off on the live connection', async () => {
      live.run('PRAGMA checkpoint_fullfsync = OFF');

      expect(await snapshot().result).toMatchObject({ checks, liveDataSynced: false });
      expect(rowCounts(copyPath)).toEqual(rowCounts(livePath));
    });
  });
});

describe('an unhardened copy (P5-8)', () => {
  it('is error with its cause, runs the read-backs first, and closes the copy', async () => {
    fillLatest();
    const statements: string[] = [];

    const { result, copies } = snapshot({
      copies: { unhardened: true, wrap: (db) => recordingStatements(db, statements) },
    });
    const error = await rejectionOf(result);

    expect(error.detail).toEqual({
      code: 'snapshot-failed',
      step: 'B3',
      reason: 'error',
      resultCode: null,
    });
    expect(error.cause).toBeInstanceOf(UnhardenedCheckCopyError);
    expect(statements).toEqual(['PRAGMA database_list', 'PRAGMA trusted_schema']);
    expect(copies.closes).toHaveLength(1);
  });

  it('reads both pragmas back before the setup', async () => {
    fillLatest();
    const statements: string[] = [];

    await snapshot({ copies: { wrap: (db) => recordingStatements(db, statements) } }).result;

    expect(statements.slice(0, 4)).toEqual([
      'PRAGMA database_list',
      'PRAGMA trusted_schema',
      'PRAGMA cell_size_check',
      'SELECT sqlite_version() AS version',
    ]);
  });

  it('with cell_size_check off is error too', async () => {
    fillLatest();
    const wrap = (db: SyncDatabase): SyncDatabase =>
      answeringWhen(db, (text) => text === 'PRAGMA cell_size_check', [{ cell_size_check: 0 }]);

    const error = await rejectionOf(snapshot({ copies: { wrap } }).result);

    expect(error.cause).toMatchObject({ pragma: 'cell_size_check' });
  });
});

describe('closing the copy (P5-9)', () => {
  beforeEach(fillLatest);

  it('is awaited before B4 on success', async () => {
    const events: string[] = [];
    const copies = nodeCheckCopies();
    const files = nodeBackupFiles({ filesDir });
    const taken = await createBackupSnapshot(live, {
      snapshotPath: copyPath,
      clock,
      files: {
        ...files,
        storedFileSize: (storedPath) => {
          events.push('size');
          return files.storedFileSize(storedPath);
        },
      },
      openScratchDatabase: openNodeScratchDatabase,
      openCheckCopy: async (path) => {
        const opened = await copies.open(path);
        events.push('opened');
        if (opened.status !== 'opened') return opened;
        const { copy } = opened;
        return {
          status: 'opened',
          copy: {
            ...copy,
            close: async () => {
              await copy.close();
              events.push('closed');
            },
          },
        };
      },
    });

    expect(taken.checks).toBe('full');
    const afterOpen = events.slice(events.indexOf('opened') + 1);
    expect(afterOpen[0]).toBe('closed');
    expect(afterOpen.slice(1).every((event) => event === 'size')).toBe(true);
  });

  it('only failing gives not-closed with the cause', async () => {
    const closeError = new Error(`synthetic ${MARKER}`);

    const error = await rejectionOf(snapshot({ copies: { closeError } }).result);

    expect(error.detail).toEqual({ code: 'snapshot-failed', step: 'B3', reason: 'not-closed' });
    expect(error.cause).toBe(closeError);
  });

  it('a rejection without a reason is not-closed too', async () => {
    expect(await failureOf({ copies: { closeError: undefined } })).toMatchObject({
      reason: 'not-closed',
    });
  });

  it('failing after a failed check keeps the check error, with the close as cleanupError', async () => {
    const closeError = new Error('synthetic close failure');
    const checkError = sqliteDriverError('SQLITE_CORRUPT');

    const { result, copies } = snapshot({
      copies: failingCopy(isIntegrityCheck, checkError, { closeError }),
    });
    const error = await rejectionOf(result);

    expect(error.detail).toMatchObject({ code: 'snapshot-damaged', check: 'integrity' });
    expect(error.cause).toBe(checkError);
    expect(error.cleanupError).toBe(closeError);
    expect(copies.closes).toHaveLength(1);
  });

  it('is closed after a failed check when the close succeeds', async () => {
    const { result, copies } = snapshot({
      copies: failingCopy(isIntegrityCheck, sqliteDriverError('SQLITE_IOERR')),
    });
    const error = await rejectionOf(result);

    expect(error.cleanupError).toBeUndefined();
    expect(copies.closes).toHaveLength(1);
    expect(existsSync(`${copyPath}-wal`)).toBe(false);
  });
});

describe('what createBackupSnapshot rejects with (ADR-0013 §5)', () => {
  it('passes the snapshot errors of B2 on', async () => {
    fillLatest();
    writeFileSync(`${copyPath}-wal`, '');

    expect(await failureOf()).toEqual({
      code: 'snapshot-failed',
      step: 'B2',
      reason: 'target-exists',
    });
  });

  it('wraps an error thrown outside a step mapping as error, with its step', async () => {
    fillLatest();
    const thrown = new TypeError('synthetic options failure');
    const error = await rejectionOf(
      createBackupSnapshot(live, {
        snapshotPath: copyPath,
        clock,
        get files(): BackupSnapshotFiles {
          throw thrown;
        },
        openCheckCopy: nodeCheckCopies().open,
        openScratchDatabase: openNodeScratchDatabase,
      }),
    );

    expect(error.detail).toEqual({
      code: 'snapshot-failed',
      step: 'B2',
      reason: 'error',
      resultCode: null,
    });
    expect(error.cause).toBe(thrown);
  });

  it('maps a port failing in B4 with its step', async () => {
    fillLatest();
    const files = nodeBackupFiles({ filesDir });
    let calls = 0;
    const detail = await failureOf({
      files: {
        ...files,
        storedFileSize: (storedPath) => {
          calls += 1;
          // B2's estimate asks for each referenced file once; B4 asks again.
          if (calls > 3) throw new TypeError('synthetic port failure');
          return files.storedFileSize(storedPath);
        },
      },
    });

    expect(detail).toEqual({
      code: 'snapshot-failed',
      step: 'B4',
      reason: 'error',
      resultCode: null,
    });
  });

  it('a throw without a code in the statistics step is error', async () => {
    fillLatest();
    const thrown = new RangeError('synthetic');
    const wrap = (db: SyncDatabase): SyncDatabase =>
      new Proxy(db, {
        get: (target, property, receiver) => {
          if (property === 'run') {
            return (query: SQLWrapper | string) => {
              if (sqlTextOf(query).includes('sqlite_stat4')) throw thrown;
              return target.run(query);
            };
          }
          return Reflect.get(target, property, receiver);
        },
      });

    expect(await failureOf({ copies: { wrap } })).toEqual({
      code: 'snapshot-failed',
      step: 'B3',
      reason: 'error',
      resultCode: null,
    });
  });
});
