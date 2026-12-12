import { afterEach, describe, expect, it, jest } from '@jest/globals';
import {
  createPropertyRepository,
  DatabaseError,
  type DeviceId,
  type MigratedDatabase,
  type PropertyRepository,
} from '@nordbrise/home-core';

import { appDataLock } from '../../../services/backup/data-lock';
import {
  RestartRequiredError,
  WritesBlockedError,
} from '../../../services/data-access/guarded-repositories';
import {
  liveDataAccess,
  retryLiveDataAccess,
} from '../../../services/data-access/live-data-access';
import {
  closeLiveDatabaseAfterRollbackFailed,
  createLiveDatabaseStartRetry,
  liveSyncDeps,
  startLiveDatabase,
} from '../../../services/database/live-database';
import type { DatabaseStartRetry } from '../../../services/database/retry-database-start';
import type { SafeModeFailure } from '../../../services/database/safe-mode-message';

// The real start opens native modules; its wiring is tested in live-database.test.ts.
jest.mock('../../../services/database/live-database', () => ({
  startLiveDatabase: jest.fn(),
  createLiveDatabaseStartRetry: jest.fn(),
  closeLiveDatabaseAfterRollbackFailed: jest.fn(),
  liveSyncDeps: { clock: { now: () => new Date(0) }, newId: () => 'synthetic-id' },
}));

// Only the Property repository is replaced, so a test can make it throw `rollback-failed`.
jest.mock('@nordbrise/home-core', () => {
  const actual = jest.requireActual<typeof import('@nordbrise/home-core')>('@nordbrise/home-core');
  return { ...actual, createPropertyRepository: jest.fn(actual.createPropertyRepository) };
});

const mockedStart = jest.mocked(startLiveDatabase);
const mockedCreateRetry = jest.mocked(createLiveDatabaseStartRetry);

describe('liveDataAccess', () => {
  afterEach(() => {
    globalThis.__nordbriseWalloryDataLock = undefined;
  });

  it('builds the data access from the live start, its sync deps and the app data lock', async () => {
    mockedStart.mockReturnValue({
      kind: 'ready',
      database: {} as MigratedDatabase,
      deviceId: '019a0000-0000-7000-8000-0000000000aa' as DeviceId,
      snapshotPath: null,
    });

    const access = liveDataAccess();

    if (access.kind !== 'ready') throw new Error('expected a ready data access');
    expect(access.newId).toBe(liveSyncDeps.newId);
    // The app data lock is the gate: a restore that holds it blocks the writes.
    let release: () => void = () => undefined;
    const restore = appDataLock().runExclusive(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
      { blocksWrites: true },
    );
    await Promise.resolve();
    expect(() => access.repositories.property.create('synthetic-id', { name: 'Haus' })).toThrow(
      WritesBlockedError,
    );
    release();
    await restore;
  });

  it('closes the live database after a rollback-failed and refuses every later call', () => {
    const database = {} as MigratedDatabase;
    mockedStart.mockReturnValue({
      kind: 'ready',
      database,
      deviceId: '019a0000-0000-7000-8000-0000000000aa' as DeviceId,
      snapshotPath: null,
    });
    const rollbackFailed = new DatabaseError({ code: 'rollback-failed' });
    jest.mocked(createPropertyRepository).mockReturnValueOnce({
      update: () => {
        throw rollbackFailed;
      },
    } as unknown as PropertyRepository);

    const access = liveDataAccess();

    if (access.kind !== 'ready') throw new Error('expected a ready data access');
    expect(() => access.repositories.property.update('synthetic-id', { name: 'Haus' })).toThrow(
      rollbackFailed,
    );
    expect(closeLiveDatabaseAfterRollbackFailed).toHaveBeenCalledWith(database);
    expect(() => access.repositories.room.listByFloor('synthetic-id')).toThrow(
      RestartRequiredError,
    );
  });

  it('hands out no repositories when the live start failed', () => {
    mockedStart.mockReturnValue({
      kind: 'failed',
      reason: 'unexpected',
      restartRequired: false,
      storageFull: false,
      bytesNeeded: null,
    });

    expect(liveDataAccess()).toEqual({ kind: 'unavailable', reason: 'unexpected' });
  });
});

describe('retryLiveDataAccess', () => {
  afterEach(() => {
    globalThis.__nordbriseWalloryDataLock = undefined;
  });

  it('retries under the app data lock and hands out the data access for the new status', async () => {
    const failure: SafeModeFailure = {
      status: {
        kind: 'failed',
        reason: 'snapshot-failed',
        restartRequired: false,
        storageFull: false,
        bytesNeeded: null,
      },
      hasConnection: true,
    };
    const retry = jest.fn<DatabaseStartRetry>().mockResolvedValue({ kind: 'retried', failure });
    mockedCreateRetry.mockReturnValue(retry);
    mockedStart.mockReturnValue({
      kind: 'failed',
      reason: 'snapshot-failed',
      restartRequired: false,
      storageFull: false,
      bytesNeeded: null,
    });

    const first = await retryLiveDataAccess();
    await retryLiveDataAccess();

    expect(mockedCreateRetry).toHaveBeenCalledTimes(1);
    expect(mockedCreateRetry).toHaveBeenCalledWith(appDataLock());
    expect(retry).toHaveBeenCalledTimes(2);
    expect(first).toEqual({
      outcome: { kind: 'retried', failure },
      dataAccess: { kind: 'unavailable', reason: 'snapshot-failed' },
    });
  });
});
