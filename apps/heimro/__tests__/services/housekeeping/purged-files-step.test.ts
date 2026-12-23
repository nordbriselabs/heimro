// The purge's file step (#188): which files it deletes after a purge, what it keeps, how it
// counts, and that it runs under the same, uninterrupted data lock as the purge. home-core's
// `selectPurgedFilesToDelete` and the purges are mocked here; the selection is tested on real
// SQLite in `packages/home-core/src/backup/purged-files.test.ts`.
import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import {
  createInMemoryPurgeSkipCounter,
  purgeTrashGroup,
  runAutomaticPurge,
  selectPurgedFilesToDelete,
  type AutomaticPurgeOutcome,
  type DeviceId,
  type MigratedDatabase,
  type OpenScratchDatabase,
  type PurgedFilesSelection,
  type RepositoryContext,
  type TrashGroupPurgeResult,
  type TrashGroupSummary,
  type TrashPurgeResult,
} from '@nordbrise/home-core';

import { createDataLock, type DataLock } from '../../../services/backup/data-lock';
import type { DatabaseStatus } from '../../../services/database/start-database';
import {
  describeHousekeepingError,
  PLACEHOLDER_SLOTS,
  runHousekeeping,
} from '../../../services/housekeeping/housekeeping-run';
import {
  createPurgedFilesStep,
  type PurgedFilesStepDeps,
} from '../../../services/housekeeping/purged-files-step';
import { createKeptPurgedFilesCounter } from '../../../services/housekeeping/kept-purged-files';
import { createWalCheckpointMissCounter } from '../../../services/housekeeping/wal-checkpoint-misses';
import { purgeTrashGroupUnderLock } from '../../../services/trash/manual-purge';
import { createFakeFileTree, type FakeFileTree } from '../../../test-support/fake-file-tree';

jest.mock('@nordbrise/home-core', () => {
  const actual = jest.requireActual<typeof import('@nordbrise/home-core')>('@nordbrise/home-core');
  return {
    ...actual,
    selectPurgedFilesToDelete: jest.fn(),
    purgeTrashGroup: jest.fn(),
    runAutomaticPurge: jest.fn(),
  };
});

const selectMock = jest.mocked(selectPurgedFilesToDelete);
const purgeGroupMock = jest.mocked(purgeTrashGroup);
const automaticPurgeMock = jest.mocked(runAutomaticPurge);

const DATA = '/doc/data';
const FILES = `${DATA}/files`;
const PURGED = 'photo/019a0000-0000-7000-8000-000000000001.jpg';
const SHARED = 'photo/019a0000-0000-7000-8000-000000000002.jpg';
const OTHER = 'document/019a0000-0000-7000-8000-000000000003.pdf';
const DEVICE_ID = '019a0000-0000-7000-8000-0000000000aa' as DeviceId;
const database = { fake: 'database' } as unknown as MigratedDatabase;
const clock = { now: () => new Date(1_795_107_600_000) };
const context: RepositoryContext = { db: database, clock, deviceId: DEVICE_ID };
const openScratchDatabase: OpenScratchDatabase = () => {
  throw new Error('unreachable: selectPurgedFilesToDelete is mocked');
};

/** An automatic purge that purged one group with `filePaths` and checkpointed. */
function ranWith(filePaths: readonly string[]): AutomaticPurgeOutcome {
  const purge: TrashPurgeResult = {
    purgedGroups: 1,
    purgedRows: 1,
    filePaths,
    blocked: [],
    failed: [],
    stopped: false,
    walCheckpoint: 'truncated',
  };
  return { kind: 'ran', purge, changeLogTruncated: true, truncationError: null };
}

function selection(
  deletable: readonly string[],
  kept: number,
  heldBy: PurgedFilesSelection['heldBy'] = null,
): PurgedFilesSelection {
  return { deletable, kept, heldBy };
}

/** A tree with the given stored files under `data/files/`. */
function treeWith(...paths: string[]): FakeFileTree {
  const tree = createFakeFileTree();
  for (const path of paths) tree.stat.addFile(`${FILES}/${path}`, 100);
  return tree;
}

let tree: FakeFileTree;
let loadFileTree: jest.Mock<() => FakeFileTree>;
let dataFolder: jest.Mock<() => string>;

function deps(overrides: Partial<PurgedFilesStepDeps> = {}): PurgedFilesStepDeps {
  return { openScratchDatabase, dataFolder, loadFileTree, ...overrides };
}

beforeEach(() => {
  selectMock.mockReset();
  purgeGroupMock.mockReset();
  automaticPurgeMock.mockReset();
  tree = treeWith(PURGED, SHARED, OTHER);
  loadFileTree = jest.fn(() => tree);
  dataFolder = jest.fn(() => DATA);
});

describe('createPurgedFilesStep', () => {
  it('deletes the file of a purged entry', () => {
    selectMock.mockReturnValue(selection([PURGED], 0));

    const counts = createPurgedFilesStep(deps())({ context, purge: { filePaths: [PURGED] } });

    expect(counts).toEqual({ deleted: 1, missing: 0, kept: 0, failed: 0, heldBy: null });
    expect(tree.unlinked).toEqual([`${FILES}/${PURGED}`]);
    expect(tree.stat.lstat(`${FILES}/${OTHER}`)).toEqual({ type: 'file', size: 100 });
  });

  it('asks the selection once, with the database and only the purge candidates', () => {
    selectMock.mockReturnValue(selection([PURGED], 1));

    createPurgedFilesStep(deps())({ context, purge: { filePaths: [PURGED, SHARED] } });

    expect(selectMock).toHaveBeenCalledTimes(1);
    expect(selectMock).toHaveBeenCalledWith(database, [PURGED, SHARED], { openScratchDatabase });
  });

  it('keeps a shared file that a row still names, and counts it', () => {
    // The selection leaves out a path any row still names.
    selectMock.mockReturnValue(selection([PURGED], 1));

    const counts = createPurgedFilesStep(deps())({
      context,
      purge: { filePaths: [PURGED, SHARED] },
    });

    expect(counts).toEqual({ deleted: 1, missing: 0, kept: 1, failed: 0, heldBy: null });
    expect(tree.stat.lstat(`${FILES}/${SHARED}`)).toEqual({ type: 'file', size: 100 });
  });

  it('never trusts the candidates blindly: deletes only what the selection freed', () => {
    selectMock.mockReturnValue(selection([], 2));

    const counts = createPurgedFilesStep(deps())({
      context,
      purge: { filePaths: [PURGED, SHARED] },
    });

    expect(counts.deleted).toBe(0);
    expect(tree.calls).toEqual([]);
  });

  it.each(['schema-check-failed', 'column-missing', 'invalid-path'] as const)(
    'deletes nothing and counts every candidate while D1 holds (%s)',
    (heldBy) => {
      selectMock.mockReturnValue(selection([], 3, heldBy));

      const counts = createPurgedFilesStep(deps())({
        context,
        purge: { filePaths: [PURGED, SHARED, OTHER] },
      });

      expect(counts).toEqual({ deleted: 0, missing: 0, kept: 3, failed: 0, heldBy });
      expect(tree.calls).toEqual([]);
      expect(loadFileTree).not.toHaveBeenCalled();
      expect(dataFolder).not.toHaveBeenCalled();
    },
  );

  it('goes on after a failing unlink and counts it as failed', () => {
    selectMock.mockReturnValue(selection([OTHER, PURGED, SHARED], 0));
    tree.failUnlink(`${FILES}/${OTHER}`, new Error(`EACCES ${FILES}/${OTHER}`));

    const counts = createPurgedFilesStep(deps())({
      context,
      purge: { filePaths: [OTHER, PURGED, SHARED] },
    });

    expect(counts).toEqual({ deleted: 2, missing: 0, kept: 0, failed: 1, heldBy: null });
    expect(tree.unlinked).toEqual([`${FILES}/${PURGED}`, `${FILES}/${SHARED}`]);
    expect(tree.stat.lstat(`${FILES}/${OTHER}`)).toEqual({ type: 'file', size: 100 });
  });

  it('counts a link or a folder in the place of a file as failed and deletes neither', () => {
    tree.stat.remove(`${FILES}/${PURGED}`);
    tree.stat.addSymlink(`${FILES}/${PURGED}`, `${FILES}/${OTHER}`);
    tree.stat.remove(`${FILES}/${SHARED}`);
    tree.stat.addDirectory(`${FILES}/${SHARED}`);
    selectMock.mockReturnValue(selection([PURGED, SHARED], 0));

    const counts = createPurgedFilesStep(deps())({
      context,
      purge: { filePaths: [PURGED, SHARED] },
    });

    expect(counts).toEqual({ deleted: 0, missing: 0, kept: 0, failed: 2, heldBy: null });
    expect(tree.unlinked).toEqual([]);
    expect(tree.stat.lstat(`${FILES}/${OTHER}`)).toEqual({ type: 'file', size: 100 });
  });

  it('counts a file that is already gone as missing', () => {
    tree.stat.remove(`${FILES}/${PURGED}`);
    selectMock.mockReturnValue(selection([PURGED], 0));

    const counts = createPurgedFilesStep(deps())({ context, purge: { filePaths: [PURGED] } });

    expect(counts).toEqual({ deleted: 0, missing: 1, kept: 0, failed: 0, heldBy: null });
  });

  it('deletes no file when the selection throws, and throws on', () => {
    const error = new Error('synthetic read failure');
    selectMock.mockImplementation(() => {
      throw error;
    });

    expect(() =>
      createPurgedFilesStep(deps())({ context, purge: { filePaths: [PURGED] } }),
    ).toThrow(error);
    expect(loadFileTree).not.toHaveBeenCalled();
    expect(tree.calls).toEqual([]);
  });

  it('leaves only an orphan when it crashes between the COMMIT and the delete', () => {
    // The purge committed; the file tree cannot be loaded, as after a crash nothing is unlinked.
    selectMock.mockReturnValue(selection([PURGED], 0));
    const crash = new Error('synthetic crash');
    loadFileTree.mockImplementation(() => {
      throw crash;
    });

    expect(() =>
      createPurgedFilesStep(deps())({ context, purge: { filePaths: [PURGED] } }),
    ).toThrow(crash);
    // The row is gone (purge committed), the file is still there: an orphan for #50, never a row
    // without its file.
    expect(tree.stat.lstat(`${FILES}/${PURGED}`)).toEqual({ type: 'file', size: 100 });
  });

  it('deletes no file when the data folder cannot be resolved', () => {
    selectMock.mockReturnValue(selection([PURGED], 0));
    dataFolder.mockImplementation(() => {
      throw new Error('synthetic uri failure');
    });

    expect(() =>
      createPurgedFilesStep(deps())({ context, purge: { filePaths: [PURGED] } }),
    ).toThrow();
    expect(tree.calls).toEqual([]);
  });

  it('returns frozen counts without any path', () => {
    selectMock.mockReturnValue(selection([PURGED], 1));

    const counts = createPurgedFilesStep(deps())({
      context,
      purge: { filePaths: [PURGED, SHARED] },
    });

    expect(Object.isFrozen(counts)).toBe(true);
    expect(JSON.stringify(counts)).not.toContain('/');
    expect(JSON.stringify(counts)).not.toContain('019a');
  });
});

describe('the file step under the data lock', () => {
  const ready: DatabaseStatus = {
    kind: 'ready',
    database,
    deviceId: DEVICE_ID,
    snapshotPath: null,
  };

  /**
   * Records whether the lock is held at the selection and at every unlink, and queues another
   * operation at the selection, which must start only after the last unlink.
   */
  function watchLock(lock: DataLock): string[] {
    const events: string[] = [];
    selectMock.mockImplementation(() => {
      events.push(`select busy=${String(lock.isBusy())}`);
      void lock.runExclusive(
        () => {
          events.push('other operation');
          return Promise.resolve();
        },
        { blocksWrites: false },
      );
      return selection([PURGED, OTHER], 0);
    });
    tree.onCall((operation) => {
      if (operation === 'unlink') events.push(`unlink busy=${String(lock.isBusy())}`);
    });
    return events;
  }

  it('selects and unlinks in one hold of the lock for "Endgültig löschen"', async () => {
    const lock = createDataLock();
    const events = watchLock(lock);
    const confirmed: TrashGroupSummary = {
      root: { entity: 'photo', id: '019a0000-0000-7000-8000-000000000001' },
      deletedAt: 1_795_000_000_000,
      counts: { photo: 1 },
    };
    const purged: TrashGroupPurgeResult = {
      purgedRows: 1,
      clearedRows: 0,
      filePaths: [PURGED, OTHER],
      walCheckpoint: 'truncated',
    };
    purgeGroupMock.mockImplementation(() => {
      events.push('purge');
      return purged;
    });

    const outcome = await purgeTrashGroupUnderLock(confirmed, {
      lock,
      databaseStatus: () => ready,
      isConfirmedDatabase: (held) => held === database,
      clock,
      documentNames: () => ['data'],
      deletePurgedFiles: createPurgedFilesStep(deps()),
      checkpointMisses: createWalCheckpointMissCounter(),
      keptFiles: createKeptPurgedFilesCounter(),
      onRollbackFailed: jest.fn(),
      reportError: jest.fn(),
    });
    await lock.runExclusive(() => Promise.resolve(), { blocksWrites: false });

    expect(outcome).toEqual({ kind: 'purged', purgedRows: 1, filesStep: 'done', keptFiles: 0 });
    expect(events).toEqual([
      'purge',
      'select busy=true',
      'unlink busy=true',
      'unlink busy=true',
      'other operation',
    ]);
  });

  it('selects and unlinks in one hold of the lock in the housekeeping round', async () => {
    const lock = createDataLock();
    const events = watchLock(lock);
    automaticPurgeMock.mockImplementation(() => {
      events.push('purge');
      return ranWith([PURGED, OTHER]);
    });
    const reportError = jest.fn();

    const outcome = await runHousekeeping({
      lock,
      databaseStatus: () => ready,
      clock,
      documentNames: () => ['data'],
      skipCounter: createInMemoryPurgeSkipCounter(),
      checkpointMisses: createWalCheckpointMissCounter(),
      keptFiles: createKeptPurgedFilesCounter(),
      slots: { ...PLACEHOLDER_SLOTS, deletePurgedFiles: createPurgedFilesStep(deps()) },
      onRollbackFailed: jest.fn(),
      reportError,
    });
    await lock.runExclusive(() => Promise.resolve(), { blocksWrites: false });

    expect(outcome).toMatchObject({ kind: 'ran' });
    expect(reportError).not.toHaveBeenCalled();
    expect(events).toEqual([
      'purge',
      'select busy=true',
      'unlink busy=true',
      'unlink busy=true',
      'other operation',
    ]);
  });

  it('reports a failed step only by codes, never by path or message', async () => {
    const lock = createDataLock();
    selectMock.mockImplementation(() => {
      throw new Error(`synthetic failure at ${FILES}/${PURGED}`);
    });
    automaticPurgeMock.mockReturnValue(ranWith([PURGED]));
    const reported: unknown[] = [];
    const keptFiles = createKeptPurgedFilesCounter();

    await runHousekeeping({
      lock,
      databaseStatus: () => ready,
      clock,
      documentNames: () => ['data'],
      skipCounter: createInMemoryPurgeSkipCounter(),
      checkpointMisses: createWalCheckpointMissCounter(),
      keptFiles,
      slots: { ...PLACEHOLDER_SLOTS, deletePurgedFiles: createPurgedFilesStep(deps()) },
      onRollbackFailed: jest.fn(),
      reportError: (error) => reported.push(error),
    });

    expect(reported.map(describeHousekeepingError)).toEqual([
      { name: 'HousekeepingStepFailedError', code: 'housekeepingStepFailed', step: 'purged-files' },
    ]);
    expect(tree.calls).toEqual([]);
    // Nothing was deleted: the one candidate stays and waits for the calm note (#167).
    expect(keptFiles.read()).toEqual({ manual: 0, automatic: 1, pending: 1 });
  });
});
