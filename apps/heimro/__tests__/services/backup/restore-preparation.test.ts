// R1–R7 of a restore over the device adapters, on real files and real SQLite in a temp folder
// (`test-support/node-expo-platform.ts`): only the platform modules are replaced. Synthetic data.
import { afterAll, afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { sql } from 'drizzle-orm';

import type { ReadableFile } from '../../../services/backup/backup-archive';
import type { BackupReport } from '../../../services/backup/backup-service';
import { createOpenCheckCopy } from '../../../services/backup/check-copy';
import { createDataLock } from '../../../services/backup/data-lock';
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
import { craftBackup, type ArchiveEntry } from '../../../test-support/crafted-backup';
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
      if (name !== 'StoredFileStat') return actual.requireNativeModule(name);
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
const { loadStoredFileStat } = jest.requireActual<
  typeof import('../../../modules/stored-file-stat')
>('../../../modules/stored-file-stat');

const PROPERTY_ID = '01900000-0000-7000-8000-0000000000a1';
const PHOTO = 'photo/01900000-0000-7000-8000-0000000000c1.jpg';
const MISSING_PHOTO = 'photo/01900000-0000-7000-8000-0000000000c2.jpg';
/** A stored path that starts like the prefix of an entry name, which must go exactly once. */
const PHOTO_IN_FILES = 'files/01900000-0000-7000-8000-0000000000c3.jpg';
const UNREFERENCED_NAME = '01900000-0000-7000-8000-0000000000c4.jpg';
const UNREFERENCED = `photo/${UNREFERENCED_NAME}`;
const NEWER_SCHEMA_VERSION = 9_999;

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
  const database = readBytesOf(copy);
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
    dataFiles: { fileStat, list: (path) => fileStat.list(path).map(({ name }) => name) },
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
          },
          picked: { open: throwing('test: must not be opened') },
        },
        failure: { code: 'restore-staging-failed', step: 'R1', source: 'internal' },
        report: { name: 'RestoreStagingError', code: 'restore-staging-failed', step: 'R1' },
      },
      'a database that is none': {
        archive: (entries) => withDatabase(entries, { data: bytesOf('no database'.repeat(20)) }),
        failure: { code: 'backup-corrupted', reason: 'header' },
        report: { name: 'BackupError', code: 'backup-corrupted', step: 'R4-R7' },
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
      });
      expect(stagedEntries()).toEqual([]);
      expect(run.reports).toEqual([expected.report]);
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

      expect(await prepareRestore(run)).toEqual({ status: 'cancelled' });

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

      expect(await prepareLeavingDataAlone(run)).toEqual({ status: 'cancelled' });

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

      expect(await prepareLeavingDataAlone(run)).toEqual({ status: 'cancelled' });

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
      expect(outcome).toMatchObject(
        cancels ? { status: 'cancelled' } : { status: 'failed', failure },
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
