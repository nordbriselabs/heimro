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

/**
 * The container of the running test, whether a closed connection still answers, as if a second
 * handle kept it open, and the SQLite result code R8's connection fails the WAL switch of the setup
 * with; the module mocks below read them on every call.
 */
const mockCurrent: {
  container: NodeContainer | null;
  answersAfterClose: boolean;
  setupResultCode: number | null;
} = {
  container: null,
  answersAfterClose: false,
  setupResultCode: null,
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
  const openDatabaseAsync: NodeSqlite['openDatabaseAsync'] = async (...args) => {
    const client = await sqlite.openDatabaseAsync(...args);
    const isInTransactionSync = () =>
      mockCurrent.answersAfterClose ? false : client.isInTransactionSync();
    const prepareSync: typeof client.prepareSync = (source) => {
      if (mockCurrent.setupResultCode !== null && source.includes('journal_mode')) {
        throw platform.expoSqliteError(mockCurrent.setupResultCode, 'test: /secret/path');
      }
      return client.prepareSync(source);
    };
    return { ...client, isInTransactionSync, prepareSync };
  };
  return { ...sqlite, openDatabaseAsync };
});
jest.mock('expo-crypto', () => ({
  getRandomValues: (array: Uint8Array) => array.fill(0x5a),
}));

const { startLiveDatabase } = jest.requireActual<
  typeof import('../../../services/database/live-database')
>('../../../services/database/live-database');
const { runLiveRestoreSafetyBackup } = jest.requireActual<
  typeof import('../../../services/backup/expo-restore-safety-backup')
>('../../../services/backup/expo-restore-safety-backup');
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
const OPEN_HOME = 'open home.db';
const CLOSE_HOME = 'close home.db';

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
    createSteps: (liveDatabase) => {
      const steps = createExpoBackupSteps({ liveDatabase, signal, onStuck: () => undefined });
      return replaced.wrapSteps?.(steps) ?? steps;
    },
    loadOpener:
      replaced.loadOpener ??
      (() => {
        throw new Error('test: nothing to open');
      }),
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
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  const safetyZip = inDocuments('backups/safety/safety.zip');
  const keptSafetyBytes = entries().includes('backups/safety/safety.zip')
    ? readBytesOf(safetyZip)
    : null;
  container().beforeCall = () => undefined;
  container().freeBytes = 10_000_000_000;
  mockCurrent.answersAfterClose = false;
  mockCurrent.setupResultCode = null;
  mockNative.missing = false;
  releaseDatabase();
  for (const close of [...container().connections]) close();
  for (const entry of entries().filter((path) => !path.includes('/'))) {
    removeTree(inDocuments(entry));
  }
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

  it('passes on that protecting failed', async () => {
    startWithData();
    makeFolder(inDocuments('backups/manual'));
    makeFolder(inDocuments(MANUAL_FOLDER));
    writeBytes(
      inDocuments(`${MANUAL_FOLDER}/Heimro-Backup-2026-12-01.zip`),
      storedZip({ files: [`photo/${PHOTO_ID}.jpg`] }),
    );
    failOnCall('create keep.mark');

    expect(await run()).toMatchObject({
      status: 'failed',
      failure: { code: 'archive-failed', step: 'B8' },
      protectingFailed: { takenAt: 1_796_083_200_000 },
    });
    expectNothingWritten();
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
      expect(console.warn).toHaveBeenCalledWith('Backup step reported', {
        name: 'RestoredConnectionNotClosedError',
        code: 'error',
        step: 'R8-reopen',
      });
    },
  );

  // ADR-0052: only SQLite's own word that it cannot read the file leads to the folder fallback.
  it.each([OPEN_HOME, 'lstat home.db'])(
    'fails without a fallback after an error without a result code (%s)',
    async (call) => {
      failedToOpen();
      const before = entries();
      failOnCall(call);

      expect(await run()).toEqual(FAILED_B2);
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
    mockCurrent.setupResultCode = 13;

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
    mockCurrent.setupResultCode = code;

    expect(await run()).toEqual({
      status: 'failed',
      failure: { code: 'snapshot-failed', step: 'B2', reason: 'error', resultCode },
    });
    expect(container().connections.size).toBe(0);
    expectNothingWritten();
  });

  it.each([
    ['SQLITE_CORRUPT', 11],
    ['SQLITE_NOTADB', 26],
  ])('offers the folder fallback if SQLite cannot read home.db (%s)', async (_name, code) => {
    failedToOpen();
    mockCurrent.setupResultCode = code;

    expect(await run()).toEqual({ status: 'folder-fallback-offered', reason: 'no-handle' });
    expect(container().connections.size).toBe(0);
    expectNothingWritten();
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

  it('ends cancelled if reopening fails after the user cancelled', async () => {
    failedToOpen();
    mockCurrent.setupResultCode = 13;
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

    expect(await run()).toEqual(expected);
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
