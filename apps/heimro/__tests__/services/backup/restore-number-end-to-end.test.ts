// R11 to P3 of a running restore over the device adapters, on real files and real SQLite in a temp
// folder (`test-support/node-expo-platform.ts`): the number of the restore (ADR-0055 §1) in the file,
// and what a failed write leaves. Only the platform modules are replaced. Synthetic data.
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from '@jest/globals';

import type { BackupReport } from '../../../services/backup/backup-service';
import type { RestoredConnection } from '../../../services/backup/expo-restored-database';
import { readRestoreNumber } from '../../../services/backup/restore-number';
import {
  swapRestoredData,
  type RestoredDatabase,
  type SwapRestoredDataOutcome,
} from '../../../services/backup/restore-swap';
import { heldDatabase, releaseDatabase } from '../../../services/database/live-database-slot';
import { createRestoredDatabaseStart } from '../../../services/database/start-after-restore';
import {
  makeFolder,
  readBytesOf,
  removeTree,
  writeBytes,
  type NodeContainer,
} from '../../../test-support/node-expo-platform';

type Platform = typeof import('../../../test-support/node-expo-platform');

/** The container of the tests; the module mocks below read it on every call. */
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
jest.mock('expo-crypto', () => ({ getRandomValues: (array: Uint8Array) => array.fill(7) }));

const { createHomeDatabaseStart, startLiveDatabase } = jest.requireActual<
  typeof import('../../../services/database/live-database')
>('../../../services/database/live-database');
const { createExpoRestoredDatabase } = jest.requireActual<
  typeof import('../../../services/backup/expo-restored-database')
>('../../../services/backup/expo-restored-database');
const { createExpoRestoreSwapFiles } = jest.requireActual<
  typeof import('../../../services/backup/expo-restore-swap-files')
>('../../../services/backup/expo-restore-swap-files');
const { createExpoLeftoverFiles } = jest.requireActual<
  typeof import('../../../services/backup/expo-leftover-files')
>('../../../services/backup/expo-leftover-files');
const { loadStoredFileStat } = jest.requireActual<
  typeof import('../../../modules/stored-file-stat')
>('../../../modules/stored-file-stat');
const { openDatabaseSync } = jest.requireMock<{
  openDatabaseSync(
    name: string,
    options: undefined,
    directory: string,
  ): { getAllAsync(sql: string): Promise<unknown[]>; closeSync(): void };
}>('expo-sqlite');

const CREATED_AT = 1_798_761_600_000;
const OLD_BYTES = Uint8Array.from('synthetic old data', (char) => char.charCodeAt(0));

/** A migrated `home.db` without a number, as a staged backup is. */
let restoredDatabase: Uint8Array;
let reports: BackupReport[];

function container(): NodeContainer {
  if (mockCurrent.container === null) throw new Error('test: no container');
  return mockCurrent.container;
}

const path = (name: string): string => `${container().documents}/${name}`;
const topEntries = (): string[] =>
  container()
    .documentEntries()
    .filter((entry) => !entry.includes('/'));

function clearDocuments(): void {
  for (const name of topEntries()) removeTree(path(name));
}

function closeConnections(): void {
  for (const close of [...container().connections]) close();
}

const swapFiles = () => {
  const fileStat = loadStoredFileStat();
  return createExpoRestoreSwapFiles(
    fileStat,
    createExpoLeftoverFiles(() => fileStat),
  );
};

type Port = RestoredDatabase<RestoredConnection>;

/** Runs R11 to P3 with the real adapters; `writeNumber` stands in for the one of the port. */
function runSwap(
  writeNumber?: (real: Port['writeNumber']) => Port['writeNumber'],
): Promise<SwapRestoredDataOutcome<RestoredConnection>> {
  const start = createRestoredDatabaseStart({
    ...createHomeDatabaseStart(() => undefined).deps,
    scope: {} as typeof globalThis,
  });
  const database = createExpoRestoredDatabase({
    fileStat: loadStoredFileStat(),
    setUp: start.setUp,
    onStuck: () => undefined,
  });
  return swapRestoredData({
    files: swapFiles(),
    database: {
      ...database,
      writeNumber: writeNumber?.(database.writeNumber) ?? database.writeNumber,
    },
    marker: { createdAt: CREATED_AT, safety: 'folder', files: [], missingFiles: [] },
    source: 'other',
    removeDocumentCopies: () => undefined,
    report: (report) => void reports.push(report),
  });
}

beforeAll(() => {
  startLiveDatabase();
  expect(heldDatabase()?.status.kind).toBe('ready');
  closeConnections();
  releaseDatabase();
  restoredDatabase = readBytesOf(path('data/home.db'));
});

beforeEach(() => {
  clearDocuments();
  for (const folder of ['data', 'restore-staging']) makeFolder(path(folder));
  writeBytes(path('data/home.db'), OLD_BYTES);
  writeBytes(path('restore-staging/home.db'), restoredDatabase);
  writeBytes(path('restore.json'), OLD_BYTES);
  reports = [];
});

afterEach(closeConnections);
afterAll(() => container().remove());

describe('the number of a restore on real SQLite', () => {
  it('is in the file itself once the restore has passed, with the connection still open', async () => {
    const outcome = await runSwap();

    expect(outcome.status).toBe('restored');
    expect(container().connections.size).toBe(1);
    expect(await readRestoreNumber(swapFiles(), path('data'))).toEqual({
      status: 'number',
      number: CREATED_AT,
    });
    expect(reports).toEqual([]);
  });

  it('rolls back completely if nothing was written', async () => {
    const outcome = await runSwap(() => () => {
      throw new Error('SQLITE_IOERR');
    });

    expect(outcome).toEqual({ status: 'undone', check: 'number' });
    expect(readBytesOf(path('data/home.db'))).toEqual(OLD_BYTES);
    expect(topEntries()).toEqual(['data', 'snapshots']);
  });

  it('asks for a restart if the write landed but reported an error', async () => {
    const outcome = await runSwap((real) => (connection, number) => {
      real(connection, number);
      throw new Error('SQLITE_IOERR');
    });

    expect(outcome).toEqual({ status: 'restart-required', step: 'R12-number', restored: false });
    expect(container().connections.size).toBe(0);
    expect(readBytesOf(path('data.previous/home.db'))).toEqual(OLD_BYTES);
  });

  it('asks for a restart if only the log holds the number after a close without an error', async () => {
    const before = await readRestoreNumber(swapFiles(), path('restore-staging'));
    expect(before).toEqual({ status: 'none' });
    // Another reader stops the checkpoint, also the one of the close: SQLite reports neither.
    const reader = { close: (): void => undefined };
    const outcome = await runSwap((real) => (connection, number) => {
      const other = openDatabaseSync('home.db', undefined, path('data'));
      void other.getAllAsync('BEGIN');
      void other.getAllAsync('SELECT count(*) FROM property');
      reader.close = () => other.closeSync();
      real(connection, number);
    });

    expect(outcome).toEqual({ status: 'restart-required', step: 'R12-number', restored: false });
    expect(reports.map(({ step }) => step)).toEqual(['R12-number']);
    expect(await readRestoreNumber(swapFiles(), path('data'))).toEqual({ status: 'none' });
    expect(readBytesOf(path('data/home.db-wal')).length).toBeGreaterThan(0);
    expect(readBytesOf(path('data.previous/home.db'))).toEqual(OLD_BYTES);

    reader.close();
    expect(await readRestoreNumber(swapFiles(), path('data'))).toEqual({
      status: 'number',
      number: CREATED_AT,
    });
  });
});
