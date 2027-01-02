// "Endgültig löschen" of one group under the data lock (#165): the safety checks, the purge, the
// file step, and that every error comes back as an outcome. home-core's purge is mocked here; it
// is tested on real SQLite in `trash-purge-checkpoint.test.ts`.
import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import {
  DatabaseError,
  purgeTrashGroup,
  type DeviceId,
  type MigratedDatabase,
  type TrashGroupPurgeResult,
  type TrashGroupSummary,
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
import {
  ManualPurgeStepFailedError,
  purgeTrashGroupUnderLock,
  type ManualPurgeOptions,
} from '../../../services/trash/manual-purge';

jest.mock('@nordbrise/home-core', () => {
  const actual = jest.requireActual<typeof import('@nordbrise/home-core')>('@nordbrise/home-core');
  return { ...actual, purgeTrashGroup: jest.fn() };
});

const purgeMock = jest.mocked(purgeTrashGroup);

const DEVICE_ID = '019a0000-0000-7000-8000-0000000000aa' as DeviceId;
const ROOT = { entity: 'photo', id: '019a0000-0000-7000-8000-000000000001' } as const;
/** What the confirmation showed of the group. */
const CONFIRMED: TrashGroupSummary = {
  root: ROOT,
  deletedAt: 1_795_000_000_000,
  counts: { photo: 1 },
  labelPhotos: 0,
};
const NOW_MS = 1_795_107_600_000;
const clock = { now: () => new Date(NOW_MS) };
const database = { fake: 'database' } as unknown as MigratedDatabase;
const ready: DatabaseStatus = { kind: 'ready', database, deviceId: DEVICE_ID, snapshotPath: null };
const safeMode: DatabaseStatus = {
  kind: 'failed',
  reason: 'data-folder-unexpected',
  restartRequired: false,
  storageFull: false,
  bytesNeeded: null,
};

const purged = (walCheckpoint: TrashGroupPurgeResult['walCheckpoint']): TrashGroupPurgeResult => ({
  purgedRows: 3,
  clearedRows: 0,
  filePaths: ['photo/019a0000-0000-7000-8000-000000000001.jpg'],
  walCheckpoint,
});

describe('purgeTrashGroupUnderLock', () => {
  let lock: DataLock;
  let deletePurgedFiles: jest.Mock<ManualPurgeOptions['deletePurgedFiles']>;
  let onRollbackFailed: jest.Mock<(database: MigratedDatabase) => void>;
  let reportError: jest.Mock<(error: unknown) => void>;
  let misses: WalCheckpointMissCounter;
  let keptFiles: KeptPurgedFilesCounter;

  function options(overrides: Partial<ManualPurgeOptions> = {}): ManualPurgeOptions {
    return {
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

  beforeEach(() => {
    purgeMock.mockReset();
    lock = createDataLock();
    deletePurgedFiles = jest.fn<ManualPurgeOptions['deletePurgedFiles']>();
    onRollbackFailed = jest.fn();
    reportError = jest.fn();
    misses = createWalCheckpointMissCounter();
    keptFiles = createKeptPurgedFilesCounter();
  });

  it('purges the group, then hands its files to the file step', async () => {
    purgeMock.mockReturnValue(purged('truncated'));

    await expect(purgeTrashGroupUnderLock(CONFIRMED, options())).resolves.toEqual({
      kind: 'purged',
      purgedRows: 3,
      filesStep: 'done',
      keptFiles: 0,
    });
    // The confirmed state goes along, so home-core refuses a group that changed since (#177).
    expect(purgeMock).toHaveBeenCalledWith(
      { db: database, clock, deviceId: DEVICE_ID },
      ROOT,
      CONFIRMED,
    );
    expect(deletePurgedFiles).toHaveBeenCalledWith({
      context: { db: database, clock, deviceId: DEVICE_ID },
      purge: purged('truncated'),
    });
    expect(misses.read().blocked.count).toBe(0);
    expect(reportError).not.toHaveBeenCalled();
  });

  it('waits for an operation that holds the data lock, and does not block writes', async () => {
    purgeMock.mockReturnValue(purged('truncated'));
    let release: () => void = () => undefined;
    const backup = lock.runExclusive(() => new Promise<void>((resolve) => (release = resolve)), {
      blocksWrites: false,
    });

    const purge = purgeTrashGroupUnderLock(CONFIRMED, options());
    await Promise.resolve();
    expect(purgeMock).not.toHaveBeenCalled();

    release();
    await backup;
    await purge;
    expect(purgeMock).toHaveBeenCalledTimes(1);
    expect(lock.writesBlocked()).toBe(false);
  });

  it('counts a checkpoint miss with the time of the purge', async () => {
    purgeMock.mockReturnValue(purged('blocked'));

    await purgeTrashGroupUnderLock(CONFIRMED, options());

    expect(misses.read().blocked).toEqual({ count: 1, lastAt: NOW_MS });
  });

  it('counts the miss without a time when the clock throws', async () => {
    purgeMock.mockReturnValue(purged('failed'));
    // The purge is mocked, so only the count reads this clock.
    const brokenClock = {
      now: (): Date => {
        throw new Error('synthetic clock failure');
      },
    };

    await purgeTrashGroupUnderLock(CONFIRMED, options({ clock: brokenClock }));

    expect(misses.read().failed).toEqual({ count: 1, lastAt: null });
  });

  it('keeps the purge when the file step throws, and reports it', async () => {
    purgeMock.mockReturnValue(purged('truncated'));
    deletePurgedFiles.mockRejectedValue(new Error('synthetic file failure'));

    await expect(purgeTrashGroupUnderLock(CONFIRMED, options())).resolves.toEqual({
      kind: 'purged',
      purgedRows: 3,
      filesStep: 'failed',
      // The step deleted nothing: its one candidate stays (#167).
      keptFiles: 1,
    });
    expect(keptFiles.read()).toEqual({ manual: 1, automatic: 0, pending: 0 });
    expect(reportError).toHaveBeenCalledWith(expect.any(ManualPurgeStepFailedError));
    expect((reportError.mock.calls[0]?.[0] as ManualPurgeStepFailedError).step).toBe(
      'purged-files',
    );
  });

  it('returns and counts the files the file step left, never as pending (#167)', async () => {
    purgeMock.mockReturnValue(purged('truncated'));
    deletePurgedFiles.mockReturnValue({
      deleted: 1,
      missing: 1,
      kept: 2,
      failed: 1,
      heldBy: null,
    });

    await expect(purgeTrashGroupUnderLock(CONFIRMED, options())).resolves.toEqual({
      kind: 'purged',
      purgedRows: 3,
      filesStep: 'done',
      keptFiles: 3,
    });
    // The screen shows the note right away; the pending count is the automatic purge's only.
    expect(keptFiles.read()).toEqual({ manual: 3, automatic: 0, pending: 0 });
  });

  it('runs nothing outside normal mode', async () => {
    await expect(
      purgeTrashGroupUnderLock(CONFIRMED, options({ databaseStatus: () => safeMode })),
    ).resolves.toEqual({ kind: 'not-normal-mode' });
    expect(purgeMock).not.toHaveBeenCalled();
  });

  it('runs nothing in another database than the confirmed one, whatever markers exist (#354)', async () => {
    const other = { fake: 'other database' } as unknown as MigratedDatabase;
    await expect(
      purgeTrashGroupUnderLock(
        CONFIRMED,
        options({
          databaseStatus: () => ({ ...ready, database: other }),
          documentNames: () => ['data', 'restore.json'],
        }),
      ),
    ).resolves.toEqual({ kind: 'data-replaced' });
    expect(purgeMock).not.toHaveBeenCalled();
    expect(deletePurgedFiles).not.toHaveBeenCalled();
    expect(reportError).not.toHaveBeenCalled();
  });

  it.each(['restore.json', 'restore-rollback.json', 'data.previous'])(
    'runs nothing while %s exists',
    async (marker) => {
      await expect(
        purgeTrashGroupUnderLock(CONFIRMED, options({ documentNames: () => ['data', marker] })),
      ).resolves.toEqual({ kind: 'restore-marker' });
      expect(purgeMock).not.toHaveBeenCalled();
    },
  );

  it.each(['restore.json', 'data.previous'])(
    'purges next to a %s that this start tolerates, but not next to another rest (#430)',
    async (tolerated) => {
      purgeMock.mockReturnValue(purged('truncated'));
      const next = (...names: readonly string[]) =>
        purgeTrashGroupUnderLock(
          CONFIRMED,
          options({
            toleratedMarkers: () => [tolerated],
            documentNames: () => ['data', ...names],
          }),
        );

      expect(await next(tolerated, 'restore-rollback.json')).toEqual({ kind: 'restore-marker' });
      expect(purgeMock).not.toHaveBeenCalled();
      expect(await next(tolerated)).toMatchObject({ kind: 'purged' });
    },
  );

  it('runs nothing when the document directory cannot be listed', async () => {
    const outcome = await purgeTrashGroupUnderLock(
      CONFIRMED,
      options({
        documentNames: () => {
          throw new Error('synthetic list failure');
        },
      }),
    );

    expect(outcome).toEqual({ kind: 'check-failed' });
    expect(purgeMock).not.toHaveBeenCalled();
    expect((reportError.mock.calls[0]?.[0] as ManualPurgeStepFailedError).step).toBe(
      'preconditions',
    );
  });

  it('returns purge-blocked without reporting it and without a file step', async () => {
    const blocked = new DatabaseError({
      code: 'purge-blocked',
      entity: 'room',
      id: ROOT.id,
      reference: { entity: 'wall', column: 'room_id' },
      blockedBy: { state: 'trashed', entity: 'wall', id: ROOT.id },
    });
    purgeMock.mockImplementation(() => {
      throw blocked;
    });

    await expect(purgeTrashGroupUnderLock(CONFIRMED, options())).resolves.toEqual({
      kind: 'failed',
      error: blocked,
    });
    expect(reportError).not.toHaveBeenCalled();
    expect(deletePurgedFiles).not.toHaveBeenCalled();
    expect(onRollbackFailed).not.toHaveBeenCalled();
  });

  it('returns write-failed, reports it and runs no file step', async () => {
    const failed = new DatabaseError({
      code: 'write-failed',
      step: 'statement',
      reason: 'error',
      entity: 'photo',
    });
    purgeMock.mockImplementation(() => {
      throw failed;
    });

    await expect(purgeTrashGroupUnderLock(CONFIRMED, options())).resolves.toEqual({
      kind: 'failed',
      error: failed,
    });
    expect((reportError.mock.calls[0]?.[0] as ManualPurgeStepFailedError).step).toBe('purge');
    expect(deletePurgedFiles).not.toHaveBeenCalled();
    expect(onRollbackFailed).not.toHaveBeenCalled();
  });

  it('closes the connection after rollback-failed, and reports a close that throws', async () => {
    const failed = new DatabaseError({ code: 'rollback-failed' });
    purgeMock.mockImplementation(() => {
      throw failed;
    });
    onRollbackFailed.mockImplementation(() => {
      throw new Error('synthetic close failure');
    });

    await expect(purgeTrashGroupUnderLock(CONFIRMED, options())).resolves.toEqual({
      kind: 'failed',
      error: failed,
    });
    expect(onRollbackFailed).toHaveBeenCalledWith(database);
    expect(
      reportError.mock.calls.map(([error]) => (error as ManualPurgeStepFailedError).step),
    ).toEqual(['purge', 'close-connection']);
  });

  it('never rejects when the reporter throws', async () => {
    purgeMock.mockImplementation(() => {
      throw new Error('synthetic programmer error');
    });
    reportError.mockImplementation(() => {
      throw new Error('synthetic reporter failure');
    });

    await expect(purgeTrashGroupUnderLock(CONFIRMED, options())).resolves.toMatchObject({
      kind: 'failed',
    });
  });

  it('names only the step in its error message', () => {
    const error = new ManualPurgeStepFailedError('purge', new Error('/private/secret/path'));

    expect(error.message).toBe('manual purge step failed: purge');
    expect(error.code).toBe('manualPurgeStepFailed');
  });
});
