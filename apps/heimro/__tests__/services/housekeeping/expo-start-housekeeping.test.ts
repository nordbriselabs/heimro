// The live wiring of the housekeeping round at app start (#192): the real round
// (`runHousekeeping`) over the app's data lock, the held database start, the session's counters,
// the file step of #188 and the checkpoint retry. Only the read of the newest stored time, the
// purge and the checkpoint are replaced: they need a migrated SQLite database, which the app's Jest
// setup has not.
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import {
  checkpointWal,
  DatabaseError,
  readNewestStoredTime,
  runAutomaticPurge,
  type AutomaticPurgeOutcome,
  type DeviceId,
  type MigratedDatabase,
  type NewestStoredTime,
  type TrashPurgeResult,
} from '@nordbrise/home-core';

import { appDataLock } from '../../../services/backup/data-lock';
import { liveSyncDeps } from '../../../services/database/live-database';
import { holdDatabase } from '../../../services/database/live-database-slot';
import type { DatabaseStatus } from '../../../services/database/start-database';
import { createLivePurgedFilesStep } from '../../../services/housekeeping/expo-purged-files-step';
import {
  reportInDevelopment,
  requestStartHousekeeping,
  sessionPurgeSkips,
} from '../../../services/housekeeping/expo-start-housekeeping';
import { sessionKeptPurgedFiles } from '../../../services/housekeeping/kept-purged-files';
import { sessionWalCheckpointMisses } from '../../../services/housekeeping/wal-checkpoint-misses';

/** The entries that are there besides the listed ones: a list without `data` is wrong. */
const mockEntries = ['file:///docs', 'file:///docs/data'];
const mockNames = { current: ['data', 'snapshots'] as string[] | Error };
jest.mock('expo-file-system', () => ({
  Paths: {
    document: {
      uri: 'file:///docs/',
      list: () => {
        if (mockNames.current instanceof Error) throw mockNames.current;
        return mockNames.current.map((name) => ({ name }));
      },
    },
    info: (uri: string) => ({ exists: mockEntries.includes(uri), isDirectory: true }),
  },
}));
jest.mock('@nordbrise/home-core', () => {
  const actual = jest.requireActual<typeof import('@nordbrise/home-core')>('@nordbrise/home-core');
  return {
    ...actual,
    checkpointWal: jest.fn(),
    readNewestStoredTime: jest.fn(),
    runAutomaticPurge: jest.fn(),
  };
});
// The real start opens native modules; its wiring is tested in live-database.test.ts. The round
// reads the status the slot holds, as `startLiveDatabase` does once the start ran.
jest.mock('../../../services/database/live-database', () => {
  const slot = jest.requireActual<typeof import('../../../services/database/live-database-slot')>(
    '../../../services/database/live-database-slot',
  );
  return {
    startLiveDatabase: jest.fn(() => slot.heldDatabase()?.status),
    closeLiveDatabaseAfterRollbackFailed: jest.fn(),
    liveSyncDeps: { clock: { now: () => new Date(1_795_107_600_000) }, newId: () => 'id' },
  };
});
const mockFilesStep = jest.fn<(input: unknown) => { kept: number; failed: number }>();
jest.mock('../../../services/housekeeping/expo-purged-files-step', () => ({
  createLivePurgedFilesStep: jest.fn(() => mockFilesStep),
}));

const purgeMock = jest.mocked(runAutomaticPurge);
const checkpointMock = jest.mocked(checkpointWal);
const readNewestMock = jest.mocked(readNewestStoredTime);
const AT_START: NewestStoredTime = { readable: true, newest: 1_795_000_000_000 };

const DEVICE_ID = '019a0000-0000-7000-8000-0000000000aa' as DeviceId;
const SECRET_PATH = '/private/var/mobile/Containers/Data/secret/photo/a.jpg';

/** Every property read on the live database, in order: the purge must be the first access. */
let databaseAccesses: string[];
let database: MigratedDatabase;

function holdStart(status: DatabaseStatus, dataFolder: 'ready' | 'unexpected' = 'ready'): void {
  holdDatabase({ status, connection: null, dataFolder });
}

function readyStatus(): DatabaseStatus {
  return { kind: 'ready', database, deviceId: DEVICE_ID, snapshotPath: null };
}

function purgeResult(overrides: Partial<TrashPurgeResult> = {}): TrashPurgeResult {
  return {
    purgedGroups: 0,
    purgedRows: 0,
    filePaths: [],
    blocked: [],
    failed: [],
    stopped: false,
    walCheckpoint: 'skipped',
    ...overrides,
  };
}

function ran(purge: TrashPurgeResult): AutomaticPurgeOutcome {
  return { kind: 'ran', purge, changeLogTruncated: true, truncationError: null };
}

beforeEach(() => {
  databaseAccesses = [];
  database = new Proxy(
    {},
    {
      get: (_target, property) => {
        databaseAccesses.push(String(property));
        return undefined;
      },
    },
  ) as MigratedDatabase;
  mockNames.current = ['data', 'snapshots'];
  purgeMock.mockReset();
  purgeMock.mockReturnValue(ran(purgeResult()));
  readNewestMock.mockReset();
  readNewestMock.mockReturnValue(AT_START);
  checkpointMock.mockReset();
  checkpointMock.mockReturnValue('truncated');
  mockFilesStep.mockReset();
  mockFilesStep.mockReturnValue({ kept: 0, failed: 0 });
});

afterEach(() => {
  globalThis.__nordbriseHeimroStartHousekeeping = undefined;
  globalThis.__nordbriseWalloryLiveDatabase = undefined;
  globalThis.__nordbriseWalloryDataLock = undefined;
  sessionKeptPurgedFiles.takePending();
  jest.restoreAllMocks();
});

it('runs next to a marker that the held start tolerates, and only then (#430)', async () => {
  mockNames.current = ['data', 'restore.json', 'snapshots'];
  holdStart(readyStatus());
  await expect(requestStartHousekeeping()).resolves.toMatchObject({ reason: 'not-normal-start' });

  globalThis.__nordbriseHeimroStartHousekeeping = undefined;
  globalThis.__nordbriseWalloryLiveDatabase = {
    status: readyStatus(),
    connection: null,
    dataFolder: 'ready',
    toleratedMarkers: ['restore.json'],
  };
  await expect(requestStartHousekeeping()).resolves.toMatchObject({ kind: 'ran' });
});

/** Lets every pending promise callback run. */
async function settle(): Promise<void> {
  for (let round = 0; round < 20; round += 1) await Promise.resolve();
}

describe('requestStartHousekeeping', () => {
  it('queues the round behind the start cleanup without blocking writes, reading the newest stored time before it', async () => {
    holdStart(readyStatus());
    const lock = appDataLock();
    let releaseStartCleanup: () => void = () => undefined;
    // Stands in for the start cleanup, which requests the lock first (ADR-0025).
    void lock.runExclusive(
      () =>
        new Promise<void>((resolve) => {
          releaseStartCleanup = resolve;
        }),
      { blocksWrites: false },
    );
    const runExclusive = jest.spyOn(lock, 'runExclusive');
    let accessesBeforePurge: string[] | null = null;
    purgeMock.mockImplementation(() => {
      accessesBeforePurge = [...databaseAccesses];
      return ran(purgeResult());
    });

    const round = requestStartHousekeeping();

    // Synchronously, at the root layout's module scope: before the first screen and any edit.
    expect(readNewestMock).toHaveBeenCalledTimes(1);
    // `toBe`: an equality matcher would read properties of the proxy and count them as accesses.
    expect(readNewestMock.mock.calls[0]?.[0]).toBe(database);
    await settle();

    expect(runExclusive).toHaveBeenCalledTimes(1);
    expect(runExclusive).toHaveBeenCalledWith(expect.any(Function), { blocksWrites: false });
    expect(lock.writesBlocked()).toBe(false);
    expect(purgeMock).not.toHaveBeenCalled();

    releaseStartCleanup();
    await expect(round).resolves.toMatchObject({ kind: 'ran', connectionClosed: false });

    expect(purgeMock).toHaveBeenCalledTimes(1);
    expect(accessesBeforePurge).toEqual([]);
    const [context, purgeOptions] = purgeMock.mock.calls[0] ?? [];
    expect(context?.db).toBe(database);
    expect(context?.deviceId).toBe(DEVICE_ID);
    expect(context?.clock).toBe(liveSyncDeps.clock);
    expect(purgeOptions?.skipCounter).toBe(sessionPurgeSkips);
    expect(purgeOptions?.newestStoredTimeAtStart).toBe(AT_START);
    // The wiring itself never touches the database; only the (mocked) read, purge and checkpoint
    // would.
    expect(databaseAccesses).toEqual([]);
  });

  it('runs the file step of #188 and counts the files it left as pending for #167', async () => {
    holdStart(readyStatus());
    const purge = purgeResult({
      purgedGroups: 1,
      purgedRows: 2,
      filePaths: ['photo/a.jpg', 'photo/b.jpg'],
      walCheckpoint: 'truncated',
    });
    purgeMock.mockReturnValue(ran(purge));
    mockFilesStep.mockReturnValue({ kept: 1, failed: 1 });

    await requestStartHousekeeping();

    // The step reports to the same log as the round (ADR-0060 §8).
    expect(createLivePurgedFilesStep).toHaveBeenLastCalledWith(reportInDevelopment);
    expect(mockFilesStep).toHaveBeenCalledWith(expect.objectContaining({ purge }));
    expect(sessionKeptPurgedFiles.takePending()).toBe(2);
    // The purge ran its own checkpoint, so the retry does not run.
    expect(checkpointMock).not.toHaveBeenCalled();
  });

  it('retries the checkpoint when the purge ran none and counts a miss in the session counter', async () => {
    holdStart(readyStatus());
    checkpointMock.mockReturnValue('blocked');
    const before = sessionWalCheckpointMisses.read().blocked.count;

    await requestStartHousekeeping();

    expect(checkpointMock).toHaveBeenCalledWith(database);
    expect(sessionWalCheckpointMisses.read().blocked.count).toBe(before + 1);
  });

  it('starts no round in safe mode', async () => {
    holdStart({
      kind: 'failed',
      reason: 'migration-failed',
      restartRequired: false,
      storageFull: false,
      bytesNeeded: null,
    });
    const runExclusive = jest.spyOn(appDataLock(), 'runExclusive');

    await expect(requestStartHousekeeping()).resolves.toEqual({
      kind: 'not-requested',
      reason: 'not-normal-start',
    });
    expect(runExclusive).not.toHaveBeenCalled();
    expect(purgeMock).not.toHaveBeenCalled();
    expect(readNewestMock).not.toHaveBeenCalled();
  });

  it('starts no round after an interrupted restore', async () => {
    holdStart(readyStatus());
    mockNames.current = ['data', 'restore-staging'];

    await expect(requestStartHousekeeping()).resolves.toMatchObject({ kind: 'not-requested' });
    expect(purgeMock).not.toHaveBeenCalled();
  });

  it('never fails the start and logs only fixed identifiers of an error', async () => {
    const log = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    holdStart(readyStatus());
    const cause = new DatabaseError(
      { code: 'read-failed', entity: 'room' },
      { cause: new Error(SECRET_PATH) },
    );
    purgeMock.mockImplementation(() => {
      throw cause;
    });

    await expect(requestStartHousekeeping()).resolves.toMatchObject({
      kind: 'ran',
      purge: { status: 'failed' },
    });

    expect(log).toHaveBeenCalledWith('Housekeeping reported an error', {
      name: 'HousekeepingStepFailedError',
      code: 'housekeepingStepFailed',
      step: 'purge',
      causeCode: 'read-failed',
    });
    expect(JSON.stringify(log.mock.calls)).not.toContain('secret');
    for (const call of log.mock.calls) {
      for (const argument of call) expect(argument).not.toBeInstanceOf(Error);
    }
  });

  it('logs only fixed identifiers when the document directory cannot be listed', async () => {
    const log = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    holdStart(readyStatus());
    mockNames.current = new Error(SECRET_PATH);

    await expect(requestStartHousekeeping()).resolves.toEqual({
      kind: 'not-requested',
      reason: 'failed',
    });
    expect(log).toHaveBeenCalledWith('Housekeeping reported an error', {
      name: 'HousekeepingStepFailedError',
      code: 'housekeepingStepFailed',
      step: 'start',
    });
    expect(JSON.stringify(log.mock.calls)).not.toContain('secret');
  });

  it('starts no round when the document directory is wrongly listed as empty (#333)', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    holdStart(readyStatus());
    mockNames.current = [];

    await expect(requestStartHousekeeping()).resolves.toEqual({
      kind: 'not-requested',
      reason: 'failed',
    });
    expect(purgeMock).not.toHaveBeenCalled();
  });

  it('logs nothing in a release build', async () => {
    const log = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const scope = globalThis as unknown as { __DEV__: boolean };
    const wasDevelopment = scope.__DEV__;
    scope.__DEV__ = false;
    try {
      holdStart(readyStatus());
      mockNames.current = new Error(SECRET_PATH);
      await requestStartHousekeeping();
    } finally {
      scope.__DEV__ = wasDevelopment;
    }
    expect(log).not.toHaveBeenCalled();
  });

  it('requests the round once per runtime', async () => {
    holdStart(readyStatus());

    const first = requestStartHousekeeping();
    expect(requestStartHousekeeping()).toBe(first);
    await first;

    expect(purgeMock).toHaveBeenCalledTimes(1);
  });
});
