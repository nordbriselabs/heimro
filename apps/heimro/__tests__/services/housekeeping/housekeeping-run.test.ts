import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import {
  checkpointWal,
  createInMemoryPurgeSkipCounter,
  DatabaseError,
  runAutomaticPurge,
  type AutomaticPurgeOutcome,
  type DeviceId,
  type MigratedDatabase,
  type PurgeSkipCounter,
  type TrashPurgeResult,
} from '@nordbrise/home-core';

import { createDataLock, type DataLock } from '../../../services/backup/data-lock';
import type { DatabaseStatus } from '../../../services/database/start-database';
import {
  createCheckpointRetry,
  describeHousekeepingError,
  HOUSEKEEPING_SLOT_ORDER,
  HousekeepingStepFailedError,
  PLACEHOLDER_SLOTS,
  runHousekeeping,
  type HousekeepingOptions,
  type HousekeepingSlots,
} from '../../../services/housekeeping/housekeeping-run';
import {
  createKeptPurgedFilesCounter,
  type KeptPurgedFilesCounter,
} from '../../../services/housekeeping/kept-purged-files';
import {
  createWalCheckpointMissCounter,
  type WalCheckpointMissCounter,
} from '../../../services/housekeeping/wal-checkpoint-misses';

// Only the purge and the checkpoint are replaced: they need a migrated SQLite database, which the
// app's Jest setup has not. home-core tests both on real databases (`trash-purge.test.ts`,
// `wal-checkpoint.test.ts`).
jest.mock('@nordbrise/home-core', () => {
  const actual = jest.requireActual<typeof import('@nordbrise/home-core')>('@nordbrise/home-core');
  return { ...actual, checkpointWal: jest.fn(), runAutomaticPurge: jest.fn() };
});

const purgeMock = jest.mocked(runAutomaticPurge);
const checkpointMock = jest.mocked(checkpointWal);

const DEVICE_ID = '019a0000-0000-7000-8000-0000000000aa' as DeviceId;
const GROUP_ID = '019a0000-0000-7000-8000-000000000001';
const SECRET_PATH = '/private/var/mobile/Containers/Data/secret/photo/a.jpg';
const NOW_MS = 1_795_107_600_000;
const clock = { now: () => new Date(NOW_MS) };

// A stand-in: the purge is mocked, so nothing reaches the database.
const database = { fake: 'database' } as unknown as MigratedDatabase;

const ready: DatabaseStatus = { kind: 'ready', database, deviceId: DEVICE_ID, snapshotPath: null };

const safeMode: DatabaseStatus = {
  kind: 'failed',
  reason: 'data-folder-unexpected',
  restartRequired: false,
  storageFull: false,
  bytesNeeded: null,
};

const rollbackFailed = (): DatabaseError => new DatabaseError({ code: 'rollback-failed' });
const writeFailed = (): DatabaseError =>
  new DatabaseError({ code: 'write-failed', step: 'statement', reason: 'error', entity: 'room' });

/** A purge run that found no due group by default, so it ran no checkpoint of its own. */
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

/** A purge run that purged one group and ran its own checkpoint with `walCheckpoint`. */
function purgedOne(walCheckpoint: TrashPurgeResult['walCheckpoint']): TrashPurgeResult {
  return purgeResult({
    purgedGroups: 1,
    purgedRows: 3,
    filePaths: ['photo/019a0000-0000-7000-8000-000000000002.jpg'],
    walCheckpoint,
  });
}

const NO_MISSES = {
  blocked: { count: 0, lastAt: null },
  'not-wal': { count: 0, lastAt: null },
  failed: { count: 0, lastAt: null },
};

function ran(
  purge: TrashPurgeResult = purgeResult(),
  truncationError: DatabaseError | null = null,
): AutomaticPurgeOutcome {
  return { kind: 'ran', purge, changeLogTruncated: truncationError === null, truncationError };
}

/** Lets every pending promise callback run. */
async function settle(): Promise<void> {
  for (let round = 0; round < 10; round += 1) await Promise.resolve();
}

describe('runHousekeeping', () => {
  let lock: DataLock;
  let calls: string[];
  let slots: { [K in keyof HousekeepingSlots]: jest.Mock<HousekeepingSlots[K]> };
  let reportError: jest.Mock<(error: unknown) => void>;
  let onRollbackFailed: jest.Mock<(database: MigratedDatabase) => void>;
  let skipCounter: PurgeSkipCounter;
  let checkpointMisses: WalCheckpointMissCounter;
  let keptFiles: KeptPurgedFilesCounter;

  function options(overrides: Partial<HousekeepingOptions> = {}): HousekeepingOptions {
    return {
      lock,
      databaseStatus: () => ready,
      clock,
      documentNames: () => ['data', 'backups'],
      skipCounter,
      checkpointMisses,
      keptFiles,
      slots,
      onRollbackFailed,
      reportError,
      ...overrides,
    };
  }

  beforeEach(() => {
    lock = createDataLock();
    calls = [];
    reportError = jest.fn();
    onRollbackFailed = jest.fn(() => {
      calls.push('close');
    });
    skipCounter = createInMemoryPurgeSkipCounter();
    checkpointMisses = createWalCheckpointMissCounter();
    keptFiles = createKeptPurgedFilesCounter();
    checkpointMock.mockReset();
    checkpointMock.mockImplementation(() => {
      calls.push('checkpoint');
      return 'truncated';
    });
    slots = {
      deletePurgedFiles: jest.fn(() => {
        calls.push('purged-files');
      }),
      retryCheckpoint: jest.fn(() => {
        calls.push('checkpoint-retry');
      }),
      cleanUpOrphans: jest.fn(() => {
        calls.push('orphan-cleanup');
      }),
    };
    purgeMock.mockReset();
    purgeMock.mockImplementation(() => {
      calls.push('purge');
      return ran();
    });
  });

  it('runs the purge first, then the slots in their fixed order', async () => {
    const outcome = await runHousekeeping(options());

    expect(calls).toEqual(['purge', 'purged-files', 'checkpoint-retry', 'orphan-cleanup']);
    expect(HOUSEKEEPING_SLOT_ORDER).toEqual(['purged-files', 'checkpoint-retry', 'orphan-cleanup']);
    expect(outcome).toEqual({
      kind: 'ran',
      purge: { status: 'done', outcome: ran() },
      slots: [
        { slot: 'purged-files', status: 'done' },
        { slot: 'checkpoint-retry', status: 'done' },
        { slot: 'orphan-cleanup', status: 'done' },
      ],
      connectionClosed: false,
    });
    expect(reportError).not.toHaveBeenCalled();
    expect(onRollbackFailed).not.toHaveBeenCalled();
  });

  it('purges on the ready database with the app clock, device ID and the skip counter', async () => {
    await runHousekeeping(options());

    expect(purgeMock).toHaveBeenCalledTimes(1);
    expect(purgeMock).toHaveBeenCalledWith(
      { db: database, clock, deviceId: DEVICE_ID },
      { skipCounter },
    );
  });

  it('hands the purge the newest stored time read at start, also after a write while queued', async () => {
    const atStart = { readable: true, newest: NOW_MS - 86_400_000 } as const;
    let releaseEarlier: () => void = () => undefined;
    void lock.runExclusive(
      () =>
        new Promise<void>((resolve) => {
          releaseEarlier = resolve;
        }),
      { blocksWrites: false },
    );

    const round = runHousekeeping(options({ newestStoredTimeAtStart: atStart }));
    await settle();
    // The round waits without blocking writes, so a user edit may land now; the value read at
    // start still bounds the clock guard (home-core's `runAutomaticPurge` checks the earlier one).
    expect(lock.writesBlocked()).toBe(false);
    expect(purgeMock).not.toHaveBeenCalled();
    releaseEarlier();
    await round;

    expect(purgeMock).toHaveBeenCalledWith(
      { db: database, clock, deviceId: DEVICE_ID },
      { skipCounter, newestStoredTimeAtStart: atStart },
    );
  });

  it('hands the file step the purge result and the other slots the whole outcome', async () => {
    const result = purgeResult();
    purgeMock.mockReturnValue(ran(result));

    await runHousekeeping(options());

    const context = { db: database, clock, deviceId: DEVICE_ID };
    expect(slots.deletePurgedFiles).toHaveBeenCalledWith({ context, purge: result });
    expect(slots.retryCheckpoint).toHaveBeenCalledWith({ context, purge: ran(result) });
    expect(slots.cleanUpOrphans).toHaveBeenCalledWith({ context, purge: ran(result) });
  });

  it('holds the data lock without blocking writes', async () => {
    let writesBlocked: boolean | undefined;
    let busy: boolean | undefined;
    slots.retryCheckpoint.mockImplementation(() => {
      writesBlocked = lock.writesBlocked();
      busy = lock.isBusy();
    });

    await runHousekeeping(options());

    expect(busy).toBe(true);
    expect(writesBlocked).toBe(false);
    expect(lock.isBusy()).toBe(false);
  });

  it('runs nothing in safe mode', async () => {
    const outcome = await runHousekeeping(options({ databaseStatus: () => safeMode }));

    expect(outcome).toEqual({ kind: 'not-normal-mode' });
    expect(calls).toEqual([]);
    expect(purgeMock).not.toHaveBeenCalled();
  });

  it.each(['restore.json', 'restore-rollback.json', 'data.previous'])(
    'runs nothing while %s exists',
    async (marker) => {
      const outcome = await runHousekeeping(
        options({ documentNames: () => ['data', marker, 'restore-staging'] }),
      );

      expect(outcome).toEqual({ kind: 'restore-marker' });
      expect(calls).toEqual([]);
    },
  );

  it('runs next to a marker that this start tolerates, but not next to another (#430)', async () => {
    const toleratedMarkers = () => ['restore.json'];
    const next = (...names: readonly string[]) =>
      runHousekeeping(options({ toleratedMarkers, documentNames: () => ['data', ...names] }));

    expect(await next('restore.json', 'restore-rollback.json')).toEqual({ kind: 'restore-marker' });
    expect(await next('restore.json', 'data.previous')).toEqual({ kind: 'restore-marker' });
    expect(calls).toEqual([]);
    expect(await next('restore.json')).toMatchObject({ kind: 'ran' });
  });

  it('runs next to a data.previous/ that this start tolerates, but not with a marker too (#430)', async () => {
    const next = (toleratedMarkers: readonly string[]) =>
      runHousekeeping(
        options({
          toleratedMarkers: () => toleratedMarkers,
          documentNames: () => ['data', 'data.previous', 'restore.json'],
        }),
      );

    expect(await next(['data.previous'])).toEqual({ kind: 'restore-marker' });
    expect(calls).toEqual([]);
    expect(await next(['data.previous', 'restore.json'])).toMatchObject({ kind: 'ran' });
  });

  it('runs nothing when the document directory cannot be listed, and logs no path', async () => {
    const outcome = await runHousekeeping(
      options({
        documentNames: () => {
          throw new Error(`cannot list ${SECRET_PATH}`);
        },
      }),
    );

    expect(outcome).toEqual({ kind: 'check-failed' });
    expect(calls).toEqual([]);
    const reported = reportError.mock.calls[0]?.[0];
    expect(describeHousekeepingError(reported)).toEqual({
      name: 'HousekeepingStepFailedError',
      code: 'housekeepingStepFailed',
      step: 'preconditions',
    });
    expect(JSON.stringify(describeHousekeepingError(reported))).not.toContain('secret');
    expect((reported as Error).message).not.toContain('secret');
  });

  it('runs nothing when the database status cannot be read', async () => {
    const outcome = await runHousekeeping(
      options({
        databaseStatus: () => {
          throw new Error('slot');
        },
      }),
    );

    expect(outcome).toEqual({ kind: 'check-failed' });
    expect(calls).toEqual([]);
    expect(reportError).toHaveBeenCalledTimes(1);
  });

  it('waits while the lock is held and checks mode and markers only once it holds it', async () => {
    let release: () => void = () => undefined;
    const backup = lock.runExclusive(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
      { blocksWrites: false },
    );
    let names = ['data'];
    const documentNames = jest.fn(() => names);

    const round = runHousekeeping(options({ documentNames }));
    await settle();

    expect(documentNames).not.toHaveBeenCalled();
    expect(calls).toEqual([]);

    names = ['data', 'restore.json'];
    release();
    await backup;

    await expect(round).resolves.toEqual({ kind: 'restore-marker' });
    expect(calls).toEqual([]);
  });

  it('reads the database status inside the lock: a closed connection runs nothing', async () => {
    let release: () => void = () => undefined;
    void lock.runExclusive(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
      { blocksWrites: true },
    );
    let status: DatabaseStatus = ready;

    const round = runHousekeeping(options({ databaseStatus: () => status }));
    await settle();
    status = safeMode;
    release();

    await expect(round).resolves.toEqual({ kind: 'not-normal-mode' });
    expect(purgeMock).not.toHaveBeenCalled();
  });

  it('skips the file step after a clock guard skip and still runs the other slots', async () => {
    purgeMock.mockImplementation((_context, { skipCounter: counter }) => {
      calls.push('purge');
      counter.record('clock', 1_795_107_600_000);
      return { kind: 'skipped', reason: 'clock', cause: undefined };
    });

    const outcome = await runHousekeeping(options());

    expect(calls).toEqual(['purge', 'checkpoint-retry', 'orphan-cleanup']);
    expect(outcome).toMatchObject({
      kind: 'ran',
      slots: [
        { slot: 'purged-files', status: 'skipped' },
        { slot: 'checkpoint-retry', status: 'done' },
        { slot: 'orphan-cleanup', status: 'done' },
      ],
    });
    expect(reportError).not.toHaveBeenCalled();
    // The counter the round passed holds counts only: no ID, no path.
    expect(skipCounter.read()).toEqual({
      count: 1,
      lastSkippedAt: 1_795_107_600_000,
      lastReason: 'clock',
    });
  });

  it('reports the cause of an unreadable newest stored time', async () => {
    purgeMock.mockReturnValue({ kind: 'skipped', reason: 'unreadable', cause: new Error('disk') });

    await runHousekeeping(options());

    expect(reportError).toHaveBeenCalledTimes(1);
    expect(describeHousekeepingError(reportError.mock.calls[0]?.[0])).toMatchObject({
      step: 'clock-guard',
    });
    expect(slots.deletePurgedFiles).not.toHaveBeenCalled();
  });

  it('reports failed groups and a failed truncation by code and still runs every slot', async () => {
    const failedGroup = {
      group: { entity: 'room' as const, id: GROUP_ID, deletedAt: 1 },
      error: writeFailed(),
    };
    purgeMock.mockReturnValue(ran(purgeResult({ failed: [failedGroup] }), writeFailed()));

    const outcome = await runHousekeeping(options());

    expect(reportError.mock.calls.map(([error]) => describeHousekeepingError(error))).toEqual([
      {
        name: 'HousekeepingStepFailedError',
        code: 'housekeepingStepFailed',
        step: 'purge',
        causeCode: 'write-failed',
      },
      {
        name: 'HousekeepingStepFailedError',
        code: 'housekeepingStepFailed',
        step: 'change-log-truncation',
        causeCode: 'write-failed',
      },
    ]);
    expect(
      JSON.stringify(reportError.mock.calls.map(([e]) => describeHousekeepingError(e))),
    ).not.toContain(GROUP_ID);
    expect(calls).toEqual(['purged-files', 'checkpoint-retry', 'orphan-cleanup']);
    expect(outcome).toMatchObject({ kind: 'ran', connectionClosed: false });
  });

  it.each([
    ['a DatabaseError', new DatabaseError({ code: 'read-failed', entity: 'property' })],
    ['a programmer error', new TypeError('bug')],
  ])('goes on with the other slots when the purge throws %s', async (_label, error) => {
    purgeMock.mockImplementation(() => {
      throw error;
    });

    const outcome = await runHousekeeping(options());

    expect(outcome).toEqual({
      kind: 'ran',
      purge: { status: 'failed' },
      slots: [
        { slot: 'purged-files', status: 'skipped' },
        { slot: 'checkpoint-retry', status: 'done' },
        { slot: 'orphan-cleanup', status: 'done' },
      ],
      connectionClosed: false,
    });
    expect(calls).toEqual(['checkpoint-retry', 'orphan-cleanup']);
    expect(reportError).toHaveBeenCalledWith(expect.any(HousekeepingStepFailedError));
  });

  it.each([
    ['a group stopped the run', () => ran(purgeResult({ stopped: true }))],
    ['the truncation failed to roll back', () => ran(purgeResult(), rollbackFailed())],
  ])('closes the connection and skips every slot when %s', async (_label, outcome) => {
    purgeMock.mockImplementation(() => {
      calls.push('purge');
      return outcome();
    });

    const result = await runHousekeeping(options());

    expect(calls).toEqual(['purge', 'close']);
    expect(onRollbackFailed).toHaveBeenCalledWith(database);
    expect(result).toMatchObject({
      kind: 'ran',
      purge: { status: 'done' },
      slots: HOUSEKEEPING_SLOT_ORDER.map((slot) => ({ slot, status: 'skipped' })),
      connectionClosed: true,
    });
  });

  it('closes the connection and skips every slot when the purge throws rollback-failed', async () => {
    purgeMock.mockImplementation(() => {
      throw rollbackFailed();
    });

    const result = await runHousekeeping(options());

    expect(calls).toEqual(['close']);
    expect(result).toMatchObject({ purge: { status: 'failed' }, connectionClosed: true });
  });

  it('goes on with the next slot when one throws or rejects', async () => {
    slots.deletePurgedFiles.mockImplementation(() => {
      calls.push('purged-files');
      throw new Error(SECRET_PATH);
    });
    slots.retryCheckpoint.mockImplementation(async () => {
      calls.push('checkpoint-retry');
      throw new Error('busy');
    });

    const outcome = await runHousekeeping(options());

    expect(calls).toEqual(['purge', 'purged-files', 'checkpoint-retry', 'orphan-cleanup']);
    expect(outcome).toMatchObject({
      slots: [
        { slot: 'purged-files', status: 'failed' },
        { slot: 'checkpoint-retry', status: 'failed' },
        { slot: 'orphan-cleanup', status: 'done' },
      ],
      connectionClosed: false,
    });
    const logged = reportError.mock.calls.map(([error]) => describeHousekeepingError(error));
    expect(logged).toEqual([
      { name: 'HousekeepingStepFailedError', code: 'housekeepingStepFailed', step: 'purged-files' },
      {
        name: 'HousekeepingStepFailedError',
        code: 'housekeepingStepFailed',
        step: 'checkpoint-retry',
      },
    ]);
    expect(JSON.stringify(logged)).not.toContain('secret');
  });

  it('closes the connection and skips the rest when a slot throws rollback-failed', async () => {
    slots.retryCheckpoint.mockImplementation(() => {
      calls.push('checkpoint-retry');
      throw rollbackFailed();
    });

    const outcome = await runHousekeeping(options());

    expect(calls).toEqual(['purge', 'purged-files', 'checkpoint-retry', 'close']);
    expect(outcome).toMatchObject({
      slots: [
        { slot: 'purged-files', status: 'done' },
        { slot: 'checkpoint-retry', status: 'failed' },
        { slot: 'orphan-cleanup', status: 'skipped' },
      ],
      connectionClosed: true,
    });
  });

  it('reports a failing close and still settles', async () => {
    purgeMock.mockReturnValue(ran(purgeResult({ stopped: true })));
    onRollbackFailed.mockImplementation(() => {
      throw new Error('close');
    });

    const outcome = await runHousekeeping(options());

    expect(outcome).toMatchObject({ connectionClosed: true });
    expect(describeHousekeepingError(reportError.mock.calls.at(-1)?.[0])).toMatchObject({
      step: 'close-connection',
    });
  });

  it('never rejects when the reporter throws', async () => {
    reportError.mockImplementation(() => {
      throw new Error('logger');
    });
    slots.cleanUpOrphans.mockImplementation(() => {
      throw new Error('orphans');
    });

    await expect(runHousekeeping(options())).resolves.toMatchObject({ kind: 'ran' });
  });

  describe('checkpoint retry (ADR-0028 §2 "On start")', () => {
    it('checkpoints once after a clock guard skip, with the retry slot', async () => {
      purgeMock.mockImplementation(() => {
        calls.push('purge');
        return { kind: 'skipped', reason: 'clock', cause: undefined };
      });
      const retryCheckpoint = createCheckpointRetry(checkpointMisses);

      const outcome = await runHousekeeping(options({ slots: { ...slots, retryCheckpoint } }));

      expect(calls).toEqual(['purge', 'checkpoint', 'orphan-cleanup']);
      expect(checkpointMock).toHaveBeenCalledTimes(1);
      expect(checkpointMock).toHaveBeenCalledWith(database);
      expect(outcome).toMatchObject({
        slots: [
          { slot: 'purged-files', status: 'skipped' },
          { slot: 'checkpoint-retry', status: 'done' },
          { slot: 'orphan-cleanup', status: 'done' },
        ],
      });
      expect(checkpointMisses.read()).toEqual(NO_MISSES);
    });

    it('checkpoints once after a purge that purged nothing', async () => {
      const retryCheckpoint = createCheckpointRetry(checkpointMisses);

      await runHousekeeping(options({ slots: { ...slots, retryCheckpoint } }));

      expect(calls).toEqual(['purge', 'purged-files', 'checkpoint', 'orphan-cleanup']);
    });

    it('checkpoints once after a purge that threw', async () => {
      purgeMock.mockImplementation(() => {
        throw new DatabaseError({ code: 'read-failed', entity: 'property' });
      });
      const retryCheckpoint = createCheckpointRetry(checkpointMisses);

      await runHousekeeping(options({ slots: { ...slots, retryCheckpoint } }));

      expect(calls).toEqual(['checkpoint', 'orphan-cleanup']);
    });

    it.each(['truncated', 'blocked', 'not-wal', 'failed'] as const)(
      'runs no second checkpoint after the purge checkpointed with %s',
      async (walCheckpoint) => {
        purgeMock.mockImplementation(() => {
          calls.push('purge');
          return ran(purgedOne(walCheckpoint));
        });
        const retryCheckpoint = createCheckpointRetry(checkpointMisses);

        const outcome = await runHousekeeping(options({ slots: { ...slots, retryCheckpoint } }));

        expect(checkpointMock).not.toHaveBeenCalled();
        expect(calls).toEqual(['purge', 'purged-files', 'orphan-cleanup']);
        expect(outcome).toMatchObject({
          slots: [
            { slot: 'purged-files', status: 'done' },
            { slot: 'checkpoint-retry', status: 'skipped' },
            { slot: 'orphan-cleanup', status: 'done' },
          ],
        });
      },
    );

    it.each(['blocked', 'not-wal', 'failed'] as const)(
      'counts the purge checkpoint %s once, with the time and nothing else',
      async (walCheckpoint) => {
        purgeMock.mockReturnValue(ran(purgedOne(walCheckpoint)));

        await runHousekeeping(options());

        expect(checkpointMisses.read()).toEqual({
          ...NO_MISSES,
          [walCheckpoint]: { count: 1, lastAt: NOW_MS },
        });
      },
    );

    it.each([
      ['truncated', () => ran(purgedOne('truncated'))],
      ['skipped', () => ran()],
    ])('counts nothing for a purge checkpoint %s', async (_label, outcome) => {
      purgeMock.mockImplementation(outcome);

      await runHousekeeping(options());

      expect(checkpointMisses.read()).toEqual(NO_MISSES);
    });

    it('counts per outcome over several rounds', async () => {
      const retryCheckpoint = createCheckpointRetry(checkpointMisses);
      const withRetry = options({ slots: { ...slots, retryCheckpoint } });
      purgeMock.mockReturnValueOnce(ran(purgedOne('blocked')));
      checkpointMock.mockReturnValueOnce('blocked');
      checkpointMock.mockImplementationOnce(() => {
        throw new DatabaseError({ code: 'checkpoint-failed' });
      });

      await runHousekeeping(withRetry);
      await runHousekeeping(withRetry);
      await runHousekeeping(withRetry);

      expect(checkpointMisses.read()).toEqual({
        blocked: { count: 2, lastAt: NOW_MS },
        'not-wal': { count: 0, lastAt: null },
        failed: { count: 1, lastAt: NOW_MS },
      });
    });

    it('goes on with the round after a failed retry and logs only codes', async () => {
      checkpointMock.mockImplementation(() => {
        calls.push('checkpoint');
        throw new DatabaseError({ code: 'checkpoint-failed' }, { cause: new Error(SECRET_PATH) });
      });
      const retryCheckpoint = createCheckpointRetry(checkpointMisses);

      const outcome = await runHousekeeping(options({ slots: { ...slots, retryCheckpoint } }));

      expect(calls).toEqual(['purge', 'purged-files', 'checkpoint', 'orphan-cleanup']);
      expect(outcome).toMatchObject({
        slots: [
          { slot: 'purged-files', status: 'done' },
          { slot: 'checkpoint-retry', status: 'failed' },
          { slot: 'orphan-cleanup', status: 'done' },
        ],
        connectionClosed: false,
      });
      expect(onRollbackFailed).not.toHaveBeenCalled();
      const logged = reportError.mock.calls.map(([error]) => describeHousekeepingError(error));
      expect(logged).toEqual([
        {
          name: 'HousekeepingStepFailedError',
          code: 'housekeepingStepFailed',
          step: 'checkpoint-retry',
          causeCode: 'checkpoint-failed',
        },
      ]);
      expect(JSON.stringify(logged)).not.toContain('secret');
      expect(checkpointMisses.read()).toEqual({
        ...NO_MISSES,
        failed: { count: 1, lastAt: NOW_MS },
      });
    });

    it('runs no checkpoint after a rollback-failed closed the connection', async () => {
      purgeMock.mockImplementation(() => {
        throw rollbackFailed();
      });
      const retryCheckpoint = createCheckpointRetry(checkpointMisses);

      await runHousekeeping(options({ slots: { ...slots, retryCheckpoint } }));

      expect(checkpointMock).not.toHaveBeenCalled();
    });

    it('counts a miss without a time when the clock throws', async () => {
      purgeMock.mockReturnValue(ran(purgedOne('blocked')));
      const brokenClock = {
        now: (): Date => {
          throw new Error('clock');
        },
      };

      const outcome = await runHousekeeping(options({ clock: brokenClock }));

      expect(outcome).toMatchObject({ kind: 'ran' });
      expect(checkpointMisses.read().blocked).toEqual({ count: 1, lastAt: null });
    });
  });

  it('runs with the placeholder slots, which do nothing', async () => {
    const outcome = await runHousekeeping(options({ slots: PLACEHOLDER_SLOTS }));

    expect(outcome).toMatchObject({
      kind: 'ran',
      slots: HOUSEKEEPING_SLOT_ORDER.map((slot) => ({ slot, status: 'done' })),
    });
    expect(Object.isFrozen(PLACEHOLDER_SLOTS)).toBe(true);
    expect(keptFiles.read()).toEqual({ manual: 0, automatic: 0, pending: 0 });
  });

  describe('files the file step left (#167)', () => {
    it('adds kept and failed files to the pending count', async () => {
      purgeMock.mockReturnValue(ran(purgedOne('truncated')));
      slots.deletePurgedFiles.mockReturnValue({
        deleted: 1,
        missing: 1,
        kept: 2,
        failed: 1,
        heldBy: null,
      });

      await runHousekeeping(options());

      expect(keptFiles.read()).toEqual({ manual: 0, automatic: 3, pending: 3 });
    });

    it('counts nothing when every file was removed', async () => {
      purgeMock.mockReturnValue(ran(purgedOne('truncated')));
      slots.deletePurgedFiles.mockResolvedValue({
        deleted: 1,
        missing: 0,
        kept: 0,
        failed: 0,
        heldBy: null,
      });

      await runHousekeeping(options());

      expect(keptFiles.read().pending).toBe(0);
    });

    it('counts every distinct candidate when the file step throws, and still reports it', async () => {
      const paths = ['photo/a.jpg', 'photo/b.jpg', 'photo/a.jpg'];
      purgeMock.mockReturnValue(ran(purgeResult({ purgedGroups: 1, filePaths: paths })));
      slots.deletePurgedFiles.mockRejectedValue(new Error('synthetic file failure'));

      const outcome = await runHousekeeping(options());

      expect(keptFiles.read()).toEqual({ manual: 0, automatic: 2, pending: 2 });
      expect(outcome).toMatchObject({
        slots: [{ slot: 'purged-files', status: 'failed' }, expect.anything(), expect.anything()],
      });
      expect((reportError.mock.calls[0]?.[0] as HousekeepingStepFailedError).step).toBe(
        'purged-files',
      );
    });

    it('counts nothing when the purge was skipped by the clock guard', async () => {
      purgeMock.mockReturnValue({ kind: 'skipped', reason: 'clock', cause: undefined });

      await runHousekeeping(options());

      expect(slots.deletePurgedFiles).not.toHaveBeenCalled();
      expect(keptFiles.read().pending).toBe(0);
    });
  });
});

describe('describeHousekeepingError', () => {
  it('logs only the fixed name of any other error', () => {
    expect(describeHousekeepingError(new Error(SECRET_PATH))).toEqual({ name: 'Error' });
  });

  it('logs only the type of a thrown non-error', () => {
    expect(describeHousekeepingError(SECRET_PATH)).toEqual({ name: 'string' });
    expect(describeHousekeepingError(undefined)).toEqual({ name: 'undefined' });
  });

  it('logs no cause code for a cause that is not a DatabaseError', () => {
    const error = new HousekeepingStepFailedError('orphan-cleanup', new Error(SECRET_PATH));

    expect(describeHousekeepingError(error)).toEqual({
      name: 'HousekeepingStepFailedError',
      code: 'housekeepingStepFailed',
      step: 'orphan-cleanup',
    });
    expect(error.message).toBe('housekeeping step failed: orphan-cleanup');
  });
});
