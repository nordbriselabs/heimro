// R0 of a restore without existing data (ADR-0057 §1): the slot, the state of the device by the native
// `list` and `lstat`, the process, and that nothing is changed before the restore runs.
import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { DeviceId, MigratedDatabase } from '@nordbrise/home-core';

import { createDataLock, type DataLock } from '../../../services/backup/data-lock';
import { isDataMissing } from '../../../services/backup/missing-data-look';
import type { RestoreRecoveryFiles } from '../../../services/backup/restore-recovery';
import { beginRestoreWithoutData } from '../../../services/backup/restore-start';
import type { SlotScope } from '../../../services/database/live-database-slot';
import type {
  OpenedDatabase,
  StartedDatabase,
  StartFailureReason,
} from '../../../services/database/start-database';
import { createFileSaveGuard, type FileSaveGuard } from '../../../services/files/file-save-guard';
import { createFakeFileTree, type FakeFileTree } from '../../../test-support/fake-file-tree';
import {
  createFakeRestoreLatchProcess,
  type FakeRestoreLatchProcess,
} from '../../../test-support/fake-restore-latch';
import {
  createFakeRuntimeCountProcess,
  type FakeRuntimeCountProcess,
} from '../../../test-support/fake-runtime-count';

const DOCUMENTS = '/doc';
const at = (name: string): string => `${DOCUMENTS}/${name}`;
const FIXED_NAMES = [
  'data',
  'data.previous',
  'data.failed',
  'data.discard',
  'restore.json',
  'restore-rollback.json',
];

let tree: FakeFileTree;
let files: RestoreRecoveryFiles;
let scope: SlotScope;
let lock: DataLock;
let guard: FileSaveGuard;
let latch: FakeRestoreLatchProcess;
let runtimes: FakeRuntimeCountProcess;
let abort: AbortController;
let errors: unknown[];
let operation: jest.Mock<(started: StartedDatabase) => Promise<string>>;

const never = (): never => {
  throw new Error('test: the look must change nothing');
};

const connection: OpenedDatabase = { database: {} as never, close: () => undefined };

function failedStart(
  reason: StartFailureReason,
  restartRequired = false,
  opened: OpenedDatabase | null = null,
): StartedDatabase {
  return {
    status: { kind: 'failed', reason, restartRequired, storageFull: false, bytesNeeded: null },
    connection: opened,
    dataFolder: 'unexpected',
  };
}

const READY: StartedDatabase = {
  status: {
    kind: 'ready',
    database: connection.database as MigratedDatabase,
    deviceId: '019a0000-0000-7000-8000-0000000000aa' as DeviceId,
    snapshotPath: null,
  },
  connection,
  dataFolder: 'ready',
};

const begin = () =>
  beginRestoreWithoutData(
    {
      guard,
      lock,
      files,
      loadRuntimeCount: () => runtimes.load(),
      loadLatch: () => latch.load(),
      signal: abort.signal,
      onWaitingForSave: () => undefined,
      reportError: (error) => errors.push(error),
      scope,
    },
    operation,
  );

beforeEach(() => {
  tree = createFakeFileTree();
  tree.stat.addDirectory(at('snapshots'));
  files = {
    documentDirectory: DOCUMENTS,
    fileStat: tree,
    list: (path) => tree.list(path).map(({ name }) => name),
    rename: never,
    createEmptyFile: never,
    readHeader: never,
    removeFile: never,
    removeDirectory: never,
  };
  scope = { __nordbriseWalloryLiveDatabase: failedStart('data-folder-unexpected') };
  lock = createDataLock();
  guard = createFileSaveGuard();
  latch = createFakeRestoreLatchProcess();
  runtimes = createFakeRuntimeCountProcess();
  abort = new AbortController();
  errors = [];
  operation = jest.fn(async (_started: StartedDatabase) => 'restored');
});

describe('isDataMissing', () => {
  it('is true for snapshots/ alone, also next to backups and every data.damaged-*', () => {
    for (const name of ['5', '5-1', '5-unused', '5-unread', 'anything']) {
      tree.stat.addFile(at(`data.damaged-${name}/home.db`), 1);
    }
    tree.stat.addFile(at('backups/safety/pending.zip'), 1);

    expect(isDataMissing(files, 'none')).toBe(true);
    expect(isDataMissing(files, 'own')).toBe(false);

    tree.stat.addDirectory(at('restore-staging'));
    expect(isDataMissing(files, 'none')).toBe(false);
    expect(isDataMissing(files, 'own')).toBe(true);
  });

  describe.each(FIXED_NAMES)('next to %s', (name) => {
    it.each<[string, () => void]>([
      ['a folder', () => tree.stat.addDirectory(at(name))],
      ['a file', () => tree.stat.addFile(at(name), 0)],
      ['a dangling link', () => tree.stat.addSymlink(at(name), '/nowhere')],
      ['another entry', () => tree.stat.addOther(at(name))],
    ])('is false at both looks: %s', (_label, add) => {
      add();
      expect(isDataMissing(files, 'none')).toBe(false);
      tree.stat.addDirectory(at('restore-staging'));
      expect(isDataMissing(files, 'own')).toBe(false);
    });

    it('is false if only one of list and lstat shows it', () => {
      const listed = { ...files, list: () => ['snapshots', name] };
      expect(isDataMissing(listed, 'none')).toBe(false);

      tree.stat.addDirectory(at(name));
      const unlisted = { ...files, list: () => ['snapshots'] };
      expect(isDataMissing(unlisted, 'none')).toBe(false);
    });

    it('throws if lstat fails', () => {
      const error = new Error('EIO');
      tree.stat.failOn('lstat', at(name), error);
      expect(() => isDataMissing(files, 'none')).toThrow(error);
    });
  });

  it.each<[string, () => void]>([
    ['missing', () => undefined],
    ['a file', () => tree.stat.addFile(at('snapshots'), 1)],
    ['a link to a folder', () => tree.stat.addSymlink(at('snapshots'), '/elsewhere')],
  ])('is false if snapshots/ is %s', (_label, add) => {
    tree.stat.addDirectory('/elsewhere');
    tree.stat.remove(at('snapshots'));
    add();
    expect(isDataMissing(files, 'none')).toBe(false);
  });

  it('is false at the second look if a link or a file sits at restore-staging/', () => {
    tree.stat.addSymlink(at('restore-staging'), at('snapshots'));
    expect(isDataMissing(files, 'own')).toBe(false);
    tree.stat.remove(at('restore-staging'));
    tree.stat.addFile(at('restore-staging'), 1);
    expect(isDataMissing(files, 'own')).toBe(false);
  });

  it('throws if list or the look at snapshots/ fails', () => {
    const error = new Error('EIO');
    const failing = {
      ...files,
      list: () => {
        throw error;
      },
    };
    expect(() => isDataMissing(failing, 'none')).toThrow(error);
    tree.stat.failOn('realpath', at('snapshots'), error);
    expect(() => isDataMissing(files, 'none')).toThrow(error);
  });
});

describe('beginRestoreWithoutData', () => {
  function expectNothingRan(): void {
    expect(operation).not.toHaveBeenCalled();
    expect([lock.isBusy(), guard.isRestoreRunning(), latch.held]).toEqual([false, false, false]);
  }

  it('runs the restore with writes and saves blocked, without a cleanup, and frees both', async () => {
    const entries = tree.stat.snapshot();
    operation.mockImplementation(async () => {
      expect([lock.writesBlocked(), guard.openSave(), latch.held]).toEqual([true, null, false]);
      return 'restored';
    });

    expect(await begin()).toEqual({ status: 'done', value: 'restored' });

    expect(operation.mock.calls).toEqual([[scope.__nordbriseWalloryLiveDatabase]]);
    expect(tree.stat.snapshot()).toEqual(entries);
    expect([lock.isBusy(), guard.isRestoreRunning()]).toEqual([false, false]);
  });

  it.each<[string, StartedDatabase | undefined]>([
    ['database-not-started', undefined],
    ['data-not-missing', READY],
    ['data-not-missing', failedStart('migration-failed')],
    ['data-not-missing', failedStart('data-folder-unexpected', false, connection)],
    ['restart-required', failedStart('data-folder-unexpected', true)],
    ['restore-recovery-failed', failedStart('restore-recovery-failed')],
  ])('refuses by the slot: %s', async (reason, held) => {
    scope.__nordbriseWalloryLiveDatabase = held;

    expect(await begin()).toEqual({ status: 'refused', reason });
    expect(tree.calls).toEqual([]);
    expectNothingRan();
  });

  it.each([
    ['data', 'data-folder-unexpected'],
    ['data.previous', 'restore-recovery-needed'],
    ['restore-staging', 'restore-recovery-needed'],
  ])('refuses next to %s: %s', async (name, reason) => {
    tree.stat.addDirectory(at(name));

    expect(await begin()).toEqual({ status: 'refused', reason });
    expectNothingRan();
  });

  it('refuses if the state cannot be read, and reports the error', async () => {
    const error = new Error('EIO');
    tree.stat.failOn('lstat', at('data'), error);

    expect(await begin()).toEqual({ status: 'refused', reason: 'data-folder-unknown' });
    expect(errors).toEqual([error]);
    expectNothingRan();
  });

  it('refuses after a reload, and while the latch is held', async () => {
    runtimes.reload();
    expect(await begin()).toEqual({ status: 'refused', reason: 'earlier-runtime' });
    expectNothingRan();

    runtimes.restart();
    latch.load().acquire();
    expect(await begin()).toEqual({ status: 'refused', reason: 'second-connection' });
    expect(operation).not.toHaveBeenCalled();
  });

  it('refuses while a save is open', async () => {
    guard.openSave();

    expect(await begin()).toEqual({ status: 'refused', reason: 'photo-save-open' });
    expectNothingRan();
  });

  it('can be cancelled while it waits for the data lock, and does nothing at its turn', async () => {
    let release: () => void = () => undefined;
    const other = lock.runExclusive(() => new Promise<void>((done) => (release = done)), {
      blocksWrites: false,
    });
    const running = begin();
    await Promise.resolve();

    abort.abort();
    expect(await running).toEqual({ status: 'cancelled' });

    release();
    await other;
    await lock.runExclusive(() => Promise.resolve(), { blocksWrites: false });
    expect(tree.calls).toEqual([]);
    expectNothingRan();
  });
});
