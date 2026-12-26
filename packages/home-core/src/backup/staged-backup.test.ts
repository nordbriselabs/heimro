import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { DrizzleError, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DatabaseError } from '../database/errors';
import type { SyncDatabase } from '../database/types';
import { bundledMigrations } from '../migrations/bundle.generated';
import { runMigrations } from '../migrations/runner';
import type { Clock } from '../sync';
import {
  nodeCheckCopies,
  timedOutCheckCopy,
  type CheckCopyDriver,
  type NodeCheckCopyOptions,
} from '../testing/check-copy';
import { failingWhen, sqliteDriverError, sqlTextOf } from '../testing/failing-database';
import { openFileDatabase, type TestDatabase } from '../testing/file-database';
import { openInMemoryDatabase } from '../testing/in-memory-database';
import { nodeBackupFiles } from '../testing/node-backup-files';
import { openNodeScratchDatabase } from '../testing/scratch-database';
import { insertRawRow, type RawRow } from '../testing/upgrade-fixtures';
import type { OpenCheckCopy } from './check-copy';
import { checkRestoreHeader, isUnusedStagingHeader, SQLITE_HEADER_BYTES } from './checks/header';
import type { OpenScratchDatabase } from './checks/reference-schema';
import { BackupError, type BackupErrorDetail } from './errors';
import type { BackupManifestEntry } from './manifest-types';
import { createBackupSnapshot } from './snapshot';
import {
  checkStagedBackup,
  type CheckStagedBackupOptions,
  type ReadStagedHeader,
} from './staged-backup';

// R4 → R7 of a restore (ADR-0012 §4, ADR-0014 §8 for #157) on staged copies written to files and
// opened as the app's adapter opens them, next to a live database on a file of its own. Synthetic
// data only.

const NOW = Date.parse('2026-11-28T12:00:00.000Z');
const clock: Clock = { now: () => new Date(NOW) };

/** The highest bundled version; the bundle test keeps the versions 0, 1, 2 … without gaps. */
const LATEST_VERSION = bundledMigrations.length - 1;

const BUNDLED_VERSIONS = bundledMigrations.map(({ version }) => version);

/** R1's estimate for the whole restore, which every `insufficient-storage` reports. */
const BYTES_NEEDED = 9_876_543;

const SHA256 = 'c'.repeat(64);

/** The live device's ID, and the one the backup brings from the device that wrote it. */
const LIVE_DEVICE_ID = '019a8f3c-5e2b-7d41-9c3a-0000000000aa';
const BACKUP_DEVICE_ID = '019a8f3c-5e2b-7d41-9c3a-0000000000bb';

/** The files SQLite keeps next to a database while a connection is open or a write unfinished. */
const SIDECAR_SUFFIXES = ['-wal', '-shm', '-journal'] as const;

/** Offsets of the restore's header rules (ADR-0014 §5). */
const WRITE_VERSION_OFFSET = 18;
const READ_VERSION_OFFSET = 19;
const SCHEMA_FORMAT_OFFSET = 44;

/** Offset of the page size, a 2-byte big-endian value the header rules leave to SQLite. */
const PAGE_SIZE_OFFSET = 16;

let directory: string;
let stagedPath: string;
let livePath: string;
let live: TestDatabase;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'home-core-staged-backup-'));
  mkdirSync(join(directory, 'restore-staging'));
  mkdirSync(join(directory, 'data'));
  stagedPath = join(directory, 'restore-staging', 'home.db');
  livePath = join(directory, 'data', 'home.db');
  live = openFileDatabase(livePath);
  runMigrations(live, { clock, copyBeforeMigrating: { kind: 'none' } });
  insertRawRow(live.$client, 'device_local', { key: 'device_id', value: LIVE_DEVICE_ID });
  insertHierarchy(live.$client, 'live');
});

afterEach(() => {
  live.$client.close();
  rmSync(directory, { recursive: true, force: true });
});

/** The sync fields of a row, active or in the trash. */
const syncFields = (id: string, trashed = false): RawRow => ({
  id,
  created_at: NOW,
  updated_at: NOW,
  deleted_at: trashed ? NOW : null,
});

/** A property with a floor, a room and a wall; every ID starts with `prefix`. */
function insertHierarchy(client: Database.Database, prefix: string): void {
  insertRawRow(client, 'property', { ...syncFields(`${prefix}-property`), name: 'Haus am See' });
  insertRawRow(client, 'floor', {
    ...syncFields(`${prefix}-floor`),
    property_id: `${prefix}-property`,
    name: 'EG',
    sort_order: 0,
  });
  insertRawRow(client, 'room', {
    ...syncFields(`${prefix}-room`),
    floor_id: `${prefix}-floor`,
    name: 'Küche',
    sort_order: 0,
  });
  insertRawRow(client, 'wall', {
    ...syncFields(`${prefix}-wall`),
    room_id: `${prefix}-room`,
    name: 'Nord',
  });
}

/** A photo of the backup's wall, in the columns of version 0. */
function insertPhoto(client: Database.Database, id: string, filePath: string, trashed = false) {
  insertRawRow(client, 'photo', {
    ...syncFields(id, trashed),
    property_id: 'backup-property',
    room_id: 'backup-room',
    wall_id: 'backup-wall',
    file_path: filePath,
    width_px: 4032,
    height_px: 3024,
    stage: 'finished',
    taken_at: NOW,
  });
}

/**
 * The backup another device wrote: its own `device_id`, the hierarchy, an active and a trashed
 * photo. Columns of version 0, so it fits every version.
 */
function fillBackup(client: Database.Database): void {
  insertRawRow(client, 'device_local', { key: 'device_id', value: BACKUP_DEVICE_ID });
  insertHierarchy(client, 'backup');
  insertPhoto(client, 'backup-photo', 'photo/a.jpg');
  insertPhoto(client, 'backup-photo-trashed', 'photo/trashed.jpg', true);
}

/** The manifest of `fillBackup`'s backup at `schemaVersion`. */
function manifestAt(schemaVersion: number): CheckStagedBackupOptions['manifest'] {
  const entries: BackupManifestEntry[] = [
    { path: 'database.sqlite', size: 4096, sha256: SHA256 },
    { path: 'files/photo/a.jpg', size: 10, sha256: SHA256 },
    { path: 'files/photo/extra.jpg', size: 10, sha256: SHA256 },
  ];
  return { schemaVersion, entries, missingFiles: ['photo/trashed.jpg'] };
}

/**
 * Writes the staged copy as R2 leaves it: the migrations up to `version`, `fillBackup` unless
 * `prepare` replaces it, then closed, so no `-wal` or `-shm` file is left next to it.
 */
function writeStagedCopy(
  version: number = LATEST_VERSION,
  prepare: (client: Database.Database) => void = fillBackup,
): void {
  const db = openFileDatabase(stagedPath);
  try {
    runMigrations(db, { clock, copyBeforeMigrating: { kind: 'none' }, targetVersion: version });
    db.$client.unsafeMode(true);
    prepare(db.$client);
    db.$client.unsafeMode(false);
  } finally {
    db.$client.close();
  }
}

/** The staged file with byte `offset` set to `value`. */
function patchStagedByte(offset: number, value: number): void {
  const bytes = readFileSync(stagedPath);
  bytes[offset] = value;
  writeFileSync(stagedPath, bytes);
}

/** The staged file with the 4-byte big-endian field at `offset` set to `value`. */
function patchStagedField(offset: number, value: number): void {
  const bytes = readFileSync(stagedPath);
  bytes.writeUInt32BE(value, offset);
  writeFileSync(stagedPath, bytes);
}

/** The staged file with the 2-byte big-endian page size at offset 16 set to `value`. */
function patchStagedPageSize(value: number): void {
  const bytes = readFileSync(stagedPath);
  bytes.writeUInt16BE(value, PAGE_SIZE_OFFSET);
  writeFileSync(stagedPath, bytes);
}

/** The sidecar files that exist next to the staged file right now. */
const stagedSidecars = (): string[] =>
  SIDECAR_SUFFIXES.filter((suffix) => existsSync(`${stagedPath}${suffix}`));

/** Every call of a port, in order, with the sidecar files that existed at that moment. */
interface PortCall {
  readonly port: 'readStagedHeader' | 'openCheckCopy';
  readonly path: string;
  readonly sidecars: readonly string[];
}

/** The ports of one test run, recording their calls. */
interface Ports {
  readonly calls: PortCall[];
  readonly readStagedHeader: ReadStagedHeader;
  readonly openCheckCopy: OpenCheckCopy;
  /** Every statement handed to the staged connection, as SQL text. */
  readonly statements: string[];
  /** How often the staged connection was closed. */
  closes(): number;
}

/** `readStagedHeader` on Node: the first 100 bytes of the closed file. */
const readFirstBytes: ReadStagedHeader = (path) =>
  Promise.resolve(Uint8Array.from(readFileSync(path).subarray(0, SQLITE_HEADER_BYTES)));

/**
 * Node ports as the app's adapter works: the header read of the closed file and
 * `nodeCheckCopies`, each call recorded, and every statement on the copy recorded.
 */
function nodePorts(options: NodeCheckCopyOptions = {}): Ports {
  const calls: PortCall[] = [];
  const statements: string[] = [];
  const wrap = options.wrap ?? ((db: SyncDatabase) => db);
  const copies = nodeCheckCopies({
    ...options,
    wrap: (db) =>
      failingWhen(wrap(db), {
        matches: (text) => {
          statements.push(text);
          return false;
        },
        error: null,
      }),
  });
  const record = (port: PortCall['port'], path: string) =>
    calls.push({ port, path, sidecars: stagedSidecars() });
  return {
    calls,
    statements,
    readStagedHeader: (path) => {
      record('readStagedHeader', path);
      return readFirstBytes(path);
    },
    openCheckCopy: (path) => {
      record('openCheckCopy', path);
      return copies.open(path);
    },
    closes: () => copies.closes.length,
  };
}

/** Every row of every table of the live database, and how many changes its connection made. */
function liveState(): unknown {
  const client = live.$client;
  const tables = client
    .prepare("SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name")
    .pluck()
    .all() as string[];
  return {
    rows: Object.fromEntries(
      tables.map((table) => [table, client.prepare(`SELECT * FROM "${table}"`).all()]),
    ),
    changes: client.prepare('SELECT total_changes() AS n').get(),
  };
}

/**
 * `checkStagedBackup` with these tests' defaults, `overrides` replacing options. Every call, passed
 * or failed, also asserts that the live database is unchanged once it settled (ADR-0014 §8):
 * all its rows and `total_changes()` of its connection are as before.
 */
async function check(
  ports: Ports = nodePorts(),
  overrides: Partial<CheckStagedBackupOptions> = {},
): Promise<unknown> {
  const liveBefore = liveState();
  try {
    return await checkStagedBackup({
      stagedPath,
      manifest: manifestAt(LATEST_VERSION),
      live,
      readStagedHeader: ports.readStagedHeader,
      openCheckCopy: ports.openCheckCopy,
      openScratchDatabase: openNodeScratchDatabase,
      clock,
      bytesNeeded: BYTES_NEEDED,
      ...overrides,
    });
  } finally {
    expect(liveState()).toEqual(liveBefore);
  }
}

/** The `BackupError` `promise` rejects with; fails the test if it resolves or rejects otherwise. */
async function rejectionOf(promise: Promise<unknown>): Promise<BackupError> {
  const error: unknown = await promise.then(
    () => new Error('expected a rejection'),
    (rejected: unknown) => rejected,
  );
  expect(error).toBeInstanceOf(BackupError);
  return error as BackupError;
}

/** The detail `promise` rejects with. */
const failureOf = async (promise: Promise<unknown>): Promise<BackupErrorDetail> =>
  (await rejectionOf(promise)).detail;

/** `restore-check-failed` at `step` with `resultCode`. */
const restoreCheckFailed = (step: string, resultCode: string | null = null) => ({
  code: 'restore-check-failed',
  step,
  reason: 'error',
  resultCode,
});

const INSUFFICIENT_STORAGE = {
  code: 'insufficient-storage',
  bytesNeeded: BYTES_NEEDED,
  bytesAvailable: null,
};

/** The `device_local` rows of the staged file, read on a connection of its own. */
function stagedDeviceLocal(): unknown {
  const client = new Database(stagedPath, { readonly: true });
  try {
    return client.prepare('SELECT key, value FROM device_local ORDER BY key').all();
  } finally {
    client.close();
  }
}

/** `PRAGMA integrity_check` and `foreign_key_check` of the staged file (AK 6 of #57). */
function stagedChecks(): unknown {
  const client = new Database(stagedPath, { readonly: true });
  try {
    return {
      integrity: client.pragma('integrity_check'),
      foreignKeys: client.pragma('foreign_key_check'),
    };
  } finally {
    client.close();
  }
}

/** `failingWhen` for the copy's connection, with the SQL text of statements to fail. */
const failingOn = (matches: (text: string) => boolean, error: unknown) => ({
  wrap: (db: SyncDatabase) => failingWhen(db, { matches, error }),
});

/** A driver error wrapped as home-core and Drizzle wrap it: `DatabaseError` → `DrizzleError`. */
function wrappedDriverError(code: string): DatabaseError {
  const drizzleError = new DrizzleError({ message: 'Failed to run the query', cause: undefined });
  Object.defineProperty(drizzleError, 'cause', { value: sqliteDriverError(code) });
  return new DatabaseError(
    { code: 'connection-setup-failed', reason: 'error', resultCode: null },
    { cause: drizzleError },
  );
}

const isIntegrityCheck = (text: string): boolean => text.includes('integrity_check');

describe('checkStagedBackup: a backup that passes', () => {
  it.each<CheckCopyDriver>(['better-sqlite3', 'expo-like'])(
    "keeps the device's device_id, not the backup's, and leaves the live database unchanged (%s)",
    async (driver) => {
      writeStagedCopy();
      const ports = nodePorts({ driver });

      expect(await check(ports)).toEqual({
        appliedVersions: [],
        unreferencedPaths: ['photo/extra.jpg'],
        deviceLocalRows: 1,
      });

      expect(stagedDeviceLocal()).toEqual([{ key: 'device_id', value: LIVE_DEVICE_ID }]);
      expect(stagedChecks()).toEqual({ integrity: [{ integrity_check: 'ok' }], foreignKeys: [] });
      expect(ports.closes()).toBe(1);
    },
  );

  it('migrates an older backup at version 0 and keeps the device_id (AK 4, 5 of #57)', async () => {
    writeStagedCopy(0);

    const checked = await check(nodePorts(), { manifest: manifestAt(0) });

    expect(checked).toEqual({
      appliedVersions: BUNDLED_VERSIONS.slice(1),
      unreferencedPaths: ['photo/extra.jpg'],
      deviceLocalRows: 1,
    });
    expect(stagedDeviceLocal()).toEqual([{ key: 'device_id', value: LIVE_DEVICE_ID }]);
    expect(stagedChecks()).toEqual({ integrity: [{ integrity_check: 'ok' }], foreignKeys: [] });
  });

  it('returns frozen data', async () => {
    writeStagedCopy();

    const checked = (await check()) as Readonly<Record<string, unknown>>;

    expect(Object.isFrozen(checked)).toBe(true);
    expect(Object.isFrozen(checked['appliedVersions'])).toBe(true);
    expect(Object.isFrozen(checked['unreferencedPaths'])).toBe(true);
  });

  it('carries no row over without a live handle, so the start path creates a new device_id', async () => {
    writeStagedCopy();

    expect(await check(nodePorts(), { live: null })).toMatchObject({ deviceLocalRows: 0 });
    expect(stagedDeviceLocal()).toEqual([]);
  });

  it('carries no row over when the live rows cannot be read, and goes on', async () => {
    writeStagedCopy();
    const brokenLive = failingWhen(live, {
      matches: (text) => text.includes('"device_local"'),
      error: sqliteDriverError('SQLITE_CORRUPT'),
    });

    expect(await check(nodePorts(), { live: brokenLive })).toMatchObject({ deviceLocalRows: 0 });
    expect(stagedDeviceLocal()).toEqual([]);
  });

  it('writes the live device_id as a bound parameter, never into the SQL text', async () => {
    writeStagedCopy();
    const ports = nodePorts();

    await check(ports);

    expect(ports.statements.some((text) => text.startsWith('insert into "device_local"'))).toBe(
      true,
    );
    expect(ports.statements.join('\n')).not.toContain(LIVE_DEVICE_ID);
  });

  it('passes the header bytes and a full check of a real B3 output (a round trip)', async () => {
    const copyPath = join(directory, 'backup-work', 'database.sqlite');
    mkdirSync(join(directory, 'backup-work'));
    const backupLive = openFileDatabase(join(directory, 'other-device.db'));
    try {
      runMigrations(backupLive, { clock, copyBeforeMigrating: { kind: 'none' } });
      fillBackup(backupLive.$client);
      await createBackupSnapshot(backupLive, {
        snapshotPath: copyPath,
        clock,
        files: nodeBackupFiles({ filesDir: join(directory, 'no-files') }),
        openCheckCopy: nodeCheckCopies().open,
        openScratchDatabase: openNodeScratchDatabase,
      });
    } finally {
      backupLive.$client.close();
    }
    writeFileSync(stagedPath, readFileSync(copyPath));

    expect(await check()).toMatchObject({ deviceLocalRows: 1 });
    expect(stagedDeviceLocal()).toEqual([{ key: 'device_id', value: LIVE_DEVICE_ID }]);
  });
});

describe('checkStagedBackup: the header of a real B3 output', () => {
  it.each(BUNDLED_VERSIONS)(
    'passes the restore header rules at version %i (WAL, a migrated schema)',
    async (version) => {
      const copyPath = join(directory, `b3-${version}.sqlite`);
      const backupLive = openFileDatabase(join(directory, `live-${version}.db`));
      try {
        runMigrations(backupLive, {
          clock,
          copyBeforeMigrating: { kind: 'none' },
          targetVersion: version,
        });
        await createBackupSnapshot(backupLive, {
          snapshotPath: copyPath,
          clock,
          files: nodeBackupFiles({ filesDir: join(directory, 'no-files') }),
          openCheckCopy: nodeCheckCopies().open,
          openScratchDatabase: openNodeScratchDatabase,
        });
      } finally {
        backupLive.$client.close();
      }
      const header = readFileSync(copyPath).subarray(0, SQLITE_HEADER_BYTES);

      expect([header[WRITE_VERSION_OFFSET], header[READ_VERSION_OFFSET]]).toEqual([2, 2]);
      expect(checkRestoreHeader(header)).toBeNull();
    },
  );
});

describe('checkStagedBackup: R4 before the open (ADR-0014 §5)', () => {
  it('reads the header and opens the copy with no -wal, -shm or -journal file next to it', async () => {
    writeStagedCopy();
    const ports = nodePorts();

    await check(ports);

    expect(ports.calls).toEqual([
      { port: 'readStagedHeader', path: stagedPath, sidecars: [] },
      { port: 'openCheckCopy', path: stagedPath, sidecars: [] },
    ]);
  });

  it.each([-1, LATEST_VERSION + 1, 0.5])(
    'gives manifest for a schema_version %s that is not bundled, before any port is called',
    async (schemaVersion) => {
      writeStagedCopy();
      const ports = nodePorts();
      let scratchOpened = false;
      const openScratch: OpenScratchDatabase = () => {
        scratchOpened = true;
        return openNodeScratchDatabase();
      };

      expect(
        await failureOf(
          check(ports, {
            manifest: { ...manifestAt(LATEST_VERSION), schemaVersion },
            openScratchDatabase: openScratch,
          }),
        ),
      ).toStrictEqual({ code: 'backup-corrupted', reason: 'manifest' });
      expect(ports.calls).toEqual([]);
      expect(scratchOpened).toBe(false);
    },
  );

  const headerCases: readonly [string, () => void][] = [
    ['a 0-byte database.sqlite', () => writeFileSync(stagedPath, new Uint8Array(0))],
    ['a wrong magic', () => patchStagedByte(14, 0x34)],
    ['a write version of 3', () => patchStagedByte(WRITE_VERSION_OFFSET, 3)],
    ['a read version of 3', () => patchStagedByte(READ_VERSION_OFFSET, 3)],
    // #501: opening these would switch them to WAL through a `home.db-journal`.
    ['a write version of 1', () => patchStagedByte(WRITE_VERSION_OFFSET, 1)],
    ['a read version of 1', () => patchStagedByte(READ_VERSION_OFFSET, 1)],
    [
      'a whole database in DELETE mode (versions 1 and 1)',
      () => {
        const client = new Database(stagedPath);
        client.pragma('journal_mode = DELETE');
        client.close();
      },
    ],
    ['a schema format of 0', () => patchStagedField(SCHEMA_FORMAT_OFFSET, 0)],
    ['a schema format of 5', () => patchStagedField(SCHEMA_FORMAT_OFFSET, 5)],
    ['a schema format of 256 (low byte 0)', () => patchStagedField(SCHEMA_FORMAT_OFFSET, 256)],
    ['a schema format of 261 (low byte 5)', () => patchStagedField(SCHEMA_FORMAT_OFFSET, 261)],
    ['a user_version of 1', () => patchStagedField(60, 1)],
  ];

  it.each(headerCases)(
    'gives header for %s, and never calls the open port',
    async (_case, damage) => {
      writeStagedCopy();
      damage();
      const ports = nodePorts();

      expect(await failureOf(check(ports))).toStrictEqual({
        code: 'backup-corrupted',
        reason: 'header',
      });
      expect(ports.calls.map(({ port }) => port)).toEqual(['readStagedHeader']);
      expect(ports.statements).toEqual([]);
    },
  );

  it('gives restore-check-failed with R4 when the header port rejects', async () => {
    writeStagedCopy();
    const portError = new Error('synthetic read failure');
    const ports = nodePorts();

    const error = await rejectionOf(
      check(ports, { readStagedHeader: () => Promise.reject(portError) }),
    );

    expect(error.detail).toStrictEqual(restoreCheckFailed('R4'));
    expect(error.cause).toBe(portError);
    expect(ports.calls).toEqual([]);
  });

  it('gives insufficient-storage when the header port rejects with SQLITE_FULL', async () => {
    writeStagedCopy();

    expect(
      await failureOf(
        check(nodePorts(), {
          readStagedHeader: () => Promise.reject(sqliteDriverError('SQLITE_FULL')),
        }),
      ),
    ).toStrictEqual(INSUFFICIENT_STORAGE);
  });

  it.each([
    ['a TypeError thrown', () => Promise.reject(new TypeError('synthetic'))],
    ['no bytes', () => Promise.resolve('not bytes' as unknown as Uint8Array)],
    [
      'more than 100 bytes',
      () => Promise.resolve(Uint8Array.from(readFileSync(stagedPath).subarray(0, 101))),
    ],
  ])('gives restore-check-failed with R4 for %s by the header port', async (_case, read) => {
    writeStagedCopy();
    const ports = nodePorts();

    expect(await failureOf(check(ports, { readStagedHeader: read }))).toStrictEqual(
      restoreCheckFailed('R4'),
    );
    expect(ports.calls).toEqual([]);
  });

  it('gives header for fewer than 100 bytes from the header port, a file cut short', async () => {
    writeStagedCopy();
    const ports = nodePorts();
    const readCutShort: ReadStagedHeader = () =>
      Promise.resolve(Uint8Array.from(readFileSync(stagedPath).subarray(0, 99)));

    expect(await failureOf(check(ports, { readStagedHeader: readCutShort }))).toStrictEqual({
      code: 'backup-corrupted',
      reason: 'header',
    });
    expect(ports.calls).toEqual([]);
  });
});

describe('checkStagedBackup: R4 (a), the open port', () => {
  it.each(['SQLITE_CORRUPT', 'SQLITE_NOTADB'])(
    'gives backup-corrupted with open when the port rejects with %s',
    async (code) => {
      writeStagedCopy();

      expect(
        await failureOf(
          check(nodePorts(), { openCheckCopy: () => Promise.reject(sqliteDriverError(code)) }),
        ),
      ).toStrictEqual({ code: 'backup-corrupted', reason: 'open' });
    },
  );

  it.each([
    ['SQLITE_IOERR', sqliteDriverError('SQLITE_IOERR'), 'SQLITE_IOERR'],
    ['SQLITE_CANTOPEN', sqliteDriverError('SQLITE_CANTOPEN'), 'SQLITE_CANTOPEN'],
    ['no code', new Error('synthetic open failure'), null],
  ])(
    'gives restore-check-failed with R4 when the port rejects with %s',
    async (_case, error, code) => {
      writeStagedCopy();

      expect(
        await failureOf(check(nodePorts(), { openCheckCopy: () => Promise.reject(error) })),
      ).toStrictEqual(restoreCheckFailed('R4', code));
    },
  );

  it('gives insufficient-storage when the port rejects with SQLITE_FULL', async () => {
    writeStagedCopy();

    expect(
      await failureOf(
        check(nodePorts(), {
          openCheckCopy: () => Promise.reject(sqliteDriverError('SQLITE_FULL')),
        }),
      ),
    ).toStrictEqual(INSUFFICIENT_STORAGE);
  });

  it.each([
    ['a min embedded payload fraction (byte 21) of 0', () => patchStagedByte(21, 0)],
    ['a page size of 3000', () => patchStagedPageSize(3000)],
  ])(
    'gives backup-corrupted with open for %s, which the header rules leave to SQLite',
    async (_case, damage) => {
      writeStagedCopy();
      damage();
      const ports = nodePorts();

      expect(await failureOf(check(ports))).toStrictEqual({
        code: 'backup-corrupted',
        reason: 'open',
      });
      expect(ports.calls.map(({ port }) => port)).toEqual(['readStagedHeader', 'openCheckCopy']);
    },
  );

  it('gives backup-corrupted with timeout when loading the schema timed out', async () => {
    writeStagedCopy();

    expect(await failureOf(check(nodePorts(), { openCheckCopy: timedOutCheckCopy }))).toStrictEqual(
      { code: 'backup-corrupted', reason: 'timeout' },
    );
  });

  it('gives backup-corrupted with open, and no text of the file, for a crafted index name', async () => {
    const hugeName = `synthetic_${'y'.repeat(1024 * 1024)}`;
    writeStagedCopy(LATEST_VERSION, (client) => {
      client.exec('PRAGMA writable_schema = ON');
      client
        .prepare(
          `INSERT INTO sqlite_schema (type, name, tbl_name, rootpage, sql)
            VALUES ('index', ?, 'property', 0, ?)`,
        )
        .run(hugeName, `CREATE INDEX "${hugeName}" ON property (synthetic_missing_column)`);
    });

    const error = await rejectionOf(check());

    expect(error.detail).toStrictEqual({ code: 'backup-corrupted', reason: 'open' });
    expect(error.message).toBe('backup-corrupted');
    expect(String(error)).not.toContain('yyyy');
    expect(JSON.stringify(error)).not.toContain('yyyy');
    expect(JSON.stringify(error.detail)).not.toContain('yyyy');
    expect(Object.keys(error)).toEqual(['name', 'detail']);
    // The driver's message holds the name; it stays the hidden cause, for dev builds only.
    expect((error.cause as Error).message).toContain('malformed database schema');
  });

  it.each([
    ['nothing', undefined],
    ['an unknown status', { status: 'synthetic' }],
    ['an opened copy without a db', { status: 'opened', copy: { header: new Uint8Array(0) } }],
  ])('gives restore-check-failed with R4 for %s from the port', async (_case, opened) => {
    writeStagedCopy();

    expect(
      await failureOf(
        check(nodePorts(), { openCheckCopy: () => Promise.resolve(opened as never) }),
      ),
    ).toStrictEqual(restoreCheckFailed('R4'));
  });

  it('closes an opened copy of the wrong shape, and keeps a failing close as cleanupError', async () => {
    writeStagedCopy();
    const closeError = new Error('synthetic close failure');
    let closed = 0;
    const openCheckCopy = () =>
      Promise.resolve({
        status: 'opened',
        copy: {
          db: null,
          close: () => {
            closed += 1;
            return Promise.reject(closeError);
          },
        },
      } as never);

    const error = await rejectionOf(check(nodePorts(), { openCheckCopy }));

    expect(error.detail).toStrictEqual(restoreCheckFailed('R4'));
    expect(error.cleanupError).toBe(closeError);
    expect(closed).toBe(1);
  });
});

describe('checkStagedBackup: R4 on the staged connection', () => {
  it.each([
    ['the live database', () => live],
    ['an in-memory database', () => openInMemoryDatabase()],
  ])('gives restore-check-failed when the connection is on %s', async (_case, database) => {
    writeStagedCopy();
    const db = database();
    const openCheckCopy: OpenCheckCopy = () =>
      Promise.resolve({
        status: 'opened',
        copy: { header: new Uint8Array(0), db, close: () => Promise.resolve() },
      });

    expect(await failureOf(check(nodePorts(), { openCheckCopy }))).toStrictEqual(
      restoreCheckFailed('R4'),
    );
  });

  it('gives restore-check-failed when trusted_schema reads back 1', async () => {
    writeStagedCopy();

    expect(await failureOf(check(nodePorts({ unhardened: true })))).toStrictEqual(
      restoreCheckFailed('R4'),
    );
  });

  it('gives restore-check-failed for connection-setup-failed with journal-mode', async () => {
    writeStagedCopy();
    const notWal = (db: SyncDatabase): SyncDatabase =>
      new Proxy(db, {
        get: (target, property, receiver) =>
          property === 'all'
            ? (query: Parameters<SyncDatabase['all']>[0]) =>
                sqlTextOf(query).includes('journal_mode = WAL')
                  ? [{ journal_mode: 'delete' }]
                  : target.all(query)
            : Reflect.get(target, property, receiver),
      });

    const error = await rejectionOf(check(nodePorts({ wrap: notWal })));

    expect(error.detail).toStrictEqual(restoreCheckFailed('R4'));
    expect(error.cause).toBeInstanceOf(DatabaseError);
  });

  // ADR-0028 §1: like journal-mode, it describes how the app opened the copy, never damage.
  it('gives restore-check-failed for connection-setup-failed with secure-delete', async () => {
    writeStagedCopy();
    const notSecureDelete = (db: SyncDatabase): SyncDatabase =>
      new Proxy(db, {
        get: (target, property, receiver) =>
          property === 'all'
            ? (query: Parameters<SyncDatabase['all']>[0]) =>
                sqlTextOf(query).includes('secure_delete = ON')
                  ? [{ secure_delete: 2 }]
                  : target.all(query)
            : Reflect.get(target, property, receiver),
      });

    const error = await rejectionOf(check(nodePorts({ wrap: notSecureDelete })));

    expect(error.detail).toStrictEqual(restoreCheckFailed('R4'));
    expect(error.cause).toMatchObject({
      detail: { code: 'connection-setup-failed', reason: 'secure-delete', actual: 2 },
    });
  });

  it('gives backup-corrupted with setup for SQLITE_CORRUPT during the setup', async () => {
    writeStagedCopy();
    const corrupt = sqliteDriverError('SQLITE_CORRUPT');

    expect(
      await failureOf(
        check(nodePorts(failingOn((text) => text.includes('journal_mode = WAL'), corrupt))),
      ),
    ).toStrictEqual({ code: 'backup-corrupted', reason: 'setup' });
  });

  it('gives backup-corrupted with schema for an extra table, and leaves the live database unchanged', async () => {
    writeStagedCopy(LATEST_VERSION, (client) => {
      fillBackup(client);
      client.exec('CREATE TABLE synthetic_extra (id TEXT)');
    });
    const ports = nodePorts();

    expect(await failureOf(check(ports))).toMatchObject({
      code: 'backup-corrupted',
      reason: 'schema',
    });
    expect(ports.closes()).toBe(1);
  });

  it('rejects a backup newer than the manifest says without any change (AK 3 of #57)', async () => {
    // A history row of a version this app does not know, as a newer app would write it.
    writeStagedCopy(LATEST_VERSION, (client) => {
      fillBackup(client);
      client
        .prepare(
          'INSERT INTO schema_migration (version, name, checksum, applied_at) VALUES (?, ?, ?, ?)',
        )
        .run(LATEST_VERSION + 1, 'synthetic_future', 'd'.repeat(64), NOW);
    });
    const before = readFileSync(stagedPath);

    expect(await failureOf(check())).toMatchObject({ code: 'backup-corrupted' });
    expect(stagedDeviceLocal()).toEqual([{ key: 'device_id', value: BACKUP_DEVICE_ID }]);
    expect(readFileSync(stagedPath).subarray(SQLITE_HEADER_BYTES)).toEqual(
      before.subarray(SQLITE_HEADER_BYTES),
    );
  });

  it('gives backup-corrupted with integrity for SQLITE_CORRUPT through DatabaseError and DrizzleError', async () => {
    writeStagedCopy();

    expect(
      await failureOf(
        check(nodePorts(failingOn(isIntegrityCheck, wrappedDriverError('SQLITE_CORRUPT')))),
      ),
    ).toStrictEqual({ code: 'backup-corrupted', reason: 'integrity' });
  });

  it('gives restore-check-failed for SQLITE_BUSY during integrity_check, never a passed check', async () => {
    writeStagedCopy();
    const ports = nodePorts(failingOn(isIntegrityCheck, wrappedDriverError('SQLITE_BUSY')));

    expect(await failureOf(check(ports))).toStrictEqual(restoreCheckFailed('R4', 'SQLITE_BUSY'));
    expect(ports.statements.some((text) => text.includes('foreign_key_check'))).toBe(false);
  });

  it('gives restore-check-failed, never backup-corrupted, for a TypeError inside a check', async () => {
    writeStagedCopy();

    expect(
      await failureOf(check(nodePorts(failingOn(isIntegrityCheck, new TypeError('synthetic'))))),
    ).toStrictEqual(restoreCheckFailed('R4'));
  });
});

describe('checkStagedBackup: the scratch database of R4 is never the file', () => {
  /** A scratch database whose statements matching `matches` fail with `error`. */
  const failingScratch =
    (matches: (text: string) => boolean, error: unknown): OpenScratchDatabase =>
    () => {
      const scratch = openNodeScratchDatabase();
      return { db: failingWhen(scratch.db, { matches, error }), close: scratch.close };
    };

  it('gives restore-check-failed when the scratch database fails to open, before any check', async () => {
    writeStagedCopy();
    const ports = nodePorts();

    expect(
      await failureOf(
        check(ports, {
          openScratchDatabase: () => {
            throw new Error('synthetic scratch failure');
          },
        }),
      ),
    ).toStrictEqual(restoreCheckFailed('R4'));
    expect(ports.statements.some(isIntegrityCheck)).toBe(false);
    expect(ports.closes()).toBe(1);
  });

  it('gives restore-check-failed for SQLITE_CORRUPT on the scratch database, unlike on the copy', async () => {
    writeStagedCopy();
    const ports = nodePorts();
    const corrupt = sqliteDriverError('SQLITE_CORRUPT');

    expect(
      await failureOf(
        check(ports, {
          openScratchDatabase: failingScratch((text) => text.includes('sqlite_schema'), corrupt),
        }),
      ),
    ).toStrictEqual(restoreCheckFailed('R4', 'SQLITE_CORRUPT'));
    expect(ports.statements.some(isIntegrityCheck)).toBe(false);
  });

  it('gives restore-check-failed for a migration-failed while the reference is built', async () => {
    writeStagedCopy();
    const ports = nodePorts();

    const error = await rejectionOf(
      check(ports, {
        openScratchDatabase: failingScratch(
          (text) => text.startsWith('CREATE TABLE'),
          sqliteDriverError('SQLITE_IOERR'),
        ),
      }),
    );

    expect(error.detail).toStrictEqual(restoreCheckFailed('R4', 'SQLITE_IOERR'));
    expect(error.cause).toBeInstanceOf(DatabaseError);
    expect(ports.statements.some(isIntegrityCheck)).toBe(false);
  });

  it('gives insufficient-storage for SQLITE_FULL while the reference is built', async () => {
    writeStagedCopy();

    expect(
      await failureOf(
        check(nodePorts(), {
          openScratchDatabase: failingScratch(
            (text) => text.startsWith('CREATE TABLE'),
            sqliteDriverError('SQLITE_FULL'),
          ),
        }),
      ),
    ).toStrictEqual(INSUFFICIENT_STORAGE);
  });
});

describe('checkStagedBackup: R5 and R6', () => {
  it('rejects a backup with a broken foreign key and leaves the live database unchanged (AK 2, 6)', async () => {
    writeStagedCopy(LATEST_VERSION, (client) => {
      fillBackup(client);
      client.pragma('foreign_keys = OFF');
      insertRawRow(client, 'floor', {
        ...syncFields('orphan-floor'),
        property_id: 'synthetic-missing-property',
        name: 'OG',
        sort_order: 1,
      });
    });

    expect(await failureOf(check())).toMatchObject({
      code: 'backup-corrupted',
      reason: 'foreign-key',
      table: 'floor',
    });
    expect(stagedDeviceLocal()).toEqual([{ key: 'device_id', value: BACKUP_DEVICE_ID }]);
  });

  it('rejects a damaged data page and leaves the live database unchanged (AK 2 of #57)', async () => {
    writeStagedCopy();
    const client = new Database(stagedPath, { readonly: true });
    const rootPage = client
      .prepare("SELECT rootpage FROM sqlite_schema WHERE type = 'table' AND name = 'photo'")
      .pluck()
      .get() as number;
    client.close();
    const bytes = readFileSync(stagedPath);
    const pageSize = bytes.readUInt16BE(16);
    // Overwrites the photo table's root page with garbage; page 1 with the schema stays.
    bytes.fill(0xa5, (rootPage - 1) * pageSize, rootPage * pageSize);
    writeFileSync(stagedPath, bytes);

    expect(await failureOf(check())).toMatchObject({ code: 'backup-corrupted' });
  });

  it('passes a failing migration of R5 through as backup-migration-failed', async () => {
    writeStagedCopy(0);
    const ports = nodePorts(
      failingOn((text) => text.startsWith('CREATE TABLE'), sqliteDriverError('SQLITE_IOERR')),
    );

    expect(await failureOf(check(ports, { manifest: manifestAt(0) }))).toMatchObject({
      code: 'backup-migration-failed',
      schemaVersion: 0,
    });
    expect(ports.closes()).toBe(1);
  });
});

describe('checkStagedBackup: R7', () => {
  /** Fails the statements of R7 that `matches`, from the delete of `device_local` on. */
  function failingInR7(matches: (text: string) => boolean, error: unknown) {
    let inR7 = false;
    return failingOn((text) => {
      if (text.startsWith('delete from "device_local"')) inR7 = true;
      return inR7 && matches(text);
    }, error);
  }

  it('gives insufficient-storage for SQLITE_FULL in the commit, and the live database is unchanged', async () => {
    writeStagedCopy();

    expect(
      await failureOf(
        check(
          nodePorts(failingInR7((text) => text === 'COMMIT', sqliteDriverError('SQLITE_FULL'))),
        ),
      ),
    ).toStrictEqual(INSUFFICIENT_STORAGE);
    expect(stagedDeviceLocal()).toEqual([{ key: 'device_id', value: BACKUP_DEVICE_ID }]);
  });

  it.each(['SQLITE_CORRUPT', 'SQLITE_IOERR'])(
    'gives restore-check-failed with R7 for %s in the insert, never backup-corrupted',
    async (code) => {
      writeStagedCopy();

      expect(
        await failureOf(
          check(
            nodePorts(
              failingInR7((text) => text.startsWith('insert into'), sqliteDriverError(code)),
            ),
          ),
        ),
      ).toStrictEqual(restoreCheckFailed('R7', code));
      expect(stagedDeviceLocal()).toEqual([{ key: 'device_id', value: BACKUP_DEVICE_ID }]);
    },
  );

  it('goes on with no device_local rows when the insert is rejected with SQLITE_CONSTRAINT', async () => {
    writeStagedCopy();
    const rejected = failingInR7(
      (text) => text.startsWith('insert into'),
      sqliteDriverError('SQLITE_CONSTRAINT_CHECK'),
    );

    expect(await check(nodePorts(rejected))).toMatchObject({ deviceLocalRows: 0 });
    expect(stagedDeviceLocal()).toEqual([]);
  });

  it("gives restore-check-failed with R7 when the rerun's delete fails after a SQLITE_CONSTRAINT", async () => {
    writeStagedCopy();
    let deletes = 0;
    const isSecondDelete = (text: string): boolean => {
      if (!text.startsWith('delete from "device_local"')) return false;
      deletes += 1;
      return deletes === 2;
    };
    const ports = nodePorts({
      wrap: (db) =>
        failingWhen(
          failingWhen(db, {
            matches: (text) => text.startsWith('insert into "device_local"'),
            error: sqliteDriverError('SQLITE_CONSTRAINT_CHECK'),
          }),
          { matches: isSecondDelete, error: sqliteDriverError('SQLITE_IOERR') },
        ),
    });

    expect(await failureOf(check(ports))).toStrictEqual(restoreCheckFailed('R7', 'SQLITE_IOERR'));
    expect(deletes).toBe(2);
    expect(stagedDeviceLocal()).toEqual([{ key: 'device_id', value: BACKUP_DEVICE_ID }]);
    expect(ports.closes()).toBe(1);
  });
});

// ADR-0053, addendum of #421: the log of a database the app used can hold entries. So a restore that
// ends anywhere in R4 to R7 must not leave one, or its staging would count as used.
describe('checkStagedBackup: what is on disk if the app ends (#421)', () => {
  /** What sits next to and in the staged file, as a start after the end of the app finds it. */
  interface LeftOnDisk {
    readonly logBytes: number;
    readonly hasJournal: boolean;
    readonly headerPasses: boolean;
  }

  const leftOnDisk = (): LeftOnDisk => ({
    logBytes: existsSync(`${stagedPath}-wal`) ? readFileSync(`${stagedPath}-wal`).length : 0,
    hasJournal: existsSync(`${stagedPath}-journal`),
    headerPasses: isUnusedStagingHeader(
      Uint8Array.from(readFileSync(stagedPath).subarray(0, SQLITE_HEADER_BYTES)),
    ),
  });

  const NO_SIGN_OF_USE: LeftOnDisk = { logBytes: 0, hasJournal: false, headerPasses: true };

  /** Ports that look at the disk before each statement on the copy; `seen` starts with the state before R4. */
  function watchedPorts(driver: CheckCopyDriver) {
    const seen: { readonly before: string; readonly left: LeftOnDisk }[] = [];
    const ports = nodePorts({
      driver,
      wrap: (db) =>
        failingWhen(db, {
          matches: (text) => {
            seen.push({ before: text, left: leftOnDisk() });
            return false;
          },
          error: null,
        }),
    });
    return { ports, seen };
  }

  it.each<[CheckCopyDriver, number]>([
    ['better-sqlite3', 0],
    ['expo-like', 0],
    ['better-sqlite3', LATEST_VERSION],
    ['expo-like', LATEST_VERSION],
  ])(
    'leaves no log and no journal before any statement (%s, a backup at version %i)',
    async (driver, version) => {
      writeStagedCopy(version);
      const { ports, seen } = watchedPorts(driver);

      await check(ports, { manifest: manifestAt(version) });

      const isWrite = (text: string) => /^(insert|update|delete|create|alter|commit)/i.test(text);
      expect(seen.filter(({ before }) => isWrite(before)).length).toBeGreaterThan(2);
      expect(
        seen.filter(({ left }) => JSON.stringify(left) !== JSON.stringify(NO_SIGN_OF_USE)),
      ).toEqual([]);
      expect(stagedSidecars()).toEqual([]);
      expect(stagedChecks()).toEqual({ integrity: [{ integrity_check: 'ok' }], foreignKeys: [] });
    },
  );

  // Why `isUnusedStagingHeader` takes 1/1, which a restore refuses in a backup (#501).
  it('has the file format versions 1 and 1 while R7 writes, which no backup may have', async () => {
    writeStagedCopy();
    const headers: Uint8Array[] = [];
    const ports = nodePorts({
      wrap: (db) =>
        failingWhen(db, {
          matches: (text) => {
            if (text.startsWith('delete from "device_local"')) {
              headers.push(Uint8Array.from(readFileSync(stagedPath).subarray(0, 100)));
            }
            return false;
          },
          error: null,
        }),
    });

    await check(ports);

    const [header = new Uint8Array(0)] = headers;
    expect([header[WRITE_VERSION_OFFSET], header[READ_VERSION_OFFSET]]).toEqual([1, 1]);
    expect(isUnusedStagingHeader(header)).toBe(true);
    expect(checkRestoreHeader(header)).not.toBeNull();
  });

  it('leaves no log and no journal if the connection cannot be closed', async () => {
    writeStagedCopy(0);
    const client = new Database(stagedPath);
    client.pragma('trusted_schema = OFF');
    client.pragma('cell_size_check = ON');
    const openCheckCopy: OpenCheckCopy = () =>
      Promise.resolve({
        status: 'opened',
        copy: {
          header: new Uint8Array(0),
          db: drizzle({ client }),
          close: () => Promise.reject(new Error('synthetic')),
        },
      });
    try {
      expect(
        await failureOf(check(nodePorts(), { openCheckCopy, manifest: manifestAt(0) })),
      ).toMatchObject({ code: 'restore-check-failed', reason: 'not-closed' });

      expect(client.open).toBe(true);
      expect(leftOnDisk()).toEqual(NO_SIGN_OF_USE);
    } finally {
      client.close();
    }
  });

  // R12 would otherwise switch `data/home.db` itself, with a journal whose delete is not synced.
  it('hands the file over in WAL mode', async () => {
    writeStagedCopy();

    await check();

    const header = readFileSync(stagedPath);
    expect([header[WRITE_VERSION_OFFSET], header[READ_VERSION_OFFSET]]).toEqual([2, 2]);
  });

  it.each([
    ['R4', 'PRAGMA journal_mode = MEMORY'],
    ['R7', 'PRAGMA journal_mode = WAL'],
  ])('gives restore-check-failed at %s if "%s" fails there', async (step, pragma) => {
    writeStagedCopy();
    const cause = sqliteDriverError('SQLITE_BUSY');
    let isAfterTheSetup = false;
    const ports = nodePorts(
      failingOn((text) => {
        isAfterTheSetup ||= isIntegrityCheck(text);
        return isAfterTheSetup && text === pragma;
      }, cause),
    );

    expect(await failureOf(check(ports))).toStrictEqual(restoreCheckFailed(step, 'SQLITE_BUSY'));
    expect(ports.closes()).toBe(1);
  });
});

describe('checkStagedBackup: closing the staged connection', () => {
  it('gives restore-check-failed with not-closed when only the close rejects', async () => {
    writeStagedCopy();
    const closeError = new Error('synthetic close failure');

    const error = await rejectionOf(check(nodePorts({ closeError })));

    expect(error.detail).toStrictEqual({
      code: 'restore-check-failed',
      step: 'R7',
      reason: 'not-closed',
      resultCode: null,
    });
    expect(error.cause).toBe(closeError);
  });

  it('gives not-closed also for a close that rejects with null', async () => {
    writeStagedCopy();

    const error = await rejectionOf(check(nodePorts({ closeError: null })));

    expect(error.detail).toMatchObject({ code: 'restore-check-failed', reason: 'not-closed' });
    expect(error.cause).toBeInstanceOf(Error);
  });

  it('gives insufficient-storage when the close rejects with SQLITE_FULL', async () => {
    writeStagedCopy();

    expect(
      await failureOf(check(nodePorts({ closeError: sqliteDriverError('SQLITE_FULL') }))),
    ).toStrictEqual(INSUFFICIENT_STORAGE);
  });

  it('keeps the first failure and the close error as cleanupError', async () => {
    writeStagedCopy(LATEST_VERSION, (client) => {
      fillBackup(client);
      client.exec('CREATE TABLE synthetic_extra (id TEXT)');
    });
    const closeError = new Error('synthetic close failure');

    const error = await rejectionOf(check(nodePorts({ closeError })));

    expect(error.detail).toMatchObject({ code: 'backup-corrupted', reason: 'schema' });
    expect(error.cleanupError).toBe(closeError);
    expect('cause' in error).toBe(false);
  });

  it('keeps the cause of the first failure next to the close error', async () => {
    writeStagedCopy();
    const closeError = new Error('synthetic close failure');
    const busy = wrappedDriverError('SQLITE_BUSY');

    const error = await rejectionOf(
      check(nodePorts({ ...failingOn(isIntegrityCheck, busy), closeError })),
    );

    expect(error.detail).toStrictEqual(restoreCheckFailed('R4', 'SQLITE_BUSY'));
    expect(error.cause).toBe(busy);
    expect(error.cleanupError).toBe(closeError);
  });
});

describe('checkStagedBackup: every failure is a BackupErrorDetail (ADR-0014 §6)', () => {
  it('never rejects with a DatabaseError, an internal error class or a TypeError', async () => {
    writeStagedCopy();
    const failures = [
      check(nodePorts({ unhardened: true })),
      check(nodePorts(), { readStagedHeader: () => Promise.reject(new TypeError('synthetic')) }),
      check(
        nodePorts(
          failingOn(isIntegrityCheck, new DatabaseError({ code: 'read-failed', entity: 'photo' })),
        ),
      ),
    ];

    for (const failure of failures) {
      const error = await rejectionOf(failure);
      expect(error.detail.code).toBe('restore-check-failed');
    }
  });
});
