import { describe, expect, it, jest } from '@jest/globals';
import {
  createRoomRepository,
  DatabaseError,
  type DeviceId,
  type MigratedDatabase,
  type RoomRepository,
  type SyncDeps,
} from '@nordbrise/home-core';

import { createDataLock } from '../../../services/backup/data-lock';
import { dataAccessFor } from '../../../services/data-access/data-access';
import {
  RestartRequiredError,
  WritesBlockedError,
} from '../../../services/data-access/guarded-repositories';
import type { DatabaseStatus, StartFailureReason } from '../../../services/database/start-database';

// Only the Room repository is replaced, so a test can make it throw `rollback-failed`; the others
// are home-core's own over the stand-in database.
jest.mock('@nordbrise/home-core', () => {
  const actual = jest.requireActual<typeof import('@nordbrise/home-core')>('@nordbrise/home-core');
  return { ...actual, createRoomRepository: jest.fn(actual.createRoomRepository) };
});

const NEW_ID = '019a0000-0000-7000-8000-000000000001';
const DEVICE_ID = '019a0000-0000-7000-8000-0000000000aa' as DeviceId;

const syncDeps: SyncDeps = {
  clock: { now: () => new Date(1_795_107_600_000) },
  newId: jest.fn(() => NEW_ID),
};

const connectionState = () => 'current' as const;

// A stand-in: these tests never reach the database (the guard refuses first, or nothing is built).
const database = { fake: 'database' } as unknown as MigratedDatabase;

const ready: DatabaseStatus = {
  kind: 'ready',
  database,
  deviceId: DEVICE_ID,
  snapshotPath: null,
};

function failed(reason: StartFailureReason): DatabaseStatus {
  return { kind: 'failed', reason, restartRequired: false, storageFull: false, bytesNeeded: null };
}

describe('dataAccessFor', () => {
  it('hands out the repositories and the ID generator for a ready database', () => {
    const access = dataAccessFor(ready, {
      syncDeps,
      gate: createDataLock(),
      connectionState,
      onRollbackFailed: jest.fn(),
    });

    expect(access.kind).toBe('ready');
    if (access.kind !== 'ready') return;
    expect(Object.keys(access.repositories).sort()).toEqual([
      'annotation',
      'calibration',
      'contact',
      'device',
      'document',
      'floor',
      'hint',
      'measurement',
      'photo',
      'photoAlignment',
      'property',
      'room',
      'trash',
      'wall',
    ]);
    expect(access.newId).toBe(syncDeps.newId);
  });

  it('guards the writes with the given gate', () => {
    const access = dataAccessFor(ready, {
      syncDeps,
      gate: { writesBlocked: () => true },
      connectionState,
      onRollbackFailed: jest.fn(),
    });

    if (access.kind !== 'ready') throw new Error('expected a ready data access');
    expect(() => access.repositories.property.create(NEW_ID, { name: 'Haus' })).toThrow(
      WritesBlockedError,
    );
  });

  it('closes its own database after a rollback-failed and then refuses every call', () => {
    const rollbackFailed = new DatabaseError({ code: 'rollback-failed' });
    jest.mocked(createRoomRepository).mockReturnValueOnce({
      create: () => {
        throw rollbackFailed;
      },
    } as unknown as RoomRepository);
    const onRollbackFailed = jest.fn();
    const access = dataAccessFor(ready, {
      syncDeps,
      gate: createDataLock(),
      connectionState,
      onRollbackFailed,
    });
    if (access.kind !== 'ready') throw new Error('expected a ready data access');

    expect(() => access.repositories.room.create(NEW_ID, { floorId: NEW_ID, name: 'Bad' })).toThrow(
      rollbackFailed,
    );

    expect(onRollbackFailed).toHaveBeenCalledTimes(1);
    expect(onRollbackFailed).toHaveBeenCalledWith(database);
    // The stand-in database is never reached: the guard refuses before the repository runs.
    expect(() => access.repositories.property.create(NEW_ID, { name: 'Haus' })).toThrow(
      RestartRequiredError,
    );
  });

  it.each<StartFailureReason>(['migration-failed', 'data-folder-unexpected', 'unexpected'])(
    'hands out no repositories when the start failed with %s (safe mode)',
    (reason) => {
      const access = dataAccessFor(failed(reason), {
        syncDeps,
        gate: createDataLock(),
        connectionState,
        onRollbackFailed: jest.fn(),
      });

      expect(access).toEqual({ kind: 'unavailable', reason });
      expect('repositories' in access).toBe(false);
    },
  );
});
