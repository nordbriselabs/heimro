// R1–R7 of a restore over the device adapters, on real files and real SQLite in a temp folder
// (`test-support/node-expo-platform.ts`): only the platform modules are replaced. Synthetic data.
import { afterAll, afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { runMigrations, setUpConnection } from '@nordbrise/home-core';
import { sql, type SQLWrapper } from 'drizzle-orm';
import { SQLiteSyncDialect } from 'drizzle-orm/sqlite-core';
import type { SQLiteDatabase } from 'expo-sqlite';

import type { ReadableFile } from '../../../services/backup/backup-archive';
import type { BackupReport } from '../../../services/backup/backup-service';
import { createOpenCheckCopy } from '../../../services/backup/check-copy';
import { createDataLock } from '../../../services/backup/data-lock';
import { runLeftoverCleanup } from '../../../services/backup/leftover-cleanup';
import {
  classifyRestoreMarker,
  encodeRestoreMarker,
} from '../../../services/backup/restore-marker';
import {
  prepareRestore,
  type PrepareRestoreOptions,
  type RestorePreparationOutcome,
} from '../../../services/backup/restore-preparation';
import { createNobleSha256 } from '../../../services/backup/sha256';
import { heldDatabase, releaseDatabase } from '../../../services/database/live-database-slot';
import { craftBackup, inWalMode, type ArchiveEntry } from '../../../test-support/crafted-backup';
import { createFakeBackupExclusion } from '../../../test-support/fake-backup-exclusion';
import {
  makeFolder,
  makeLink,
  readBytesOf,
  removeTree,
  writeBytes,
  type NodeContainer,
} from '../../../test-support/node-expo-platform';

type Platform = typeof import('../../../test-support/node-expo-platform');

/** The container of the running test; the module mocks below read it on every call. */
const mockCurrent: { container: NodeContainer | null } = { container: null };

jest.mock('expo', () => {
  const actual = jest.requireActual<typeof import('expo')>('expo');
  return {
    ...actual,
    requireNativeModule: (name: string) => {
      if (name !== 'StoredFileStat' && name !== 'BackupExclusion') {
        return actual.requireNativeModule(name);
      }
      const platform = jest.requireActual<Platform>('../../../test-support/node-expo-platform');
      if (mockCurrent.container === null) throw new Error('test: no container');
      return platform.createNodeNativeModules(mockCurrent.container)(name);
    },
  };
});
jest.mock('expo-file-system', () => {
  const platform = jest.requireActual<Platform>('../../../test-support/node-expo-platform');
  mockCurrent.container ??= platform.createNodeContainer();
  return platform.createNodeFileSystem(mockCurrent.container);
});
jest.mock('expo-sqlite', () => {
  const platform = jest.requireActual<Platform>('../../../test-support/node-expo-platform');
  mockCurrent.container ??= platform.createNodeContainer();
  return platform.createNodeSqlite(mockCurrent.container);
});
jest.mock('expo-crypto', () => ({
  getRandomValues: (array: Uint8Array) => array.fill(0x5a),
}));

const { startLiveDatabase } = jest.requireActual<
  typeof import('../../../services/database/live-database')
>('../../../services/database/live-database');
const { createExpoOpenCheckCopy, openExpoScratchDatabase, readDatabaseHeader } = jest.requireActual<
  typeof import('../../../services/backup/expo-check-copy')
>('../../../services/backup/expo-check-copy');
const { createExpoStagingFiles } = jest.requireActual<
  typeof import('../../../services/backup/expo-staging-files')
>('../../../services/backup/expo-staging-files');
const { createExpoLeftoverFiles } = jest.requireActual<
  typeof import('../../../services/backup/expo-leftover-files')
>('../../../services/backup/expo-leftover-files');
const { createExpoSupportDataFiles } = jest.requireActual<
  typeof import('../../../services/backup/expo-support-data')
>('../../../services/backup/expo-support-data');
const { runLiveRestoreSafetyBackup } = jest.requireActual<
  typeof import('../../../services/backup/expo-restore-safety-backup')
>('../../../services/backup/expo-restore-safety-backup');
const { loadStoredFileStat } = jest.requireActual<
  typeof import('../../../modules/stored-file-stat')
>('../../../modules/stored-file-stat');

const { drizzle } =
  jest.requireActual<typeof import('drizzle-orm/expo-sqlite')>('drizzle-orm/expo-sqlite');
const { openDatabaseSync } = jest.requireMock<{
  openDatabaseSync(name: string, options: undefined, directory: string): SQLiteDatabase;
}>('expo-sqlite');

const dialect = new SQLiteSyncDialect();
/** The SQL text of `query`, with `?` for every value. */
const sqlTextOf = (query: SQLWrapper | string): string =>
  typeof query === 'string' ? query : dialect.sqlToQuery(query.getSQL()).sql;

const PROPERTY_ID = '01900000-0000-7000-8000-0000000000a1';
const PHOTO = 'photo/01900000-0000-7000-8000-0000000000c1.jpg';
const MISSING_PHOTO = 'photo/01900000-0000-7000-8000-0000000000c2.jpg';
/** A stored path that starts like the prefix of an entry name, which must go exactly once. */
const PHOTO_IN_FILES = 'files/01900000-0000-7000-8000-0000000000c3.jpg';
const UNREFERENCED_NAME = '01900000-0000-7000-8000-0000000000c4.jpg';
const UNREFERENCED = `photo/${UNREFERENCED_NAME}`;
const NEWER_SCHEMA_VERSION = 9_999;

/** A cancel after which no check connection can be open, so the staging is gone. */
const CANCELLED_AND_CLOSED = { status: 'cancelled', connectionMayBeOpen: false };

const bytesOf = (text: string): Uint8Array => Uint8Array.from(text, (char) => char.charCodeAt(0));
const PHOTO_BYTES = bytesOf('synthetic photo');
const OTHER_PHOTO_BYTES = bytesOf('another synthetic photo');
const UNREFERENCED_BYTES = bytesOf('no row names this one');

function container(): NodeContainer {
  if (mockCurrent.container === null) throw new Error('test: no container');
  return mockCurrent.container;
}

const inDocuments = (path: string): string => `${container().documents}/${path}`;
const staged = (path: string): string => inDocuments(`restore-staging/${path}`);

function liveDatabase() {
  const connection = heldDatabase()?.connection;
  if (connection == null) throw new Error('test: no connection');
  return connection.database;
}

/** The schema version of the live database, which is the app's latest. */
function liveSchemaVersion(): number {
  const [row] = liveDatabase().all<{ readonly version: number }>(
    sql`SELECT max(version) AS version FROM schema_migration`,
  );
  if (row === undefined) throw new Error('test: no migration');
  return row.version;
}

/** The live data, and a backup of it as B2–B8 would write it, but with one unreferenced file. */
function liveDataAndBackup(): { readonly entries: readonly ArchiveEntry[] } {
  startLiveDatabase();
  const live = liveDatabase();
  live.all(
    sql`INSERT INTO property (id, name, created_at, updated_at) VALUES (${PROPERTY_ID}, 'Synthetic house', 1, 1)`,
  );
  [PHOTO, MISSING_PHOTO, PHOTO_IN_FILES].forEach((path) => {
    const id = path.slice(path.lastIndexOf('/') + 1, -'.jpg'.length);
    live.all(
      sql`INSERT INTO photo (id, property_id, file_path, width_px, height_px, stage, taken_at, created_at, updated_at) VALUES (${id}, ${PROPERTY_ID}, ${path}, 4, 3, 'shell', 1, 1, 1)`,
    );
  });
  makeFolder(inDocuments('data/files'));
  makeFolder(inDocuments('data/files/photo'));
  writeBytes(inDocuments(`data/files/${PHOTO}`), PHOTO_BYTES);

  const copy = `${container().root}/copy.db`;
  live.all(sql`VACUUM INTO ${copy}`);
  const database = inWalMode(readBytesOf(copy));
  removeTree(copy);
  // Written after the backup, so only R7 can bring it into the staged copy.
  live.all(sql`INSERT INTO device_local (key, value) VALUES ('last_backup_at', '42')`);
  return {
    entries: [
      { name: 'database.sqlite', data: database },
      { name: `files/${PHOTO_IN_FILES}`, data: OTHER_PHOTO_BYTES },
      { name: `files/${PHOTO}`, data: PHOTO_BYTES },
      { name: `files/${UNREFERENCED}`, data: UNREFERENCED_BYTES },
    ],
  };
}

const goodBackup = (entries: readonly ArchiveEntry[]): Uint8Array =>
  craftBackup(entries, { schemaVersion: liveSchemaVersion(), missingFiles: [MISSING_PHOTO] });

/** Every file in `data/` with its bytes; `-shm` holds only the read marks of SQLite. */
function dataState(): readonly (readonly [string, string])[] {
  return container()
    .documentEntries()
    .filter((path) => path.startsWith('data/') && !path.endsWith('-shm'))
    .map((path) => {
      const isFile = loadStoredFileStat().lstat(inDocuments(path))?.type === 'file';
      return [path, isFile ? readBytesOf(inDocuments(path)).join() : 'folder'];
    });
}

const stagedEntries = (): string[] =>
  container()
    .documentEntries()
    .filter((path) => path.startsWith('restore-staging'));

/** Open handles of the picked file. */
let openPicked = 0;

/** The options over the device adapters for `archive`, collecting every report. */
function options(archive: Uint8Array, overrides: Partial<PrepareRestoreOptions> = {}) {
  const fileStat = loadStoredFileStat();
  const reports: BackupReport[] = [];
  const base: PrepareRestoreOptions = {
    picked: {
      open: (): ReadableFile => {
        openPicked += 1;
        let offset = 0;
        return {
          size: archive.length,
          get offset() {
            return offset;
          },
          set offset(value: number | null) {
            offset = value ?? 0;
          },
          readBytes: (length) => {
            const chunk = archive.slice(offset, offset + length);
            offset += chunk.length;
            return Promise.resolve(chunk);
          },
          close: () => {
            openPicked -= 1;
          },
        };
      },
    },
    stagingFiles: createExpoStagingFiles(fileStat),
    cleanupFiles: createExpoLeftoverFiles(loadStoredFileStat),
    dataFiles: createExpoSupportDataFiles(() => fileStat),
    createSha256: createNobleSha256,
    availableDiskSpace: () => container().freeBytes,
    backupExclusion: createFakeBackupExclusion(),
    signal: { aborted: false },
    liveDatabase,
    readStagedHeader: readDatabaseHeader,
    createOpenCheckCopy: createExpoOpenCheckCopy,
    openScratchDatabase: openExpoScratchDatabase,
    clock: { now: () => new Date(1_700_000_000_000) },
    onStuck: () => {
      throw new Error('test: no stuck check expected');
    },
    report: (report) => reports.push(report),
  };
  return { ...base, ...overrides, reports };
}

/**
 * The device's access to `data/`, with `paths` below the document directory whose facts cannot be
 * read. As on the device, the native listing fails for a folder that holds one of them.
 */
function dataWithUnreadable(...paths: readonly string[]): PrepareRestoreOptions['dataFiles'] {
  const files = createExpoSupportDataFiles();
  const unreadable = paths.map(inDocuments);
  return {
    fileStat: {
      lstat: (path) => {
        if (unreadable.includes(path)) throw new Error(`EIO at ${path}`);
        return files.fileStat.lstat(path);
      },
      realpath: (path) => files.fileStat.realpath(path),
    },
    list: (path) => {
      if (unreadable.some((entry) => entry.slice(0, entry.lastIndexOf('/')) === path)) {
        throw new Error(`EIO in ${path}`);
      }
      return files.list(path);
    },
    listPossiblyIncomplete: (path) => files.listPossiblyIncomplete(path),
  };
}

/** Calls of the platform, with the open connections at the time of each. */
function recordCalls(): { readonly call: string; readonly connections: number }[] {
  const calls: { call: string; connections: number }[] = [];
  container().beforeCall = (call) =>
    void calls.push({ call, connections: container().connections.size });
  return calls;
}

/** Runs the preparation and checks what holds on every path: `data/` and the connections. */
async function prepareLeavingDataAlone(
  run: PrepareRestoreOptions,
): Promise<RestorePreparationOutcome> {
  const before = dataState();
  const connectionsBefore = container().connections.size;
  container().changes.length = 0;
  const previousHook = container().beforeCall;
  const openAtDelete: number[] = [];
  container().beforeCall = (call) => {
    if (call === 'delete home.db') openAtDelete.push(container().connections.size);
    previousHook(call);
  };

  const outcome = await prepareRestore(run);

  container().beforeCall = () => undefined;
  expect(dataState()).toEqual(before);
  expect(container().changes.filter((path) => path.startsWith(inDocuments('data')))).toEqual([]);
  expect(container().connections.size).toBe(connectionsBefore);
  // The staged database was only deleted once its connection was closed.
  expect(openAtDelete.every((open) => open === connectionsBefore)).toBe(true);
  expect(openPicked).toBe(0);
  return outcome;
}

beforeEach(() => {
  // The database start logs what it reports in development builds, which Jest is.
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
  container().freeBytes = 10_000_000_000;
  openPicked = 0;
});

afterEach(() => {
  container().beforeCall = () => undefined;
  releaseDatabase()?.connection?.close();
  for (const close of [...container().connections]) close();
  for (const entry of container()
    .documentEntries()
    .filter((path) => !path.includes('/'))) {
    removeTree(inDocuments(entry));
  }
  jest.restoreAllMocks();
});

afterAll(() => container().remove());

describe('prepareRestore', () => {
  it('leaves the checked backup in restore-staging/ with the content of the marker', async () => {
    const { entries } = liveDataAndBackup();
    const progress: [number, number][] = [];
    const run = options(goodBackup(entries), {
      onProgress: (copied, total) => progress.push([copied, total]),
    });

    const outcome = await prepareLeavingDataAlone(run);

    // Stored paths: the prefix `files/` of the entry names is gone, exactly once. The unreferenced
    // file is not listed.
    expect(outcome).toEqual({
      status: 'prepared',
      files: [
        { path: PHOTO_IN_FILES, size: OTHER_PHOTO_BYTES.length },
        { path: PHOTO, size: PHOTO_BYTES.length },
      ],
      missingFiles: [MISSING_PHOTO],
    });
    if (outcome.status !== 'prepared') return;
    for (const { path, size } of outcome.files) {
      expect(readBytesOf(staged(`files/${path}`))).toHaveLength(size);
    }
    const marker = { createdAt: 1, safety: 'zip', ...outcome } as const;
    expect(classifyRestoreMarker(encodeRestoreMarker(marker)).status).toBe('valid');

    // Closed, so no file of SQLite is next to it; the unreferenced file is deleted.
    expect(stagedEntries()).toEqual([
      'restore-staging',
      'restore-staging/files',
      'restore-staging/files/files',
      `restore-staging/files/${PHOTO_IN_FILES}`,
      'restore-staging/files/photo',
      `restore-staging/files/${PHOTO}`,
      'restore-staging/home.db',
    ]);
    const total = entries.reduce((sum, { data }) => sum + data.length, 0);
    expect(progress[0]).toEqual([0, total]);
    expect(progress.at(-1)).toEqual([total, total]);
    expect(run.reports).toEqual([]);
  });

  it.each([
    ['takes the device_local rows over from the live connection', true],
    ['takes no device_local rows over without a live connection', false],
  ])('%s', async (_, withLive) => {
    const { entries } = liveDataAndBackup();
    const archive = goodBackup(entries);
    const liveRows = liveDatabase().all(sql`SELECT key, value FROM device_local ORDER BY key`);
    const run = options(archive, withLive ? {} : { liveDatabase: () => null });

    expect(await prepareLeavingDataAlone(run)).toMatchObject({ status: 'prepared' });

    const { openDatabaseSync } =
      jest.requireMock<ReturnType<Platform['createNodeSqlite']>>('expo-sqlite');
    const connection = openDatabaseSync('home.db', undefined, inDocuments('restore-staging'));
    const rows = await connection.getAllAsync('SELECT key, value FROM device_local ORDER BY key');
    connection.closeSync();
    expect(liveRows).toContainEqual({ key: 'last_backup_at', value: '42' });
    expect(rows).toEqual(withLive ? liveRows : []);
  });

  it('estimates the safety backup first, then stages, then checks', async () => {
    const { entries } = liveDataAndBackup();
    const order: string[] = [];
    const base = options(goodBackup(entries));
    const run: PrepareRestoreOptions = {
      ...base,
      dataFiles: {
        ...base.dataFiles,
        list: (path) => {
          order.push('estimate');
          return base.dataFiles.list(path);
        },
      },
      picked: {
        open: () => {
          order.push('stage');
          return base.picked.open();
        },
      },
      liveDatabase: () => {
        order.push('check');
        return liveDatabase();
      },
    };

    expect(await prepareLeavingDataAlone(run)).toMatchObject({ status: 'prepared' });

    expect([...new Set(order)]).toEqual(['estimate', 'stage', 'check']);
    expect(order.at(-1)).toBe('check');
  });

  describe('a failure keeps its code, deletes the staging and changes no data', () => {
    interface Failure {
      readonly archive?: (entries: readonly ArchiveEntry[]) => Uint8Array;
      readonly overrides?: Partial<PrepareRestoreOptions>;
      readonly failure: object;
      readonly report: BackupReport;
    }
    const withDatabase = (entries: readonly ArchiveEntry[], database: Partial<ArchiveEntry>) =>
      goodBackup(entries.map((entry, index) => (index === 0 ? { ...entry, ...database } : entry)));
    const throwing = (message: string) => (): never => {
      throw new Error(message);
    };
    const failures: Readonly<Record<string, Failure>> = {
      'a foreign file': {
        archive: () => bytesOf('this is no backup'.repeat(20)),
        failure: { code: 'backup-not-recognized' },
        report: { name: 'RestoreStagingFailure', code: 'backup-not-recognized', step: 'R1' },
      },
      'a newer backup': {
        archive: (entries) => craftBackup(entries, { schemaVersion: NEWER_SCHEMA_VERSION }),
        failure: { code: 'backup-newer', schemaVersion: NEWER_SCHEMA_VERSION },
        report: { name: 'RestoreStagingFailure', code: 'backup-newer', step: 'R1' },
      },
      'too little storage': {
        overrides: { availableDiskSpace: () => 1_000 },
        failure: { code: 'insufficient-storage', bytesAvailable: 1_000 },
        report: { name: 'RestoreStagingFailure', code: 'insufficient-storage', step: 'R1' },
      },
      'a wrong digest': {
        archive: (entries) => withDatabase(entries, { sha256: 'f'.repeat(64) }),
        failure: { code: 'backup-corrupted', reason: 'hash' },
        report: { name: 'RestoreStagingFailure', code: 'backup-corrupted', step: 'R3' },
      },
      'a picked file that is gone': {
        overrides: { picked: { open: throwing('gone') } },
        failure: { code: 'restore-staging-failed', step: 'R1', source: 'picked-file' },
        report: { name: 'RestoreStagingError', code: 'restore-staging-failed', step: 'R1' },
      },
      'an unreadable data folder': {
        overrides: {
          dataFiles: {
            fileStat: { lstat: throwing('EIO'), realpath: throwing('EIO') },
            list: throwing('EIO'),
            listPossiblyIncomplete: throwing('EIO'),
          },
          picked: { open: throwing('test: must not be opened') },
        },
        failure: { code: 'restore-staging-failed', step: 'R1', source: 'internal' },
        report: { name: 'RestoreStagingError', code: 'restore-staging-failed', step: 'R1' },
      },
      'a database that is none': {
        archive: (entries) => withDatabase(entries, { data: bytesOf('no database'.repeat(20)) }),
        failure: { code: 'backup-corrupted', reason: 'header' },
        report: { name: 'RestoreStagingFailure', code: 'backup-corrupted', step: 'R2' },
      },
      'a referenced file the backup does not hold': {
        archive: (entries) => craftBackup(entries, { schemaVersion: liveSchemaVersion() }),
        failure: { code: 'backup-corrupted', reason: 'file-reference' },
        report: { name: 'BackupError', code: 'backup-corrupted', step: 'R4-R7' },
      },
      'full storage during the check': {
        overrides: {
          openScratchDatabase: () => {
            // As expo-sqlite reports `SQLITE_FULL` (home-core's `driver-error.ts`).
            const full = new Error('Error code 13: database or disk is full');
            throw Object.assign(full, { code: 'ERR_INTERNAL_SQLITE_ERROR' });
          },
        },
        failure: { code: 'insufficient-storage', bytesAvailable: null },
        report: { name: 'BackupError', code: 'insufficient-storage', step: 'R4-R7' },
      },
      'a check that fails for another reason': {
        overrides: { openScratchDatabase: throwing('no scratch database') },
        failure: { code: 'restore-check-failed', step: 'R4', reason: 'error' },
        report: { name: 'BackupError', code: 'restore-check-failed', step: 'R4' },
      },
      'a live connection that cannot be asked for': {
        overrides: { liveDatabase: throwing('broken slot') },
        failure: { code: 'restore-check-failed', step: 'R4', reason: 'error', resultCode: null },
        report: { name: 'Error', code: 'restore-check-failed', step: 'R4' },
      },
    };

    it.each(Object.keys(failures))('%s', async (name) => {
      const expected = failures[name];
      if (expected === undefined) throw new Error('unreachable');
      const { entries } = liveDataAndBackup();
      const archive = (expected.archive ?? goodBackup)(entries);
      const run = options(archive, expected.overrides);

      const outcome = await prepareLeavingDataAlone(run);

      expect(outcome).toEqual({
        status: 'failed',
        failure: expect.objectContaining(expected.failure),
        connectionMayBeOpen: false,
      });
      expect(stagedEntries()).toEqual([]);
      expect(run.reports).toEqual([expected.report]);
    });
  });

  // ADR-0030, addendum of #383: over real files, with the safety backup (R8) that comes next.
  describe('something in data/ that cannot be measured', () => {
    const INCOMPLETE = {
      name: 'SafetyBackupEstimateIncomplete',
      code: 'estimate-incomplete',
      step: 'R1',
    };
    const FAILED_R1 = {
      status: 'failed',
      failure: { code: 'restore-staging-failed', step: 'R1', source: 'internal' },
      connectionMayBeOpen: false,
    };
    const DATABASE_FILES = ['data/home.db', 'data/home.db-wal'];

    /** R8 as the restore runs it after R1–R7. */
    async function safetyBackup() {
      const before = dataState();
      const outcome = await runLiveRestoreSafetyBackup({
        signal: { aborted: false },
        onStuck: () => undefined,
      });
      expect(dataState()).toEqual(before);
      return outcome;
    }

    /** R1's `bytesNeeded` for `dataFiles`, from a run without any free storage. */
    async function bytesNeededAtR1(
      archive: Uint8Array,
      dataFiles: PrepareRestoreOptions['dataFiles'],
    ): Promise<number> {
      const outcome = await prepareLeavingDataAlone(
        options(archive, { dataFiles, availableDiskSpace: () => 0 }),
      );
      if (outcome.status !== 'failed' || outcome.failure.code !== 'insufficient-storage') {
        throw new Error('test: R1 found enough storage');
      }
      return outcome.failure.bytesNeeded;
    }

    beforeEach(() => {
      jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    });

    it.each([
      ['home.db', ['data/home.db']],
      ['a stored file', [`data/files/${PHOTO}`]],
      ['data/files/', ['data/files']],
    ])('%s: is reported and does not stop the restore', async (_, unreadable) => {
      const { entries } = liveDataAndBackup();
      const run = options(goodBackup(entries), { dataFiles: dataWithUnreadable(...unreadable) });

      expect(await prepareLeavingDataAlone(run)).toMatchObject({ status: 'prepared' });

      expect(run.reports).toEqual([INCOMPLETE]);
      // The failure passed: R8 reads everything and makes a normal safety backup.
      expect(await safetyBackup()).toMatchObject({ status: 'done' });
    });

    it('still finds too little storage for the lower bound, to the byte', async () => {
      const { entries } = liveDataAndBackup();
      const archive = goodBackup(entries);
      const dataFiles = dataWithUnreadable(...DATABASE_FILES);
      const bytesNeeded = await bytesNeededAtR1(archive, dataFiles);
      const withFree = (bytes: number) =>
        options(archive, { dataFiles, availableDiskSpace: () => bytes });

      const tooLittle = withFree(bytesNeeded - 1);
      expect(await prepareLeavingDataAlone(tooLittle)).toEqual({
        status: 'failed',
        failure: {
          code: 'insufficient-storage',
          bytesNeeded,
          bytesAvailable: bytesNeeded - 1,
        },
        connectionMayBeOpen: false,
      });
      expect(stagedEntries()).toEqual([]);
      expect(tooLittle.reports).toEqual([
        INCOMPLETE,
        { name: 'RestoreStagingFailure', code: 'insufficient-storage', step: 'R1' },
      ]);

      expect(await prepareLeavingDataAlone(withFree(bytesNeeded))).toMatchObject({
        status: 'prepared',
      });
    });

    // Without the photo, not even the copy of B2 fits; with it, the copy fits exactly, and the
    // archive of B5 does not.
    it.each([
      [
        'B2',
        [...DATABASE_FILES, `data/files/${PHOTO}`],
        { code: 'snapshot-failed', step: 'B2', reason: 'storage-full' },
      ],
      ['B5', DATABASE_FILES, { code: 'insufficient-storage' }],
    ])('%s finds the missing storage that R1 left out', async (_, unreadable, failure) => {
      const { entries } = liveDataAndBackup();
      const archive = goodBackup(entries);
      const dataFiles = dataWithUnreadable(...unreadable);
      const bytesNeeded = await bytesNeededAtR1(archive, dataFiles);
      const run = options(archive, { dataFiles, availableDiskSpace: () => bytesNeeded });
      expect(await prepareLeavingDataAlone(run)).toMatchObject({ status: 'prepared' });

      // What R1 found, less what R2 staged.
      container().freeBytes = bytesNeeded - entries.reduce((sum, { data }) => sum + data.length, 0);

      expect(await safetyBackup()).toMatchObject({ status: 'failed', failure });

      expect(container().documentEntries()).not.toContain('backups/safety/pending.zip');
    });

    it('data/ itself, only at the first try: that one ends at R1, the next one prepares', async () => {
      const { entries } = liveDataAndBackup();
      const archive = goodBackup(entries);

      const first = options(archive, { dataFiles: dataWithUnreadable('data') });
      expect(await prepareLeavingDataAlone(first)).toEqual(FAILED_R1);
      expect(stagedEntries()).toEqual([]);

      const second = options(archive);
      expect(await prepareLeavingDataAlone(second)).toMatchObject({ status: 'prepared' });
      expect(second.reports).toEqual([]);
    });

    it.each([
      ['a link', FAILED_R1],
      ['a file', FAILED_R1],
      ['missing', { status: 'prepared' }],
    ])('data/ is %s', async (kind, expected) => {
      const { entries } = liveDataAndBackup();
      const archive = goodBackup(entries);
      releaseDatabase()?.connection?.close();
      removeTree(inDocuments('data'));
      makeFolder(inDocuments('elsewhere'));
      if (kind === 'a link') makeLink(inDocuments('data'), inDocuments('elsewhere'));
      if (kind === 'a file') writeBytes(inDocuments('data'), PHOTO_BYTES);
      const run = options(archive, { liveDatabase: () => null });

      expect(await prepareLeavingDataAlone(run)).toMatchObject(expected);

      expect(container().documentEntries().includes('data')).toBe(kind !== 'missing');
      expect(run.reports).toEqual(
        kind === 'missing'
          ? []
          : [{ name: 'RestoreStagingError', code: 'restore-staging-failed', step: 'R1' }],
      );
    });
  });

  describe('a file without a row', () => {
    it('fails in R6 and deletes the staging when it cannot be deleted', async () => {
      const { entries } = liveDataAndBackup();
      const run = options(goodBackup(entries));
      let failed = false;
      container().beforeCall = (call) => {
        if (failed || call !== `delete ${UNREFERENCED_NAME}`) return;
        failed = true;
        throw new Error(`EIO at ${staged(UNREFERENCED)}`);
      };

      expect(await prepareLeavingDataAlone(run)).toEqual({
        status: 'failed',
        failure: { code: 'restore-check-failed', step: 'R6', reason: 'error', resultCode: null },
        connectionMayBeOpen: false,
      });

      expect(failed).toBe(true);
      expect(stagedEntries()).toEqual([]);
      expect(run.reports).toEqual([
        { name: 'BackupError', code: 'restore-check-failed', step: 'R6' },
      ]);
    });

    it('is never deleted through a link, and the staging is left for the cleanup', async () => {
      const { entries } = liveDataAndBackup();
      const run = options(goodBackup(entries), {
        liveDatabase: () => {
          // After R3, before R6: the staged file becomes a link to a photo of the live data.
          removeTree(staged(`files/${UNREFERENCED}`));
          makeLink(staged(`files/${UNREFERENCED}`), inDocuments(`data/files/${PHOTO}`));
          return liveDatabase();
        },
      });

      expect(await prepareLeavingDataAlone(run)).toMatchObject({
        status: 'failed',
        failure: { code: 'restore-check-failed', step: 'R6' },
      });

      expect(readBytesOf(inDocuments(`data/files/${PHOTO}`))).toEqual(PHOTO_BYTES);
      expect(stagedEntries()).toContain('restore-staging/home.db');
      expect(run.reports).toEqual([
        { name: 'EntryTypeRefusedError', code: 'error', step: 'restore-staging-cleanup' },
        { name: 'BackupError', code: 'restore-check-failed', step: 'R6' },
      ]);
    });
  });

  describe('a cancel', () => {
    it('before the start reads nothing', async () => {
      const { entries } = liveDataAndBackup();
      const calls = recordCalls();
      const run = options(goodBackup(entries), { signal: { aborted: true } });

      expect(await prepareRestore(run)).toEqual(CANCELLED_AND_CLOSED);

      expect(calls).toEqual([]);
    });

    it('in the middle of R2 deletes the staging and opens no database', async () => {
      const { entries } = liveDataAndBackup();
      const signal = { aborted: false };
      const calls = recordCalls();
      const run = options(goodBackup(entries), {
        signal,
        onProgress: (copied) => {
          if (copied > 0) signal.aborted = true;
        },
      });

      expect(await prepareLeavingDataAlone(run)).toEqual(CANCELLED_AND_CLOSED);

      expect(calls.filter(({ call }) => call.startsWith('open '))).toEqual([]);
      expect(stagedEntries()).toEqual([]);
      expect(run.reports).toEqual([]);
    });

    it.each([
      ['a check that passes', {}],
      [
        'a check that fails',
        {
          openScratchDatabase: () => {
            throw new Error('no scratch database');
          },
        },
      ],
    ])('during R4–R7 takes effect after %s', async (_, overrides) => {
      const { entries } = liveDataAndBackup();
      const signal = { aborted: false };
      const calls = recordCalls();
      const run = options(goodBackup(entries), {
        signal,
        liveDatabase: () => {
          signal.aborted = true;
          return liveDatabase();
        },
        ...overrides,
      });

      expect(await prepareLeavingDataAlone(run)).toEqual(CANCELLED_AND_CLOSED);

      const names = calls.map(({ call }) => call);
      expect(names).toContain('open home.db');
      expect(names.indexOf('delete home.db')).toBeGreaterThan(names.indexOf('close home.db'));
      expect(stagedEntries()).toEqual([]);
      expect(run.reports).toEqual([]);
    });
  });

  describe('a check connection that cannot be closed', () => {
    const KEPT = {
      name: 'RestoreStagingKept',
      code: 'check-not-closed',
      step: 'restore-staging-cleanup',
    };

    it.each([
      ['fails', false],
      ['is cancelled', true],
    ])('keeps the staging for the leftover cleanup when it %s', async (_, cancels) => {
      const { entries } = liveDataAndBackup();
      const before = dataState();
      const signal = { aborted: false };
      const run = options(goodBackup(entries), { signal });
      container().beforeCall = (call) => {
        if (call !== 'close home.db') return;
        signal.aborted = cancels;
        throw new Error('close failed');
      };

      const outcome = await prepareRestore(run);

      const failure = { code: 'restore-check-failed', step: 'R7', reason: 'not-closed' };
      // The caller learns it from the outcome, and lets no restore start in this process (#363).
      expect(outcome).toMatchObject(
        cancels
          ? { status: 'cancelled', connectionMayBeOpen: true }
          : { status: 'failed', failure, connectionMayBeOpen: true },
      );
      expect(stagedEntries()).toContain('restore-staging/home.db');
      expect(dataState()).toEqual(before);
      expect(run.reports).toEqual(
        cancels
          ? [KEPT]
          : [KEPT, { name: 'BackupError', code: 'restore-check-failed', step: 'R7' }],
      );
    });
  });

  // ADR-0053, addendum of #421. The database never got its first page, for example because storage was
  // full, and the restore ends after it has written to its own copy.
  describe('that ends after it wrote to the staging, on a new device with an empty home.db', () => {
    const OLDEST_VERSION = 0;

    /** A backup of a device whose app had the oldest schema, with a photo no row names. */
    function oldBackup(): Uint8Array {
      const path = `${container().root}/old.db`;
      const client = openDatabaseSync('old.db', undefined, container().root);
      const db = drizzle(client);
      setUpConnection(db);
      runMigrations(db, {
        clock: { now: () => new Date(1) },
        copyBeforeMigrating: { kind: 'none' },
        targetVersion: OLDEST_VERSION,
      });
      client.closeSync();
      const database = readBytesOf(path);
      removeTree(path);
      return craftBackup(
        [
          { name: 'database.sqlite', data: database },
          { name: `files/${UNREFERENCED}`, data: UNREFERENCED_BYTES },
        ],
        { schemaVersion: OLDEST_VERSION, missingFiles: [] },
      );
    }

    function newDevice(): void {
      makeFolder(inDocuments('data'));
      writeBytes(inDocuments('data/home.db'), new Uint8Array());
    }

    /**
     * The opener of the device, whose process ends right after the first statements that match
     * `last` one after the other: nothing reaches SQLite any more, also no ROLLBACK and no close.
     */
    function endingAfter(...last: readonly RegExp[]): PrepareRestoreOptions['createOpenCheckCopy'] {
      return (events) => {
        const open = createExpoOpenCheckCopy(events);
        return async (path) => {
          const opened = await open(path);
          if (opened.status !== 'opened') return opened;
          let seen = 0;
          const call =
            (method: 'run' | 'all') =>
            (query: SQLWrapper | string): unknown => {
              const next = last[seen];
              if (next === undefined) throw new Error('test: the app has ended');
              const result = opened.copy.db[method](query);
              if (next.test(sqlTextOf(query))) seen += 1;
              return result;
            };
          const db = new Proxy(opened.copy.db, {
            get: (target, property, receiver) =>
              property === 'run' || property === 'all'
                ? call(property)
                : Reflect.get(target, property, receiver),
          });
          const close = (): Promise<void> => {
            events.onNotClosed();
            return Promise.reject(new Error('test: the app has ended'));
          };
          return { status: 'opened', copy: { ...opened.copy, db, close } };
        };
      };
    }

    const cleanUp = () =>
      runLeftoverCleanup({
        files: createExpoLeftoverFiles(loadStoredFileStat),
        now: () => 1_700_000_000_000,
        reportError: (error) => {
          throw error;
        },
        snapshotWritesSettled: () => true,
      });

    const setAside = (): string[] =>
      container()
        .documentEntries()
        .filter((path) => path.startsWith('data.') && !path.includes('/'));

    it.each<[string, Partial<PrepareRestoreOptions>]>([
      [
        'in the middle of a migration of R5',
        { createOpenCheckCopy: endingAfter(/^insert into .?schema_migration/i) },
      ],
      ['after a migration of R5 was committed', { createOpenCheckCopy: endingAfter(/^commit/i) }],
      [
        'after R7 deleted the rows of the backup',
        { createOpenCheckCopy: endingAfter(/^delete from .?device_local/i) },
      ],
      [
        'between the commit of R7 and the close',
        { createOpenCheckCopy: endingAfter(/^delete from .?device_local/i, /^commit/i) },
      ],
      ['because the connection cannot be closed', {}],
    ])('leaves the next restore and the next start free: %s', async (_label, overrides) => {
      const archive = oldBackup();
      newDevice();
      container().beforeCall = (call) => {
        if (call === 'close home.db') throw new Error('close failed');
      };
      const run = options(archive, { liveDatabase: () => null, ...overrides });

      expect(await prepareRestore(run)).toMatchObject({ status: 'failed' });
      container().beforeCall = () => undefined;
      expect(stagedEntries()).toContain(`restore-staging/files/${UNREFERENCED}`);
      const stagedDatabase = readBytesOf(staged('home.db'));

      expect(cleanUp()).toBe('done');

      expect(setAside()).toEqual(['data.damaged-1700000000000-unused']);
      // Nothing was deleted for it (ADR-0055 §4).
      expect(readBytesOf(inDocuments(`${setAside()[0]}/home.db`))).toEqual(stagedDatabase);
      expect(await prepareRestore(options(archive, { liveDatabase: () => null }))).toMatchObject({
        status: 'prepared',
      });
      startLiveDatabase();
      expect(heldDatabase()?.status.kind).toBe('ready');
    });

    it('still counts data as used whose entries are only in the log, also without a number', async () => {
      startLiveDatabase();
      liveDatabase().all(
        sql`INSERT INTO property (id, name, created_at, updated_at) VALUES (${PROPERTY_ID}, 'Synthetic house', 1, 1)`,
      );
      // What a power loss can bring back: the used folder has the name of the staging again.
      const used = ['home.db', 'home.db-wal'].map(
        (name) => [name, readBytesOf(inDocuments(`data/${name}`))] as const,
      );
      expect(used[1]?.[1].length).toBeGreaterThan(0);
      releaseDatabase()?.connection?.close();
      removeTree(inDocuments('data'));
      newDevice();
      makeFolder(inDocuments('restore-staging'));
      for (const [name, bytes] of used) writeBytes(staged(name), bytes);

      expect(cleanUp()).toBe('done');

      expect(setAside()).toEqual(['data.damaged-1700000000000']);
      startLiveDatabase();
      expect(heldDatabase()?.status).toMatchObject({
        kind: 'failed',
        reason: 'data-folder-unexpected',
      });
      for (const [name, bytes] of used) {
        expect(readBytesOf(inDocuments(`data.damaged-1700000000000/${name}`))).toEqual(bytes);
      }
    });
  });

  it('says that a check hangs, deletes nothing and keeps the data lock', async () => {
    const { entries } = liveDataAndBackup();
    const lock = createDataLock();
    const closeAsync = jest.fn(() => Promise.resolve());
    let settled = false;
    let endLoad = (): void => undefined;
    const load = new Promise<void>((resolve) => (endLoad = resolve));
    const stuck = new Promise<void>((resolve) => {
      const run = options(goodBackup(entries), {
        onStuck: () => resolve(),
        createOpenCheckCopy: (events) =>
          createOpenCheckCopy({
            ...events,
            readHeader: readDatabaseHeader,
            openConnection: () =>
              Promise.resolve({
                connection: {
                  runAsync: () => Promise.resolve(),
                  getFirstAsync: () => load,
                  interruptSync: () => undefined,
                  closeAsync,
                },
                db: liveDatabase(),
              }),
            timing: { schemaLoadTimeoutMs: 5, interruptIntervalMs: 60_000, gracePeriodMs: 5 },
          }),
      });
      void lock
        .runExclusive(() => prepareRestore(run), { blocksWrites: true })
        .finally(() => {
          settled = true;
        });
    });

    const expectHeld = async (): Promise<void> => {
      await new Promise<void>((resolve) => setTimeout(resolve, 20));
      expect(settled).toBe(false);
      expect(lock.isBusy()).toBe(true);
      expect(lock.writesBlocked()).toBe(true);
      expect(stagedEntries()).toContain('restore-staging/home.db');
    };
    await stuck;
    await expectHeld();
    expect(closeAsync).not.toHaveBeenCalled();

    // The load ends after all: its connection is closed, but the app waits for a restart already.
    endLoad();
    await expectHeld();
    expect(closeAsync).toHaveBeenCalledTimes(1);
  });
});
