import { describe, expect, it, jest } from '@jest/globals';
import type { DeviceId, MigratedDatabase, NewestStoredTime } from '@nordbrise/home-core';

import type { DataFolderCheck } from '../../../services/database/data-folder';
import type { DatabaseStatus, StartedDatabase } from '../../../services/database/start-database';
import {
  describeHousekeepingError,
  HousekeepingStepFailedError,
  type HousekeepingOutcome,
} from '../../../services/housekeeping/housekeeping-run';
import {
  isNormalStartForHousekeeping,
  runHousekeepingAtStart,
  startHousekeepingOnce,
  type StartHousekeepingOptions,
  type StartHousekeepingScope,
} from '../../../services/housekeeping/start-housekeeping';

const DEVICE_ID = '019a0000-0000-7000-8000-0000000000aa' as DeviceId;
const database = { fake: 'database' } as unknown as MigratedDatabase;
const ready: DatabaseStatus = { kind: 'ready', database, deviceId: DEVICE_ID, snapshotPath: null };
const safeMode: DatabaseStatus = {
  kind: 'failed',
  reason: 'data-folder-unexpected',
  restartRequired: false,
  storageFull: false,
  bytesNeeded: null,
};
const AT_START: NewestStoredTime = { readable: true, newest: 1_795_000_000_000 };
const RAN: HousekeepingOutcome = {
  kind: 'ran',
  purge: { status: 'failed' },
  slots: [],
  connectionClosed: false,
};

function started(
  status: DatabaseStatus,
  dataFolder: DataFolderCheck | null = 'ready',
): StartedDatabase {
  return { status, connection: null, dataFolder };
}

describe('isNormalStartForHousekeeping', () => {
  const names = ['data', 'snapshots'];

  it('is true for a ready start without restore marker or owed restore notice', () => {
    expect(isNormalStartForHousekeeping(started(ready), names)).toBe(true);
    expect(
      isNormalStartForHousekeeping(started(ready), [
        'data',
        'restore-staging',
        'restore-interrupted.noticed',
      ]),
    ).toBe(true);
  });

  it('is false before any start and in safe mode', () => {
    expect(isNormalStartForHousekeeping(undefined, names)).toBe(false);
    expect(isNormalStartForHousekeeping(started(safeMode), names)).toBe(false);
    expect(isNormalStartForHousekeeping(started(safeMode, 'unexpected'), names)).toBe(false);
    expect(isNormalStartForHousekeeping(started(ready, null), names)).toBe(false);
    expect(isNormalStartForHousekeeping(started(ready, 'unexpected'), names)).toBe(false);
  });

  it('is true next to a marker that this start tolerates, not next to another (#430)', () => {
    const held = { ...started(ready), toleratedMarkers: ['restore.json'] };

    expect(isNormalStartForHousekeeping(held, ['data', 'restore.json'])).toBe(true);
    expect(isNormalStartForHousekeeping(held, ['data', 'restore-rollback.json'])).toBe(false);
    expect(isNormalStartForHousekeeping(held, ['data', 'data.previous'])).toBe(false);
    const next = { ...started(ready), toleratedMarkers: ['data.previous'] };
    expect(isNormalStartForHousekeeping(next, ['data', 'data.previous'])).toBe(true);
    expect(isNormalStartForHousekeeping(next, ['data', 'data.previous', 'restore.json'])).toBe(
      false,
    );
  });

  it('is false after an interrupted restore: a restore marker or an owed notice', () => {
    expect(isNormalStartForHousekeeping(started(ready), ['data', 'restore.json'])).toBe(false);
    expect(isNormalStartForHousekeeping(started(ready), ['data', 'restore-rollback.json'])).toBe(
      false,
    );
    expect(isNormalStartForHousekeeping(started(ready), ['data', 'restore-staging'])).toBe(false);
  });
});

describe('runHousekeepingAtStart', () => {
  function options(overrides: Partial<StartHousekeepingOptions> = {}): StartHousekeepingOptions {
    return {
      heldStart: () => started(ready),
      documentNames: () => ['data'],
      readNewestStoredTime: jest.fn(() => AT_START),
      run: jest.fn(() => Promise.resolve(RAN)),
      reportError: jest.fn(),
      ...overrides,
    };
  }

  it('requests the round in the same synchronous step on a normal start', async () => {
    const opts = options();

    const result = runHousekeepingAtStart(opts);

    // Before any await: the round takes its place in the lock queue right away.
    expect(opts.run).toHaveBeenCalledTimes(1);
    await expect(result).resolves.toEqual(RAN);
    expect(opts.reportError).not.toHaveBeenCalled();
  });

  it('reads the newest stored time in that step, before the round, and hands it to the round', () => {
    const calls: string[] = [];
    const opts = options({
      readNewestStoredTime: jest.fn(() => {
        calls.push('read');
        return AT_START;
      }),
      run: jest.fn(() => {
        calls.push('run');
        return Promise.resolve(RAN);
      }),
    });

    void runHousekeepingAtStart(opts);

    // Synchronously: before the first screen, so no user edit can come before the read.
    expect(calls).toEqual(['read', 'run']);
    expect(opts.readNewestStoredTime).toHaveBeenCalledWith(database);
    expect(opts.run).toHaveBeenCalledWith(AT_START);
  });

  it('hands an unreadable time on as it is, so the purge skips', async () => {
    const unreadable = { readable: false, cause: new Error('/private/secret/path') } as const;
    const opts = options({ readNewestStoredTime: () => unreadable });

    await runHousekeepingAtStart(opts);

    expect(opts.run).toHaveBeenCalledWith(unreadable);
  });

  it('starts no round and reports when reading the newest stored time throws', async () => {
    const opts = options({
      readNewestStoredTime: () => {
        throw new Error('/private/secret/path');
      },
    });

    await expect(runHousekeepingAtStart(opts)).resolves.toEqual({
      kind: 'not-requested',
      reason: 'failed',
    });
    expect(opts.run).not.toHaveBeenCalled();
    expect(describeHousekeepingError(jest.mocked(opts.reportError).mock.calls[0]?.[0])).toEqual({
      name: 'HousekeepingStepFailedError',
      code: 'housekeepingStepFailed',
      step: 'start',
    });
  });

  it('reads nothing when it starts no round', async () => {
    const opts = options({ heldStart: () => started(safeMode, 'ready') });

    await runHousekeepingAtStart(opts);

    expect(opts.readNewestStoredTime).not.toHaveBeenCalled();
  });

  it('starts no round in safe mode', async () => {
    const opts = options({ heldStart: () => started(safeMode, 'ready') });

    await expect(runHousekeepingAtStart(opts)).resolves.toEqual({
      kind: 'not-requested',
      reason: 'not-normal-start',
    });
    expect(opts.run).not.toHaveBeenCalled();
  });

  it('starts no round after an interrupted restore', async () => {
    const withMarker = options({ documentNames: () => ['data', 'restore.json'] });
    const withStaging = options({ documentNames: () => ['data', 'restore-staging'] });

    await expect(runHousekeepingAtStart(withMarker)).resolves.toMatchObject({
      kind: 'not-requested',
    });
    await expect(runHousekeepingAtStart(withStaging)).resolves.toMatchObject({
      kind: 'not-requested',
    });
    expect(withMarker.run).not.toHaveBeenCalled();
    expect(withStaging.run).not.toHaveBeenCalled();
  });

  it('starts no round and reports codes only when the document directory cannot be listed', async () => {
    const opts = options({
      documentNames: () => {
        throw new Error('/private/secret/path');
      },
    });

    await expect(runHousekeepingAtStart(opts)).resolves.toEqual({
      kind: 'not-requested',
      reason: 'failed',
    });
    expect(opts.run).not.toHaveBeenCalled();
    const reported = jest.mocked(opts.reportError).mock.calls[0]?.[0];
    expect(reported).toBeInstanceOf(HousekeepingStepFailedError);
    expect(describeHousekeepingError(reported)).toEqual({
      name: 'HousekeepingStepFailedError',
      code: 'housekeepingStepFailed',
      step: 'start',
    });
  });

  it('never rejects when the round throws or rejects', async () => {
    const throwing = options({
      run: jest.fn(() => {
        throw new Error('/private/secret/path');
      }),
    });
    const rejecting = options({
      run: jest.fn(() => Promise.reject(new Error('/private/secret/path'))),
    });

    await expect(runHousekeepingAtStart(throwing)).resolves.toEqual({
      kind: 'not-requested',
      reason: 'failed',
    });
    await expect(runHousekeepingAtStart(rejecting)).resolves.toEqual({
      kind: 'not-requested',
      reason: 'failed',
    });
    expect(throwing.reportError).toHaveBeenCalledWith(expect.any(HousekeepingStepFailedError));
    expect(rejecting.reportError).toHaveBeenCalledWith(expect.any(HousekeepingStepFailedError));
  });

  it('never rejects when the reporter throws too', async () => {
    const opts = options({
      heldStart: () => {
        throw new Error('slot');
      },
      reportError: () => {
        throw new Error('logger');
      },
    });

    await expect(runHousekeepingAtStart(opts)).resolves.toEqual({
      kind: 'not-requested',
      reason: 'failed',
    });
  });
});

describe('startHousekeepingOnce', () => {
  it('starts the round once per runtime and returns the same run afterwards', async () => {
    const scope: StartHousekeepingScope = {};
    const start = jest.fn(() => Promise.resolve(RAN));

    const first = startHousekeepingOnce(start, scope);
    const second = startHousekeepingOnce(start, scope);

    expect(second).toBe(first);
    expect(start).toHaveBeenCalledTimes(1);
    await expect(first).resolves.toEqual(RAN);
  });

  it('keeps the run in globalThis by default, so a Fast Refresh re-run gets the same one', () => {
    const start = jest.fn(() => Promise.resolve(RAN));
    try {
      const first = startHousekeepingOnce(start);
      expect(startHousekeepingOnce(start)).toBe(first);
      expect(globalThis.__nordbriseHeimroStartHousekeeping).toBe(first);
    } finally {
      globalThis.__nordbriseHeimroStartHousekeeping = undefined;
    }
  });
});
