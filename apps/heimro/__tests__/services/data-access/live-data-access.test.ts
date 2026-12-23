import { afterEach, describe, expect, it, jest } from '@jest/globals';
import {
  createPropertyRepository,
  DatabaseError,
  type DeviceId,
  type MigratedDatabase,
  type PropertyRepository,
} from '@nordbrise/home-core';

import { appDataLock } from '../../../services/backup/data-lock';
import type { DataAccess } from '../../../services/data-access/data-access';
import { onDataAccessRenewed } from '../../../services/data-access/data-access-slot';
import {
  DataReplacedError,
  RestartRequiredError,
  WritesBlockedError,
  type Repositories,
} from '../../../services/data-access/guarded-repositories';
import {
  liveDataAccess,
  renewLiveDataAccess,
  retryLiveDataAccess,
} from '../../../services/data-access/live-data-access';
import { holdDatabase, releaseDatabase } from '../../../services/database/live-database-slot';
import type { DatabaseStatus, StartFailureReason } from '../../../services/database/start-database';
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

/** Puts `status` into the database slot, instead of what it holds, as the start or a restore does. */
function holdStatus(status: DatabaseStatus): void {
  mockedStart.mockReturnValue(status);
  releaseDatabase();
  holdDatabase({ status, connection: null, dataFolder: 'ready' });
}

function readyStatus(database = {} as MigratedDatabase): DatabaseStatus {
  return {
    kind: 'ready',
    database,
    deviceId: '019a0000-0000-7000-8000-0000000000aa' as DeviceId,
    snapshotPath: null,
  };
}

function failedStatus(reason: StartFailureReason, restartRequired = false): DatabaseStatus {
  return { kind: 'failed', reason, restartRequired, storageFull: false, bytesNeeded: null };
}

/** The next data access gets a Property repository whose `list` works without a database. */
function fakePropertyList() {
  const list = jest.fn(() => []);
  jest
    .mocked(createPropertyRepository)
    .mockReturnValueOnce({ list } as unknown as PropertyRepository);
  return list;
}

function repositoriesOf(access: DataAccess): Repositories {
  if (access.kind !== 'ready') throw new Error('expected a ready data access');
  return access.repositories;
}

afterEach(() => {
  globalThis.__nordbriseWalloryDataLock = undefined;
  globalThis.__nordbriseHeimroDataAccess = undefined;
  releaseDatabase();
});

describe('renewLiveDataAccess (#304)', () => {
  it('replaces the data access by one over the database the slot holds now', () => {
    const oldList = fakePropertyList();
    holdStatus(readyStatus());
    const old = liveDataAccess();
    const newList = fakePropertyList();
    holdStatus(readyStatus());
    const renewed = jest.fn();
    onDataAccessRenewed(renewed);

    const access = renewLiveDataAccess();

    expect(renewed).toHaveBeenCalledTimes(1);
    expect(access).not.toBe(old);
    expect(liveDataAccess()).toBe(access);
    expect(repositoriesOf(access).property.list()).toEqual([]);
    expect(newList).toHaveBeenCalledTimes(1);
    expect(oldList).not.toHaveBeenCalled();
  });

  it('keeps the data access, and tells no screen, while the slot holds the same start', () => {
    holdStatus(readyStatus());
    const access = liveDataAccess();
    const renewed = jest.fn();
    onDataAccessRenewed(renewed);

    expect(renewLiveDataAccess()).toBe(access);

    expect(renewed).not.toHaveBeenCalled();
  });

  it('takes the repositories away once no database is held, and gives new ones back later', () => {
    holdStatus(readyStatus());
    liveDataAccess();

    holdStatus(failedStatus('restore-recovery-failed'));
    expect(renewLiveDataAccess()).toEqual({
      kind: 'unavailable',
      reason: 'restore-recovery-failed',
    });

    holdStatus(readyStatus());
    expect(renewLiveDataAccess().kind).toBe('ready');
  });

  it.each([
    ['another database', readyStatus(), DataReplacedError],
    ['a placeholder without a connection', failedStatus('unexpected'), DataReplacedError],
    ['a start that asks for a restart', failedStatus('unexpected', true), RestartRequiredError],
  ])('refuses the old repositories as soon as the slot holds %s', (_case, status, expected) => {
    const list = fakePropertyList();
    holdStatus(readyStatus());
    const { property } = repositoriesOf(liveDataAccess());
    expect(property.list()).toEqual([]);
    list.mockClear();

    // Before any renewal: a flow that waited for a dialog may call right now.
    holdStatus(status);

    expect(() => property.list()).toThrow(expected);
    expect(() => property.create('synthetic-id', { name: 'Haus' })).toThrow(expected);
    expect(list).not.toHaveBeenCalled();
  });

  it('refuses the old repositories while the slot is empty', () => {
    holdStatus(readyStatus());
    const { property } = repositoriesOf(liveDataAccess());
    releaseDatabase();

    expect(() => property.list()).toThrow(DataReplacedError);
  });

  it('keeps the renewed data access after Fast Refresh, which re-runs every module', () => {
    holdStatus(readyStatus());
    liveDataAccess();
    holdStatus(readyStatus());
    const access = renewLiveDataAccess();
    mockedStart.mockClear();

    jest.isolateModules(() => {
      const again = jest.requireActual<
        typeof import('../../../services/data-access/live-data-access')
      >('../../../services/data-access/live-data-access');

      expect(again.liveDataAccess()).toBe(access);
    });
  });
});

describe('liveDataAccess', () => {
  it('builds the data access from the live start, its sync deps and the app data lock', async () => {
    holdStatus(readyStatus());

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
    holdStatus(readyStatus(database));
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
    holdStatus(failedStatus('unexpected'));

    expect(liveDataAccess()).toEqual({ kind: 'unavailable', reason: 'unexpected' });
  });
});

describe('retryLiveDataAccess', () => {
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
    holdStatus(failedStatus('snapshot-failed'));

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
