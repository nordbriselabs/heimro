import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import {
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
  describeHousekeepingError,
  HOUSEKEEPING_SLOT_ORDER,
  HousekeepingStepFailedError,
  PLACEHOLDER_SLOTS,
  runHousekeeping,
  type HousekeepingOptions,
  type HousekeepingSlots,
} from '../../../services/housekeeping/housekeeping-run';

// Only the purge is replaced: it needs a migrated SQLite database, which the app's Jest setup has
// not. home-core tests the purge itself on real databases (`trash-purge.test.ts`).
jest.mock('@nordbrise/home-core', () => {
  const actual = jest.requireActual<typeof import('@nordbrise/home-core')>('@nordbrise/home-core');
  return { ...actual, runAutomaticPurge: jest.fn() };
});

const purgeMock = jest.mocked(runAutomaticPurge);

const DEVICE_ID = '019a0000-0000-7000-8000-0000000000aa' as DeviceId;
const GROUP_ID = '019a0000-0000-7000-8000-000000000001';
const SECRET_PATH = '/private/var/mobile/Containers/Data/secret/photo/a.jpg';
const clock = { now: () => new Date(1_795_107_600_000) };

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

function purgeResult(overrides: Partial<TrashPurgeResult> = {}): TrashPurgeResult {
  return {
    purgedGroups: 1,
    purgedRows: 3,
    filePaths: ['photo/019a0000-0000-7000-8000-000000000002.jpg'],
    blocked: [],
    failed: [],
    stopped: false,
    walCheckpoint: 'truncated',
    ...overrides,
  };
}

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

  function options(overrides: Partial<HousekeepingOptions> = {}): HousekeepingOptions {
    return {
      lock,
      databaseStatus: () => ready,
      clock,
      documentNames: () => ['data', 'backups'],
      skipCounter,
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

  it.each(['restore.json', 'restore-rollback.json'])(
    'runs nothing while %s exists',
    async (marker) => {
      const outcome = await runHousekeeping(
        options({ documentNames: () => ['data', marker, 'restore-staging'] }),
      );

      expect(outcome).toEqual({ kind: 'restore-marker' });
      expect(calls).toEqual([]);
    },
  );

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

  it('runs with the placeholder slots, which do nothing', async () => {
    const outcome = await runHousekeeping(options({ slots: PLACEHOLDER_SLOTS }));

    expect(outcome).toMatchObject({
      kind: 'ran',
      slots: HOUSEKEEPING_SLOT_ORDER.map((slot) => ({ slot, status: 'done' })),
    });
    expect(Object.isFrozen(PLACEHOLDER_SLOTS)).toBe(true);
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
