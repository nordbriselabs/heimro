// R8 of a restore as it is wired for the device (#358): the real database start and slot, the backup
// steps of the manual backup and the confirmed close, over real files and real SQLite in a temp
// folder (`test-support/node-expo-platform.ts`). Only the platform modules are replaced. Synthetic
// data.
import { afterAll, afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import {
  DatabaseError,
  END_RECORDS_MAX_LENGTH,
  hasIntactEndRecord,
  STORAGE_RESERVE_BYTES,
} from '@nordbrise/home-core';
import { sql } from 'drizzle-orm';

import type { BackupReport, BackupSteps } from '../../../services/backup/backup-service';
import type { RestoreSafetyBackupOptions } from '../../../services/backup/restore-safety-backup';
import { closeBeforeSwap } from '../../../services/database/close-before-swap';
import { RestoredConnectionNotClosedError } from '../../../services/database/close-confirmed';
import {
  heldDatabase,
  holdDatabase,
  releaseDatabase,
} from '../../../services/database/live-database-slot';
import type {
  DatabaseStatus,
  OpenedDatabase,
  StartedDatabase,
  SyncDatabase,
} from '../../../services/database/start-database';
import {
  createFakeBackupExclusion,
  fileStatOverKind,
} from '../../../test-support/fake-backup-exclusion';
import {
  makeFolder,
  readBytesOf,
  removeTree,
  writeBytes,
  type NodeContainer,
} from '../../../test-support/node-expo-platform';
import { storedZip } from '../../../test-support/stored-zip';

type Platform = typeof import('../../../test-support/node-expo-platform');
type NodeSqlite = ReturnType<Platform['createNodeSqlite']>;
type NodeClient = ReturnType<NodeSqlite['openDatabaseSync']>;

/**
 * The container of the running test and whether a closed connection still answers, as if a second
 * handle kept it open. `setupResultCodes` are the SQLite result codes R8's own connections fail the
 * WAL switch of the setup with: one per open in order, the last for every later one, null for none.
 * With `heldResultCode` the start's connection fails B2's first read. The module mocks below read
 * them.
 */
const mockCurrent: {
  container: NodeContainer | null;
  answersAfterClose: boolean;
  setupResultCodes: readonly (number | null)[];
  heldResultCode: number | null;
} = {
  container: null,
  answersAfterClose: false,
  setupResultCodes: [],
  heldResultCode: null,
};
/** Set to make the native file facts impossible to load. */
const mockNative = { missing: false };

jest.mock('expo', () => {
  const actual = jest.requireActual<typeof import('expo')>('expo');
  return {
    ...actual,
    requireNativeModule: (name: string) => {
      if (name !== 'StoredFileStat' && name !== 'BackupExclusion') {
        return actual.requireNativeModule(name);
      }
      const platform = jest.requireActual<Platform>('../../../test-support/node-expo-platform');
      if (mockCurrent.container === null || mockNative.missing) throw new Error('test: no module');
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
  const sqlite = platform.createNodeSqlite(mockCurrent.container);
  const failing = (
    client: NodeClient,
    statement: string,
    codeNow: () => number | null,
  ): NodeClient => ({
    ...client,
    isInTransactionSync: () =>
      mockCurrent.answersAfterClose ? false : client.isInTransactionSync(),
    prepareSync: (source) => {
      const code = codeNow();
      if (code !== null && source.includes(statement)) {
        throw platform.expoSqliteError(code, 'test: /secret/path');
      }
      return client.prepareSync(source);
    },
  });
  const openDatabaseSync: NodeSqlite['openDatabaseSync'] = (...args) => {
    const client = sqlite.openDatabaseSync(...args);
    if (args[0] !== 'home.db') return client;
    return failing(client, 'page_count', () => mockCurrent.heldResultCode);
  };
  const openDatabaseAsync: NodeSqlite['openDatabaseAsync'] = async (...args) => {
    const client = await sqlite.openDatabaseAsync(...args);
    if (args[0] !== 'home.db') return client;
    const [code = null, ...later] = mockCurrent.setupResultCodes;
    if (later.length > 0) mockCurrent.setupResultCodes = later;
    return failing(client, 'journal_mode', () => code);
  };
  return { ...sqlite, openDatabaseSync, openDatabaseAsync };
});
jest.mock('expo-crypto', () => ({
  getRandomValues: (array: Uint8Array) => array.fill(0x5a),
}));
// A known build: with an unknown one no note counts after a restart.
jest.mock('expo-constants', () => ({
  __esModule: true,
  default: { expoConfig: { version: '1.4.0' } },
}));

const { startLiveDatabase } = jest.requireActual<
  typeof import('../../../services/database/live-database')
>('../../../services/database/live-database');
const { runLiveRestoreSafetyBackup } = jest.requireActual<
  typeof import('../../../services/backup/expo-restore-safety-backup')
>('../../../services/backup/expo-restore-safety-backup');
const { BackupArchiveError } = jest.requireActual<
  typeof import('../../../services/backup/backup-archive')
>('../../../services/backup/backup-archive');
const { runRestoreSafetyBackup } = jest.requireActual<
  typeof import('../../../services/backup/restore-safety-backup')
>('../../../services/backup/restore-safety-backup');
const { createExpoBackupSteps, createExpoManualBackupFiles } = jest.requireActual<
  typeof import('../../../services/backup/expo-backup-steps')
>('../../../services/backup/expo-backup-steps');

const PROPERTY_ID = '01900000-0000-7000-8000-0000000000a1';
const PHOTO_ID = '01900000-0000-7000-8000-0000000000c1';
const SAFETY_BYTES = Uint8Array.from([80, 75, 5, 6, 1]);
const MANUAL_FOLDER = 'backups/manual/1796083200000';
const PENDING = 'backups/safety/pending.zip';
/** In the cache; its rules and ends are in `expo-restore-blocked-note.test.ts`. */
const NOTE = 'restore-blocked.json';
const OPEN_HOME = 'open home.db';
const CLOSE_HOME = 'close home.db';
/** The free storage in every test that sets none of its own. */
const FREE = 9_000_000_000;

const FAILED_B2 = {
  status: 'failed',
  failure: { code: 'snapshot-failed', step: 'B2', reason: 'error', resultCode: null },
};

function container(): NodeContainer {
  if (mockCurrent.container === null) throw new Error('test: no container');
  return mockCurrent.container;
}

const inDocuments = (path: string): string => `${container().documents}/${path}`;

/** The real start, one photo row whose file is missing, and the earlier safety backup. */
function startWithData(): StartedDatabase {
  expect(startLiveDatabase().kind).toBe('ready');
  const held = heldDatabase();
  if (held === undefined || held.connection === null) throw new Error('test: no start');
  const { database } = held.connection;
  database.all(
    sql`INSERT INTO property (id, name, created_at, updated_at) VALUES (${PROPERTY_ID}, 'Synthetic house', 1, 1)`,
  );
  database.all(
    sql`INSERT INTO photo (id, property_id, file_path, width_px, height_px, stage, taken_at, created_at, updated_at) VALUES (${PHOTO_ID}, ${PROPERTY_ID}, ${`photo/${PHOTO_ID}.jpg`}, 4, 3, 'shell', 1, 1, 1)`,
  );
  makeFolder(inDocuments('backups'));
  makeFolder(inDocuments('backups/safety'));
  writeBytes(inDocuments('backups/safety/safety.zip'), SAFETY_BYTES);
  return held;
}

type FailedStatus = Extract<DatabaseStatus, { kind: 'failed' }>;

/** Replaces the held start by a failed one that names `connection`. */
function holdFailedStart(
  connection: OpenedDatabase | null,
  overrides: Partial<FailedStatus> = {},
): StartedDatabase {
  releaseDatabase();
  const started: StartedDatabase = {
    status: {
      kind: 'failed',
      reason: 'unexpected',
      restartRequired: false,
      storageFull: false,
      bytesNeeded: null,
      ...overrides,
    },
    connection,
    dataFolder: 'ready',
  };
  holdDatabase(started);
  return started;
}

/** Data on the device, but opening it failed at the start: no connection anywhere. */
function failedToOpen(overrides: Partial<FailedStatus> = {}): StartedDatabase {
  startWithData().connection?.close();
  return holdFailedStart(null, overrides);
}

/** Every open and close of `home.db` from now on. */
function recordHome(): string[] {
  const calls: string[] = [];
  container().beforeCall = (call) => {
    if (call === OPEN_HOME || call === CLOSE_HOME) calls.push(call);
  };
  return calls;
}

function failOnCall(failing: string): void {
  container().beforeCall = (call) => {
    if (call === failing) throw new Error('test: /secret/path');
  };
}

/** The names and bytes of the files in `data/`. */
const dataOnDisk = () =>
  entries()
    .filter((path) => path.startsWith('data/'))
    .filter((path, _index, paths) => !paths.some((other) => other.startsWith(`${path}/`)))
    .map((path) => [path, readBytesOf(inDocuments(path))]);

const run = (signal: { readonly aborted: boolean } = { aborted: false }) =>
  runLiveRestoreSafetyBackup({ signal, onStuck: () => undefined });

/** Which steps, opener or report a test replaces in the device wiring. */
interface Replaced {
  readonly wrapSteps?: (steps: BackupSteps) => BackupSteps;
  readonly loadOpener?: RestoreSafetyBackupOptions['loadOpener'];
  readonly report?: (report: BackupReport) => void;
}

function runWith(replaced: Replaced) {
  const files = createExpoManualBackupFiles();
  const signal = { aborted: false };
  return runRestoreSafetyBackup({
    files,
    signal,
    createSteps: (source) => {
      const steps = createExpoBackupSteps({ ...source, signal, onStuck: () => undefined });
      return replaced.wrapSteps?.(steps) ?? steps;
    },
    loadOpener:
      replaced.loadOpener ??
      (() => {
        throw new Error('test: nothing to open');
      }),
    blockedNote: {
      take: () => ({ kind: null, gone: true }),
      write: () => true,
      rememberOutlived: () => undefined,
    },
    isDataFolderInPlace: () => true,
    deviceBackup: {
      fileStat: fileStatOverKind((path) => files.kind(path)),
      exclusion: createFakeBackupExclusion(),
    },
    report: replaced.report ?? (() => undefined),
  });
}

/** An opened connection of a test whose close is counted. */
function countedConnection(): { readonly opened: OpenedDatabase; readonly closed: () => number } {
  let closed = 0;
  const close = (): void => {
    closed += 1;
  };
  return { opened: { database: {} as SyncDatabase, close }, closed: () => closed };
}

const entries = (): string[] => container().documentEntries();

function expectNothingWritten(): void {
  expect(entries()).not.toContain(PENDING);
  expect(entries().some((path) => path.endsWith('.partial'))).toBe(false);
  expect(entries()).not.toContain('backup-work');
}

beforeEach(() => {
  container().freeBytes = FREE;
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  const safetyZip = inDocuments('backups/safety/safety.zip');
  const keptSafetyBytes = entries().includes('backups/safety/safety.zip')
    ? readBytesOf(safetyZip)
    : null;
  container().beforeCall = () => undefined;
  container().beforeHandleCall = () => undefined;
  mockCurrent.answersAfterClose = false;
  mockCurrent.setupResultCodes = [];
  mockCurrent.heldResultCode = null;
  mockNative.missing = false;
  releaseDatabase();
  for (const close of [...container().connections]) close();
  for (const entry of entries().filter((path) => !path.includes('/'))) {
    removeTree(inDocuments(entry));
  }
  if (container().cacheEntries().includes(NOTE)) removeTree(`${container().caches}/${NOTE}`);
  jest.restoreAllMocks();
  // On every path the old safety backup is there and as it was. Checked last, so a failure here
  // leaves nothing behind for the next test.
  expect(keptSafetyBytes).toEqual(SAFETY_BYTES);
});

afterAll(() => container().remove());

describe('R8 with a connection in the slot', () => {
  it.each(['ready', 'failed'])(
    'backs up over the one of a %s start and opens none',
    async (kind) => {
      const ready = startWithData();
      const held = kind === 'ready' ? ready : holdFailedStart(ready.connection);
      const home = recordHome();

      const outcome = await run();

      expect(outcome).toEqual({
        status: 'done',
        zipPath: inDocuments(PENDING),
        missingFiles: 1,
        protectedFolders: [],
        fromOtherData: [],
        warnings: [],
        safetyBackupConnection: null,
      });
      const zip = readBytesOf(inDocuments(PENDING));
      expect(hasIntactEndRecord(zip.slice(-END_RECORDS_MAX_LENGTH), zip.length)).toBe(true);
      expect(home).toEqual([]);
      expect(heldDatabase()).toBe(held);
      expect(container().connections.size).toBe(1);
    },
  );

  it('passes on the backups it protected', async () => {
    startWithData();
    makeFolder(inDocuments('backups/manual'));
    makeFolder(inDocuments(MANUAL_FOLDER));
    writeBytes(
      inDocuments(`${MANUAL_FOLDER}/Heimro-Backup-2026-12-01.zip`),
      storedZip({ files: [`photo/${PHOTO_ID}.jpg`] }),
    );

    expect(await run()).toMatchObject({
      status: 'done',
      protectedFolders: [inDocuments(MANUAL_FOLDER)],
    });
  });

  it('ends done and passes on that a backup could not be protected', async () => {
    startWithData();
    makeFolder(inDocuments('backups/manual'));
    makeFolder(inDocuments(MANUAL_FOLDER));
    writeBytes(
      inDocuments(`${MANUAL_FOLDER}/Heimro-Backup-2026-12-01.zip`),
      storedZip({ files: [`photo/${PHOTO_ID}.jpg`] }),
    );
    failOnCall('create keep.mark');

    expect(await run()).toMatchObject({
      status: 'done',
      protectedFolders: [],
      warnings: [{ step: 'protect-backups', code: 'error', takenAt: 1_796_083_200_000 }],
    });
  });

  it('fails instead of reading a connection the slot no longer holds', async () => {
    const { connection } = startWithData();
    const outcome = await runWith({
      wrapSteps: (steps) => ({
        ...steps,
        createSnapshot: (path) => {
          holdFailedStart(connection);
          return steps.createSnapshot(path);
        },
      }),
    });

    expect(outcome).toEqual(FAILED_B2);
    expectNothingWritten();
  });

  it('ends an error outside every contract as failed, also when reporting throws', async () => {
    startWithData();
    const outcome = await runWith({
      wrapSteps: (steps) => ({
        ...steps,
        writeArchive: () => Promise.reject(new TypeError('test: a bug')),
      }),
      report: () => {
        throw new Error('test: logger');
      },
    });

    expect(outcome).toEqual(FAILED_B2);
    expectNothingWritten();
  });
});

describe('R8 after opening the database failed', () => {
  it('opens home.db once, without migrating, and hands the connection to the caller', async () => {
    const held = failedToOpen();
    const home = recordHome();

    const outcome = await run();

    expect(home).toEqual([OPEN_HOME]);
    // No `pre-migration` copy and no new start: the slot holds what it held.
    expect(entries().filter((path) => path.startsWith('snapshots/'))).toEqual([]);
    expect(heldDatabase()).toBe(held);
    if (outcome.status !== 'done') throw new Error(`test: ended ${outcome.status}`);
    expect(entries()).toContain(PENDING);
    expect(outcome.safetyBackupConnection).not.toBeNull();
    expect(container().connections.size).toBe(1);

    const reportError = jest.fn();
    const { safetyBackupConnection } = outcome;
    expect(closeBeforeSwap({ safetyBackupConnection, reportError }).outcome).toBe('closed');
    expect(home).toEqual([OPEN_HOME, CLOSE_HOME]);
    expect(container().connections.size).toBe(0);
  });

  it('never migrates an older database', async () => {
    const { connection } = startWithData();
    connection?.database.all(
      sql`DELETE FROM schema_migration WHERE version = (SELECT max(version) FROM schema_migration)`,
    );
    const versions = sql`SELECT count(*) AS count FROM schema_migration`;
    const before = connection?.database.all(versions);
    connection?.close();
    holdFailedStart(null);

    const outcome = await run();

    if (outcome.status !== 'done') throw new Error(`test: ended ${JSON.stringify(outcome)}`);
    expect(outcome.safetyBackupConnection?.database.all(versions)).toEqual(before);
    expect(entries().filter((path) => path.startsWith('snapshots/'))).toEqual([]);
  });

  it('makes R10 require a restart if the handed-over connection still answers', async () => {
    failedToOpen();
    const outcome = await run();
    if (outcome.status !== 'done') throw new Error(`test: ended ${outcome.status}`);
    mockCurrent.answersAfterClose = true;
    const reportError = jest.fn();

    const { safetyBackupConnection } = outcome;
    const closed = closeBeforeSwap({ safetyBackupConnection, reportError });

    expect(closed.outcome).toBe('restart-required');
    expect(reportError).toHaveBeenCalledWith(expect.any(RestoredConnectionNotClosedError));
  });

  it('closes the connection after a cancel right after opening', async () => {
    failedToOpen();
    const home = recordHome();
    const signal = {
      get aborted() {
        return home.includes(OPEN_HOME);
      },
    };

    expect(await run(signal)).toEqual({ status: 'cancelled' });
    expect(home).toEqual([OPEN_HOME, CLOSE_HOME]);
    expect(container().connections.size).toBe(0);
    expectNothingWritten();
  });

  it('closes the connection after too little storage', async () => {
    failedToOpen();
    const home = recordHome();
    container().freeBytes = 1_000_000;

    expect(await run()).toMatchObject({
      status: 'failed',
      failure: { code: 'snapshot-failed', step: 'B2', reason: 'storage-full' },
    });
    expect(home).toEqual([OPEN_HOME, CLOSE_HOME]);
    expectNothingWritten();
  });

  it.each([
    ['a timeout', 1, { code: 'snapshot-failed', step: 'B3', reason: 'timeout' }],
    [
      'damage on both copies',
      2,
      { code: 'snapshot-damaged', check: 'integrity', table: null, column: null, count: null },
    ],
  ] as const)('closes the connection after %s, without a fallback', async (_l, calls, detail) => {
    failedToOpen();
    const { opened, closed } = countedConnection();
    const createSnapshot = jest.fn(() => Promise.reject(new DatabaseError(detail)));

    const outcome = await runWith({
      loadOpener: () => () => Promise.resolve(opened),
      wrapSteps: (steps) => ({ ...steps, createSnapshot }),
    });

    expect(outcome).toEqual({ status: 'failed', failure: detail });
    expect(createSnapshot).toHaveBeenCalledTimes(calls);
    expect(closed()).toBe(1);
    expectNothingWritten();
  });

  it('closes the connection if the steps cannot be created', async () => {
    failedToOpen();
    const { opened, closed } = countedConnection();

    const outcome = await runWith({
      loadOpener: () => () => Promise.resolve(opened),
      wrapSteps: () => {
        throw new Error('test: wiring');
      },
    });

    expect(outcome).toEqual(FAILED_B2);
    expect(closed()).toBe(1);
  });

  it.each(['throws', 'still answers'])(
    'says that the connection may be open when closing it %s',
    async (closing) => {
      failedToOpen();
      container().freeBytes = 1_000_000;
      if (closing === 'throws') failOnCall(CLOSE_HOME);
      else mockCurrent.answersAfterClose = true;

      const outcome = await run();

      expect(outcome).toMatchObject({
        status: 'restart-required',
        ended: { status: 'failed', failure: { reason: 'storage-full' } },
        connection: { close: expect.any(Function) },
      });
      expect(console.warn).toHaveBeenCalledWith('Restore step reported', {
        name: 'RestoredConnectionNotClosedError',
        code: 'error',
        step: 'R8-reopen',
      });
    },
  );

  // ADR-0052: only SQLite's own word that it cannot read the file leads to the folder fallback.
  it.each([
    [OPEN_HOME, 'open'],
    ['lstat home.db', 'file-facts'],
    ['realpath home.db', 'file-facts'],
  ])(
    'fails without a fallback after an error without a result code (%s), and names the kind',
    async (call, kind) => {
      failedToOpen();
      const before = entries();
      const data = dataOnDisk();
      failOnCall(call);

      expect(await run()).toEqual({
        ...FAILED_B2,
        unreadable: { kind, bytesAvailable: FREE },
        restartFirst: true,
      });
      expect(dataOnDisk()).toEqual(data);
      expect(container().connections.size).toBe(0);
      expect(entries()).toEqual(before);
      expect(JSON.stringify(jest.mocked(console.warn).mock.calls)).not.toContain('secret');
    },
  );

  it('never creates a missing home.db, and offers no fallback for it', async () => {
    failedToOpen();
    removeTree(inDocuments('data/home.db'));

    expect(await run()).toEqual(FAILED_B2);
    expect(entries()).not.toContain('data/home.db');
  });

  it('ends as storage-full, without a fallback, if storage runs out while reopening', async () => {
    failedToOpen();
    const home = recordHome();
    mockCurrent.setupResultCodes = [13];

    expect(await run()).toEqual({
      status: 'failed',
      failure: {
        code: 'snapshot-failed',
        step: 'B2',
        reason: 'storage-full',
        bytesNeeded: STORAGE_RESERVE_BYTES,
      },
    });
    expect(home).toEqual([OPEN_HOME, CLOSE_HOME]);
    expectNothingWritten();
    expect(JSON.stringify(jest.mocked(console.warn).mock.calls)).not.toContain('secret');
  });

  // 10 and 14 can also be full storage, 7 and 8 also damage; none of them is evidence of damage.
  it.each([
    [5, 'SQLITE_BUSY'],
    [7, 'SQLITE_NOMEM'],
    [8, 'SQLITE_READONLY'],
    [10, 'SQLITE_IOERR'],
    [14, 'SQLITE_CANTOPEN'],
    [19, 'SQLITE_CONSTRAINT'],
  ])('fails without a fallback after result code %s, and names it', async (code, resultCode) => {
    failedToOpen();
    const home = recordHome();
    mockCurrent.setupResultCodes = [code];

    expect(await run()).toEqual({
      status: 'failed',
      failure: { code: 'snapshot-failed', step: 'B2', reason: 'error', resultCode },
      unreadable: { kind: `setup:${resultCode}`, bytesAvailable: FREE },
      restartFirst: true,
    });
    expect(home).toEqual([OPEN_HOME, CLOSE_HOME]);
    expect(container().connections.size).toBe(0);
    expectNothingWritten();
  });

  // ADR-0052, addendum point 1: one of the two codes has to come twice, on two connections.
  it.each([
    ['SQLITE_CORRUPT twice', [11, 11]],
    ['SQLITE_NOTADB twice', [26, 26]],
    ['SQLITE_CORRUPT, then SQLITE_NOTADB', [11, 26]],
    ['SQLITE_NOTADB, then SQLITE_CORRUPT', [26, 11]],
  ])('offers the folder fallback after %s, and opens no third time', async (_name, codes) => {
    failedToOpen();
    const before = dataOnDisk();
    const home = recordHome();
    mockCurrent.setupResultCodes = [...codes, null];

    expect(await run()).toEqual({ status: 'folder-fallback-offered', reason: 'no-handle' });
    expect(home).toEqual([OPEN_HOME, CLOSE_HOME, OPEN_HOME, CLOSE_HOME]);
    expect(container().connections.size).toBe(0);
    expect(dataOnDisk()).toEqual(before);
    expectNothingWritten();
  });

  // No `unreadable` either: nothing may offer to set `data/` aside while the entry is there.
  it.each([PENDING, `${PENDING}.partial`])(
    'offers no fallback next to %s, and names nothing unreadable',
    async (path) => {
      failedToOpen();
      const foreign = storedZip();
      writeBytes(inDocuments(path), foreign);
      const before = entries();
      const home = recordHome();
      mockCurrent.setupResultCodes = [11];

      expect(await run()).toEqual({
        status: 'failed',
        failure: { code: 'snapshot-failed', step: 'B2', reason: 'target-exists' },
      });
      expect(home).toEqual([]);
      expect(entries()).toEqual(before);
      expect(readBytesOf(inDocuments(path))).toEqual(foreign);
    },
  );

  it.each([11, 26])('goes on with the safety backup if code %s does not return', async (code) => {
    failedToOpen();
    const home = recordHome();
    mockCurrent.setupResultCodes = [code, null];

    const outcome = await run();

    if (outcome.status !== 'done') throw new Error(`test: ended ${outcome.status}`);
    expect(outcome.safetyBackupConnection).not.toBeNull();
    expect(home).toEqual([OPEN_HOME, CLOSE_HOME, OPEN_HOME]);
    expect(container().connections.size).toBe(1);
    expect(entries()).toContain(PENDING);
  });

  it.each([
    [13, { failure: { reason: 'storage-full', bytesNeeded: STORAGE_RESERVE_BYTES } }],
    [
      10,
      {
        failure: { reason: 'error', resultCode: 'SQLITE_IOERR' },
        unreadable: { kind: 'setup:SQLITE_IOERR', bytesAvailable: FREE },
        restartFirst: true,
      },
    ],
  ])('ends with the second failure if it is another one (code %s)', async (code, expected) => {
    failedToOpen();
    const home = recordHome();
    mockCurrent.setupResultCodes = [11, code];

    expect(await run()).toEqual({
      status: 'failed',
      ...expected,
      failure: { code: 'snapshot-failed', step: 'B2', ...expected.failure },
    });
    expect(home).toEqual([OPEN_HOME, CLOSE_HOME, OPEN_HOME, CLOSE_HOME]);
    expectNothingWritten();
  });

  it('names nothing of the first try if the second ends for another reason', async () => {
    failedToOpen();
    const home = recordHome();
    const record = container().beforeCall;
    mockCurrent.setupResultCodes = [11];
    container().beforeCall = (call) => {
      record(call);
      if (call === CLOSE_HOME) removeTree(inDocuments('data/home.db'));
    };

    expect(await run()).toEqual(FAILED_B2);
    // The second try found no file to open.
    expect(home).toEqual([OPEN_HOME, CLOSE_HOME]);
  });

  it('measures the free storage before closing the connection frees some', async () => {
    failedToOpen();
    mockCurrent.setupResultCodes = [14];
    container().freeBytes = 5;
    container().beforeCall = (call) => {
      if (call === CLOSE_HOME) container().freeBytes = FREE;
    };

    expect(await run()).toHaveProperty('unreadable.bytesAvailable', 5);
    expect(container().freeBytes).toBe(FREE);
  });

  // The three failures that full storage can show as. The note decides whether the next R8 counts it.
  const maybeFullStorage: [string, () => void][] = [
    ['open', () => failOnCall(OPEN_HOME)],
    ['setup:SQLITE_IOERR', () => (mockCurrent.setupResultCodes = [10])],
    ['setup:SQLITE_CANTOPEN', () => (mockCurrent.setupResultCodes = [14])],
  ];

  it.each(maybeFullStorage)('writes a note about %s with enough storage', async (kind, make) => {
    failedToOpen();
    make();
    container().freeBytes = STORAGE_RESERVE_BYTES;

    expect(await run()).toHaveProperty('unreadable.kind', kind);
    expect(container().cacheEntries()).toEqual([NOTE]);
  });

  describe.each([STORAGE_RESERVE_BYTES - 1, null])('with %s bytes of free storage', (free) => {
    it.each(maybeFullStorage)('writes no note about %s', async (kind, make) => {
      failedToOpen();
      make();
      container().freeBytes = free;

      expect(await run()).toMatchObject({
        unreadable: { kind, bytesAvailable: free },
        restartFirst: false,
      });
      expect(container().cacheEntries()).toEqual([]);
    });
  });

  it('asks for a restart if the second connection could not be shown closed', async () => {
    failedToOpen();
    const corrupt = new DatabaseError({
      code: 'connection-setup-failed',
      reason: 'error',
      resultCode: 'SQLITE_CORRUPT',
    });
    const open = jest
      .fn<() => Promise<OpenedDatabase>>()
      .mockRejectedValueOnce(corrupt)
      .mockRejectedValueOnce(new RestoredConnectionNotClosedError());

    expect(await runWith({ loadOpener: () => open })).toEqual({
      status: 'restart-required',
      ended: FAILED_B2,
      connection: null,
    });
    expect(open).toHaveBeenCalledTimes(2);
  });

  it('fails without a fallback if a setup value does not read back', async () => {
    failedToOpen();
    const refused = new DatabaseError({
      code: 'connection-setup-failed',
      reason: 'journal-mode',
      actual: 'delete',
    });

    expect(await runWith({ loadOpener: () => () => Promise.reject(refused) })).toEqual(FAILED_B2);
  });

  it.each([13, 11])('ends cancelled if opening fails with code %s after a cancel', async (code) => {
    failedToOpen();
    mockCurrent.setupResultCodes = [code];
    const home = recordHome();
    const signal = {
      get aborted() {
        return home.includes(OPEN_HOME);
      },
    };

    expect(await run(signal)).toEqual({ status: 'cancelled' });
    expect(home).toEqual([OPEN_HOME, CLOSE_HOME]);
  });

  it.each([
    ['closes', false, { status: 'folder-fallback-offered', reason: 'no-handle' }],
    ['does not close', true, { status: 'restart-required', ended: FAILED_B2, connection: null }],
  ])('after a failed setup whose connection %s', async (_label, answers, expected) => {
    failedToOpen();
    // No SQLite file, so the connection setup fails on the open connection.
    removeTree(inDocuments('data/home.db'));
    writeBytes(inDocuments('data/home.db'), new Uint8Array(4096).fill(0x41));
    mockCurrent.answersAfterClose = answers;
    const home = recordHome();

    expect(await run()).toEqual(expected);
    // Never opened again while the first connection may be open.
    const once = [OPEN_HOME, CLOSE_HOME];
    expect(home).toEqual(answers ? once : [...once, ...once]);
    expect(container().connections.size).toBe(0);
    expectNothingWritten();
  });

  it('fails without a fallback if the file facts cannot be loaded', async () => {
    failedToOpen();
    const home = recordHome();
    mockNative.missing = true;

    expect(await run()).toEqual(FAILED_B2);
    expect(home).toEqual([]);
  });
});

// ADR-0052, addendum point 5.
describe('R8 after a start that failed in the connection setup', () => {
  /** The slot holds the start's open connection, with a status that says its setup failed. */
  function holdFailedSetup(): StartedDatabase {
    return holdFailedStart(startWithData().connection, { reason: 'connection-setup-failed' });
  }

  /** `ending` is as expected, and the start's connection is still open and in the slot. */
  async function expectHeldKept(start: () => ReturnType<typeof run>, ending: object) {
    const held = heldDatabase();
    const home = recordHome();
    expect(await start()).toMatchObject(ending);
    expect(home).toEqual([]);
    expect(heldDatabase()).toBe(held);
    expect(container().connections.size).toBe(1);
  }

  it('prefers a safety backup on the held connection', async () => {
    holdFailedSetup();

    await expectHeldKept(run, { status: 'done', safetyBackupConnection: null });
  });

  it('offers the fallback for a file that is no database, after the real start', async () => {
    makeFolder(inDocuments('backups'));
    makeFolder(inDocuments('backups/safety'));
    writeBytes(inDocuments('backups/safety/safety.zip'), SAFETY_BYTES);
    makeFolder(inDocuments('data'));
    writeBytes(inDocuments('data/home.db'), new Uint8Array(4096).fill(0x41));
    expect(startLiveDatabase()).toMatchObject({ reason: 'connection-setup-failed' });
    const held = heldDatabase();
    expect(held?.connection).not.toBeNull();
    const before = dataOnDisk();
    const home = recordHome();

    expect(await run()).toEqual({ status: 'folder-fallback-offered', reason: 'no-handle' });

    expect(home).toEqual([CLOSE_HOME, OPEN_HOME, CLOSE_HOME, OPEN_HOME, CLOSE_HOME]);
    expect(heldDatabase()).toEqual({ ...held, connection: null });
    expect(container().connections.size).toBe(0);
    expect(dataOnDisk()).toEqual(before);
    expectNothingWritten();
  });

  it.each([
    ['damage', 11],
    ['another error', 10],
  ])('backs up over a new connection if B2 ends with %s', async (_label, code) => {
    const held = holdFailedSetup();
    mockCurrent.heldResultCode = code;
    const home = recordHome();

    const outcome = await run();

    if (outcome.status !== 'done') throw new Error(`test: ended ${outcome.status}`);
    expect(home).toEqual([CLOSE_HOME, OPEN_HOME]);
    expect(entries()).toContain(PENDING);
    expect(heldDatabase()).toEqual({ ...held, connection: null });
    const { safetyBackupConnection } = outcome;
    expect(safetyBackupConnection).not.toBeNull();
    expect(closeBeforeSwap({ safetyBackupConnection, reportError: jest.fn() }).outcome).toBe(
      'closed',
    );
    expect(container().connections.size).toBe(0);
  });

  it('ends with the failure of the reopening, and leaves nothing open', async () => {
    holdFailedSetup();
    mockCurrent.heldResultCode = 11;
    mockCurrent.setupResultCodes = [10];
    const home = recordHome();

    expect(await run()).toMatchObject({
      status: 'failed',
      failure: { step: 'B2', reason: 'error', resultCode: 'SQLITE_IOERR' },
      unreadable: { kind: 'setup:SQLITE_IOERR', bytesAvailable: FREE },
    });
    expect(home).toEqual([CLOSE_HOME, OPEN_HOME, CLOSE_HOME]);
    expect(heldDatabase()?.connection).toBeNull();
    expectNothingWritten();
  });

  it.each(['throws', 'still answers'])(
    'asks for a restart, locks the slot and opens nothing if closing %s',
    async (closing) => {
      const held = holdFailedSetup();
      mockCurrent.heldResultCode = 11;
      const calls: string[] = [];
      container().beforeCall = (call) => {
        calls.push(call);
        if (closing === 'throws' && call === CLOSE_HOME) throw new Error('test: /secret/path');
      };
      mockCurrent.answersAfterClose = closing === 'still answers';

      expect(await run()).toEqual({
        status: 'restart-required',
        ended: { status: 'failed', failure: expect.objectContaining({ code: 'snapshot-damaged' }) },
        connection: held.connection,
      });

      expect(calls).toContain(CLOSE_HOME);
      expect(calls).not.toContain(OPEN_HOME);
      expect(heldDatabase()).toEqual({
        ...held,
        status: { ...held.status, restartRequired: true },
      });
      expect(console.warn).toHaveBeenCalledWith('Restore step reported', {
        name: 'RestoredConnectionNotClosedError',
        code: 'error',
        step: 'R8-reopen',
      });
      expectNothingWritten();
    },
  );

  it('keeps the connection if B2 fails at a file in data/files/', async () => {
    holdFailedSetup();
    // A file where the folder belongs: the database reads fine, the stored files do not.
    writeBytes(inDocuments('data/files'), SAFETY_BYTES);

    await expectHeldKept(run, { ...FAILED_B2, unreadable: { kind: 'stored-files' } });
    expectNothingWritten();
  });

  it('keeps the connection if there is too little storage', async () => {
    holdFailedSetup();
    container().freeBytes = 1_000_000;

    await expectHeldKept(run, { status: 'failed', failure: { reason: 'storage-full' } });
  });

  it('keeps the connection after a cancel', async () => {
    holdFailedSetup();
    mockCurrent.heldResultCode = 11;

    await expectHeldKept(() => run({ aborted: true }), { status: 'cancelled' });
  });

  it.each([
    [
      'an error in B3',
      { code: 'snapshot-failed', step: 'B3', reason: 'error', resultCode: 'SQLITE_CORRUPT' },
    ],
    ['a leftover in the way', { code: 'snapshot-failed', step: 'B2', reason: 'target-exists' }],
    [
      'damage that B3 found in the copy',
      { code: 'snapshot-damaged', check: 'integrity', table: null, column: null, count: null },
    ],
  ] as const)('keeps the connection after %s', async (_label, detail) => {
    holdFailedSetup();
    const createSnapshot = () => Promise.reject(new DatabaseError(detail));

    await expectHeldKept(() => runWith({ wrapSteps: (steps) => ({ ...steps, createSnapshot }) }), {
      status: 'failed',
      failure: detail,
    });
  });

  it('keeps the connection of a start that failed later than the setup', async () => {
    holdFailedStart(startWithData().connection, { reason: 'migration-failed' });
    mockCurrent.heldResultCode = 11;

    await expectHeldKept(run, { status: 'failed', failure: { code: 'snapshot-damaged' } });
  });

  it('closes nothing if the slot holds another start by then', async () => {
    const { connection } = holdFailedSetup();
    const home = recordHome();
    let other: StartedDatabase | undefined;

    const outcome = await runWith({
      wrapSteps: (steps) => ({
        ...steps,
        createSnapshot: (path) => {
          other = holdFailedStart(connection, { reason: 'connection-setup-failed' });
          return steps.createSnapshot(path);
        },
      }),
    });

    expect(outcome).toEqual(FAILED_B2);
    expect(home).toEqual([]);
    expect(heldDatabase()).toBe(other);
  });
});

// ADR-0052, addendum point 5: only an error of B2 itself lets R8 close the start's connection.
describe('R8 after a start that failed in the connection setup, and an error without the database', () => {
  const holdFailedSetup = () =>
    holdFailedStart(startWithData().connection, { reason: 'connection-setup-failed' });

  it.each(['createSnapshot', 'writeArchive', 'readBack'] as const)(
    'keeps the connection after an unexpected error in %s',
    async (step) => {
      const held = holdFailedSetup();
      const home = recordHome();

      const outcome = await runWith({
        wrapSteps: (steps) => ({
          ...steps,
          [step]: () => Promise.reject(new TypeError('test: a bug')),
        }),
      });

      expect(outcome).toEqual(FAILED_B2);
      expect(home).toEqual([]);
      expect(heldDatabase()).toBe(held);
      expect(container().connections.size).toBe(1);
      expectNothingWritten();
    },
  );

  it('opens its own connection, closes it and fails if backup-work/ cannot be created', async () => {
    const held = holdFailedSetup();
    const home: string[] = [];
    container().beforeCall = (call) => {
      if (call === OPEN_HOME || call === CLOSE_HOME) home.push(call);
      if (call === 'create backup-work') throw new Error('test: /secret/path');
    };

    expect(await run()).toEqual(FAILED_B2);

    expect(home).toEqual([CLOSE_HOME, OPEN_HOME, CLOSE_HOME]);
    expect(heldDatabase()).toEqual({ ...held, connection: null });
    expect(container().connections.size).toBe(0);
    expectNothingWritten();
    // Closing moves the WAL into home.db, so the row is compared, not the bytes.
    container().beforeCall = () => undefined;
    releaseDatabase();
    expect(startLiveDatabase().kind).toBe('ready');
    expect(heldDatabase()?.connection?.database.all(sql`SELECT id FROM photo`)).toEqual([
      { id: PHOTO_ID },
    ]);
  });
});

// ADR-0052, addendum point 3, kind `stored-files`.
describe('R8 when a file in data/files/ cannot be read', () => {
  const PHOTO = `${PHOTO_ID}.jpg`;
  const PHOTO_BYTES = Uint8Array.from([1, 2, 3, 4]);

  type Hook = 'beforeCall' | 'beforeHandleCall';

  function writePhoto(): void {
    makeFolder(inDocuments('data/files'));
    makeFolder(inDocuments('data/files/photo'));
    writeBytes(inDocuments(`data/files/photo/${PHOTO}`), PHOTO_BYTES);
  }

  /** Fails `call` on the runs `from` to `to`, counted from 1; returns how often it was made. */
  function failRuns(hook: Hook, call: string, from: number, to = Infinity): () => number {
    let count = 0;
    container()[hook] = (made) => {
      if (made !== call) return;
      count += 1;
      if (count >= from && count <= to) throw new Error('test: /secret/path');
    };
    return () => count;
  }

  /** `data/` without SQLite's `-shm`, whose read marks change with every read and hold no data. */
  const dataWithoutShm = () => dataOnDisk().filter(([path]) => path !== 'data/home.db-shm');

  const unreadable = { kind: 'stored-files', bytesAvailable: FREE };

  // B2 and B4 look the photo up once each; B6 and B7 open and read it once each.
  it.each([
    ['B2', 'beforeCall', `lstat ${PHOTO}`, 1],
    ['B2', 'beforeCall', `realpath ${PHOTO}`, 1],
    ['B4', 'beforeCall', `lstat ${PHOTO}`, 2],
    ['B6', 'beforeHandleCall', `open ${PHOTO}`, 1],
    ['B6', 'beforeHandleCall', `read ${PHOTO}`, 1],
    ['B6', 'beforeHandleCall', `size ${PHOTO}`, 1],
    ['B7', 'beforeHandleCall', `size ${PHOTO}`, 2],
    ['B7', 'beforeHandleCall', `open ${PHOTO}`, 2],
    ['B7', 'beforeHandleCall', `read ${PHOTO}`, 2],
  ] as const)('says so after %s (%s, %s, from call %i)', async (step, hook, call, from) => {
    startWithData();
    writePhoto();
    const before = dataWithoutShm();
    const count = failRuns(hook, call, from);

    const outcome = await run();

    expect(outcome).toMatchObject({ status: 'failed', failure: { step, reason: 'error' } });
    expect(outcome).toHaveProperty('unreadable', unreadable);
    expect(count()).toBe(from + 1);
    expect(JSON.stringify(outcome)).not.toContain(PHOTO_ID);
    expect(dataWithoutShm()).toEqual(before);
    expectNothingWritten();
  });

  it.each([
    ['beforeCall', `lstat ${PHOTO}`],
    ['beforeHandleCall', `read ${PHOTO}`],
  ] as const)('stays silent if the second try works (%s %s)', async (hook, call) => {
    startWithData();
    writePhoto();
    failRuns(hook, call, 1, 1);

    const outcome = await run();

    expect(outcome.status).toBe('failed');
    expect(outcome).not.toHaveProperty('unreadable');
  });

  it('says so if data/files/ is a file', async () => {
    startWithData();
    writeBytes(inDocuments('data/files'), PHOTO_BYTES);

    expect(await run()).toEqual({ ...FAILED_B2, unreadable, restartFirst: true });
  });

  it('says so over a connection of its own, and closes that first', async () => {
    failedToOpen();
    writePhoto();
    const calls: string[] = [];
    container().beforeCall = (call) => calls.push(call);
    container().beforeHandleCall = (call) => {
      calls.push(call);
      if (call === `read ${PHOTO}`) throw new Error('test: /secret/path');
    };

    expect(await run()).toMatchObject({ status: 'failed', unreadable });

    expect(calls.lastIndexOf(`read ${PHOTO}`)).toBeGreaterThan(calls.lastIndexOf(CLOSE_HOME));
    expect(container().connections.size).toBe(0);
  });

  it('keeps the connection of a start that failed in the setup', async () => {
    const { connection } = startWithData();
    const held = holdFailedStart(connection, { reason: 'connection-setup-failed' });
    writePhoto();
    failRuns('beforeCall', `lstat ${PHOTO}`, 1);

    expect(await run()).toEqual({ ...FAILED_B2, unreadable, restartFirst: true });
    expect(heldDatabase()).toBe(held);
    expect(container().connections.size).toBe(1);
  });

  it('measures the free storage before it deletes the partial files', async () => {
    startWithData();
    writePhoto();
    let reads = 0;
    container().beforeHandleCall = (call) => {
      if (call !== `read ${PHOTO}`) return;
      reads += 1;
      if (reads === 1) return;
      if (reads === 2) container().freeBytes = 5;
      throw new Error('test: /secret/path');
    };
    container().beforeCall = (call) => {
      if (call.startsWith('delete ') || call.startsWith('unlink ')) container().freeBytes = FREE;
    };

    expect(await run()).toHaveProperty('unreadable.bytesAvailable', 5);
    expect(container().freeBytes).toBe(FREE);
  });

  // Nothing here fails while it looks at or reads a stored file.
  it.each([
    'write pending.zip.partial',
    'open pending.zip.partial',
    'open database.sqlite',
    'read database.sqlite',
    'read pending.zip.partial',
  ])('stays silent if "%s" fails', async (call) => {
    startWithData();
    writePhoto();
    const count = failRuns('beforeHandleCall', call, 1);

    const outcome = await run();

    expect(count()).toBe(1);
    expect(outcome).toMatchObject({ status: 'failed', failure: { reason: 'error' } });
    expect(outcome).not.toHaveProperty('unreadable');
  });

  it('stays silent if the native module does not load', async () => {
    startWithData();
    writePhoto();
    mockNative.missing = true;

    expect(await run()).toEqual(FAILED_B2);
  });

  it('stays silent if an unexpected error follows the failed read', async () => {
    startWithData();
    writePhoto();
    failRuns('beforeHandleCall', `read ${PHOTO}`, 1);

    const outcome = await runWith({
      wrapSteps: (steps) => ({
        ...steps,
        writeArchive: (snapshot, path) =>
          steps.writeArchive(snapshot, path).catch(() => {
            throw new TypeError('test: a bug');
          }),
      }),
    });

    expect(outcome).toEqual(FAILED_B2);
  });

  it('stays silent if the file changed, whatever else failed', async () => {
    startWithData();
    writePhoto();
    failRuns('beforeHandleCall', `read ${PHOTO}`, 1);
    const changed = { code: 'archive-failed', step: 'B6', reason: 'file-changed' } as const;

    const outcome = await runWith({
      wrapSteps: (steps) => ({
        ...steps,
        writeArchive: (snapshot, path) =>
          steps.writeArchive(snapshot, path).catch(() => {
            throw new BackupArchiveError(changed);
          }),
      }),
    });

    expect(outcome).toEqual({ status: 'failed', failure: changed });
  });

  it('ends cancelled if the user cancels during the second try', async () => {
    startWithData();
    writePhoto();
    const signal = { aborted: false };
    let opened = 0;
    container().beforeHandleCall = (call) => {
      if (call === `open ${PHOTO}`) {
        opened += 1;
        signal.aborted = opened === 2;
      }
      if (call === `read ${PHOTO}`) throw new Error('test: /secret/path');
    };

    expect(await run(signal)).toEqual({ status: 'cancelled' });
    expect(opened).toBe(2);
  });
});

describe('R8 where no connection may be opened', () => {
  it.each(['data-folder-unexpected', 'restore-recovery-failed'] as const)(
    'fails and opens nothing after %s',
    async (reason) => {
      failedToOpen({ reason });
      const home = recordHome();

      expect(await run()).toEqual(FAILED_B2);
      expect(home).toEqual([]);
      expectNothingWritten();
    },
  );

  it('fails and opens nothing before the first start', async () => {
    failedToOpen();
    releaseDatabase();
    const home = recordHome();

    expect(await run()).toEqual(FAILED_B2);
    expect(home).toEqual([]);
  });

  it.each(['names one', 'names none'])(
    'asks for a restart if the start requires one and %s',
    async (named) => {
      const { connection } = startWithData();
      const kept = named === 'names one' ? connection : null;
      holdFailedStart(kept, { restartRequired: true });
      const home = recordHome();

      const outcome = await run();

      expect(outcome).toEqual({ status: 'restart-required', ended: FAILED_B2, connection: kept });
      expect(home).toEqual([]);
      expectNothingWritten();
    },
  );
});
