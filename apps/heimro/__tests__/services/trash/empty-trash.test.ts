// "Papierkorb leeren" under the data lock (#166): the safety checks, the run with its progress, the
// file step, and that every error comes back as an outcome. home-core's `emptyTrash` is mocked
// here; it is tested on real SQLite in `trash-purge.test.ts`, including a group that fails in the
// middle of a run and rolls back whole.
import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import {
  DatabaseError,
  emptyTrash,
  type DeviceId,
  type EmptyTrashProgress,
  type MigratedDatabase,
  type TrashGroupSummary,
  type TrashPurgeResult,
} from '@nordbrise/home-core';

import { createDataLock, type DataLock } from '../../../services/backup/data-lock';
import type { DatabaseStatus } from '../../../services/database/start-database';
import {
  createKeptPurgedFilesCounter,
  type KeptPurgedFilesCounter,
} from '../../../services/housekeeping/kept-purged-files';
import {
  createWalCheckpointMissCounter,
  type WalCheckpointMissCounter,
} from '../../../services/housekeeping/wal-checkpoint-misses';
import { emptyTrashUnderLock, type EmptyTrashOptions } from '../../../services/trash/empty-trash';
import { ManualPurgeStepFailedError } from '../../../services/trash/manual-purge';

jest.mock('@nordbrise/home-core', () => {
  const actual = jest.requireActual<typeof import('@nordbrise/home-core')>('@nordbrise/home-core');
  return { ...actual, emptyTrash: jest.fn() };
});

const emptyMock = jest.mocked(emptyTrash);

const DEVICE_ID = '019a0000-0000-7000-8000-0000000000aa' as DeviceId;
const PHOTO_ID = '019a0000-0000-7000-8000-000000000001';
const NOW_MS = 1_795_107_600_000;
const clock = { now: () => new Date(NOW_MS) };
const database = { fake: 'database' } as unknown as MigratedDatabase;
const context = { db: database, clock, deviceId: DEVICE_ID };
const ready: DatabaseStatus = { kind: 'ready', database, deviceId: DEVICE_ID, snapshotPath: null };
const safeMode: DatabaseStatus = {
  kind: 'failed',
  reason: 'data-folder-unexpected',
  restartRequired: false,
  storageFull: false,
  bytesNeeded: null,
};

/** What the confirmation showed: one photo. */
const CONFIRMED: readonly TrashGroupSummary[] = [
  {
    root: { entity: 'photo', id: PHOTO_ID },
    deletedAt: NOW_MS - 60_000,
    counts: { photo: 1 },
    labelPhotos: 0,
  },
];

const writeFailed = new DatabaseError({
  code: 'write-failed',
  step: 'statement',
  reason: 'error',
  entity: 'photo',
});
const blocked = new DatabaseError({
  code: 'purge-blocked',
  entity: 'room',
  id: PHOTO_ID,
  reference: { entity: 'wall', column: 'room_id' },
  blockedBy: { state: 'active', entity: 'wall', id: PHOTO_ID },
});

const result = (overrides: Partial<TrashPurgeResult> = {}): TrashPurgeResult => ({
  purgedGroups: 2,
  purgedRows: 5,
  filePaths: [`photo/${PHOTO_ID}.jpg`],
  blocked: [],
  failed: [],
  stopped: false,
  walCheckpoint: 'truncated',
  ...overrides,
});

describe('emptyTrashUnderLock', () => {
  let lock: DataLock;
  let deletePurgedFiles: jest.Mock<EmptyTrashOptions['deletePurgedFiles']>;
  let onRollbackFailed: jest.Mock<(database: MigratedDatabase) => void>;
  let reportError: jest.Mock<(error: unknown) => void>;
  let misses: WalCheckpointMissCounter;
  let keptFiles: KeptPurgedFilesCounter;

  function options(overrides: Partial<EmptyTrashOptions> = {}): EmptyTrashOptions {
    return {
      confirmed: CONFIRMED,
      lock,
      databaseStatus: () => ready,
      isConfirmedDatabase: (held) => held === database,
      clock,
      documentNames: () => ['data', 'backups'],
      deletePurgedFiles,
      checkpointMisses: misses,
      keptFiles,
      onRollbackFailed,
      reportError,
      ...overrides,
    };
  }

  const steps = (): string[] =>
    reportError.mock.calls.map(([error]) => (error as ManualPurgeStepFailedError).step);

  beforeEach(() => {
    emptyMock.mockReset();
    lock = createDataLock();
    deletePurgedFiles = jest.fn<EmptyTrashOptions['deletePurgedFiles']>();
    onRollbackFailed = jest.fn();
    reportError = jest.fn();
    misses = createWalCheckpointMissCounter();
    keptFiles = createKeptPurgedFilesCounter();
  });

  it('empties the trash with progress, then hands the files to the file step', async () => {
    const progress: EmptyTrashProgress = {
      pass: 1,
      triedInPass: 1,
      groupsInPass: 1,
      purgedGroups: 1,
    };
    const seen: EmptyTrashProgress[] = [];
    emptyMock.mockImplementation(async (_context, { onProgress } = {}) => {
      await onProgress?.(progress);
      return result();
    });

    await expect(
      emptyTrashUnderLock(options({ onProgress: (report) => void seen.push(report) })),
    ).resolves.toEqual({
      kind: 'emptied',
      purgedGroups: 2,
      blocked: [],
      failed: [],
      stopped: false,
      filesStep: 'done',
      keptFiles: 0,
    });
    expect(emptyMock).toHaveBeenCalledWith(context, {
      confirmed: CONFIRMED,
      onProgress: expect.any(Function),
    });
    expect(seen).toEqual([progress]);
    expect(deletePurgedFiles).toHaveBeenCalledWith({ context, purge: result() });
    expect(reportError).not.toHaveBeenCalled();
  });

  it('runs without a progress callback', async () => {
    emptyMock.mockResolvedValue(result());

    await emptyTrashUnderLock(options());

    // Only the confirmed groups, each as confirmed: home-core checks them under the lock.
    expect(emptyMock).toHaveBeenCalledWith(context, { confirmed: CONFIRMED });
  });

  it('waits for an operation that holds the data lock, and does not block writes', async () => {
    emptyMock.mockResolvedValue(result());
    let release: () => void = () => undefined;
    const backup = lock.runExclusive(() => new Promise<void>((resolve) => (release = resolve)), {
      blocksWrites: false,
    });

    const run = emptyTrashUnderLock(options());
    await Promise.resolve();
    expect(emptyMock).not.toHaveBeenCalled();

    release();
    await backup;
    await run;
    expect(emptyMock).toHaveBeenCalledTimes(1);
    expect(lock.writesBlocked()).toBe(false);
  });

  it('holds the data lock for the whole run, progress pauses included', async () => {
    let finish: () => void = () => undefined;
    emptyMock.mockImplementation(async (_context, { onProgress } = {}) => {
      await onProgress?.({ pass: 1, triedInPass: 1, groupsInPass: 2, purgedGroups: 1 });
      return result();
    });
    const run = emptyTrashUnderLock(
      options({ onProgress: () => new Promise<void>((resolve) => (finish = resolve)) }),
    );
    const other = jest.fn(() => Promise.resolve());
    const queued = lock.runExclusive(other, { blocksWrites: false });
    await new Promise<void>((resolve) => setTimeout(() => resolve(), 0));
    expect(other).not.toHaveBeenCalled();

    finish();
    await run;
    await queued;
    expect(other).toHaveBeenCalledTimes(1);
  });

  it('returns the blocked and failed groups, reports the failed ones, and counts a miss', async () => {
    const group = { entity: 'photo', id: PHOTO_ID, deletedAt: NOW_MS } as const;
    emptyMock.mockResolvedValue(
      result({
        purgedGroups: 1,
        blocked: [{ group, error: blocked }],
        failed: [{ group, error: writeFailed }],
        walCheckpoint: 'blocked',
      }),
    );

    await expect(emptyTrashUnderLock(options())).resolves.toMatchObject({
      kind: 'emptied',
      purgedGroups: 1,
      blocked: [{ group, error: blocked }],
      failed: [{ group, error: writeFailed }],
      filesStep: 'done',
    });
    expect(steps()).toEqual(['purge']);
    expect(misses.read().blocked).toEqual({ count: 1, lastAt: NOW_MS });
  });

  it('runs no file step when nothing was purged', async () => {
    emptyMock.mockResolvedValue(
      result({ purgedGroups: 0, filePaths: [], walCheckpoint: 'skipped' }),
    );

    await expect(emptyTrashUnderLock(options())).resolves.toMatchObject({
      filesStep: 'skipped',
      keptFiles: 0,
    });
    expect(deletePurgedFiles).not.toHaveBeenCalled();
    expect(keptFiles.read().manual).toBe(0);
  });

  it('closes the connection after rollback-failed and runs no file step', async () => {
    const group = { entity: 'photo', id: PHOTO_ID, deletedAt: NOW_MS } as const;
    emptyMock.mockResolvedValue(
      result({
        purgedGroups: 1,
        failed: [{ group, error: new DatabaseError({ code: 'rollback-failed' }) }],
        stopped: true,
      }),
    );
    onRollbackFailed.mockImplementation(() => {
      throw new Error('synthetic close failure');
    });

    await expect(emptyTrashUnderLock(options())).resolves.toMatchObject({
      kind: 'emptied',
      stopped: true,
      filesStep: 'skipped',
      // No made-up number: these files are left to the orphan cleanup.
      keptFiles: 0,
    });
    expect(keptFiles.read().manual).toBe(0);
    expect(onRollbackFailed).toHaveBeenCalledWith(database);
    expect(deletePurgedFiles).not.toHaveBeenCalled();
    expect(steps()).toEqual(['purge', 'close-connection']);
  });

  it('counts the files the step left, also beside blocked and failed groups', async () => {
    const group = { entity: 'photo', id: PHOTO_ID, deletedAt: NOW_MS } as const;
    emptyMock.mockResolvedValue(
      result({
        blocked: [{ group, error: blocked }],
        failed: [{ group, error: writeFailed }],
      }),
    );
    deletePurgedFiles.mockResolvedValue({
      deleted: 4,
      missing: 1,
      kept: 2,
      failed: 1,
      heldBy: null,
    });

    await expect(emptyTrashUnderLock(options())).resolves.toMatchObject({
      kind: 'emptied',
      filesStep: 'done',
      keptFiles: 3,
    });
    // The screen shows the note at once, so nothing is pending.
    expect(keptFiles.read()).toEqual({ manual: 3, automatic: 0, pending: 0 });
  });

  it('keeps the purge when the file step throws, reports it and counts each file once', async () => {
    emptyMock.mockResolvedValue(
      result({ filePaths: ['photo/a.jpg', 'photo/b.jpg', 'photo/a.jpg'] }),
    );
    deletePurgedFiles.mockRejectedValue(new Error('synthetic file failure'));

    await expect(emptyTrashUnderLock(options())).resolves.toMatchObject({
      kind: 'emptied',
      purgedGroups: 2,
      filesStep: 'failed',
      keptFiles: 2,
    });
    expect(keptFiles.read()).toEqual({ manual: 2, automatic: 0, pending: 0 });
    expect(steps()).toEqual(['purged-files']);
  });

  it('returns a run that threw as failed and reports it', async () => {
    const failure = new DatabaseError({ code: 'read-failed', entity: 'photo' });
    emptyMock.mockRejectedValue(failure);

    await expect(emptyTrashUnderLock(options())).resolves.toEqual({
      kind: 'failed',
      error: failure,
    });
    expect(keptFiles.read().manual).toBe(0);
    expect(steps()).toEqual(['purge']);
    expect(deletePurgedFiles).not.toHaveBeenCalled();
  });

  it('runs nothing outside normal mode', async () => {
    await expect(emptyTrashUnderLock(options({ databaseStatus: () => safeMode }))).resolves.toEqual(
      { kind: 'not-normal-mode' },
    );
    expect(emptyMock).not.toHaveBeenCalled();
  });

  it('runs nothing in another database than the confirmed one (#354)', async () => {
    const other = { fake: 'other database' } as unknown as MigratedDatabase;
    await expect(
      emptyTrashUnderLock(options({ databaseStatus: () => ({ ...ready, database: other }) })),
    ).resolves.toEqual({ kind: 'data-replaced' });
    expect(emptyMock).not.toHaveBeenCalled();
    expect(deletePurgedFiles).not.toHaveBeenCalled();
  });

  it.each(['restore.json', 'restore-rollback.json', 'data.previous'])(
    'runs nothing while %s exists that this start does not tolerate',
    async (name) => {
      const others = ['restore.json', 'restore-rollback.json', 'data.previous'].filter(
        (other) => other !== name,
      );
      for (const toleratedMarkers of [undefined, () => others]) {
        await expect(
          emptyTrashUnderLock(options({ toleratedMarkers, documentNames: () => ['data', name] })),
        ).resolves.toEqual({ kind: 'restore-marker' });
      }
      expect(emptyMock).not.toHaveBeenCalled();
    },
  );

  it('runs nothing when the document directory cannot be listed', async () => {
    await expect(
      emptyTrashUnderLock(
        options({
          documentNames: () => {
            throw new Error('synthetic list failure');
          },
        }),
      ),
    ).resolves.toEqual({ kind: 'check-failed' });
    expect(emptyMock).not.toHaveBeenCalled();
    expect(steps()).toEqual(['preconditions']);
  });

  it('never rejects when the reporter throws', async () => {
    emptyMock.mockRejectedValue(new Error('synthetic programmer error'));
    reportError.mockImplementation(() => {
      throw new Error('synthetic reporter failure');
    });

    await expect(emptyTrashUnderLock(options())).resolves.toMatchObject({ kind: 'failed' });
  });
});
