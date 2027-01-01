import { beforeEach, describe, expect, it } from '@jest/globals';

import type { BackupReport } from '../../../services/backup/backup-service';
import {
  readCopiesBeforeRestore,
  type CopyBeforeRestore,
} from '../../../services/backup/copies-before-restore';
import {
  deleteCopiesBeforeRestore,
  NoCopiesToDeleteError,
  type DeleteCopiesBeforeRestoreOptions,
} from '../../../services/backup/copies-before-restore-deletion';
import { createDataLock } from '../../../services/backup/data-lock';
import { RESTORE_MARKERS } from '../../../services/database/data-folder';
import { restoreRecoveryFailedStart } from '../../../services/database/hold-restore-recovery-failed';
import type { StartedDatabase } from '../../../services/database/start-database';
import {
  createFakeFileTree,
  type FakeFileTree,
  type FakeFileTreeOperation,
} from '../../../test-support/fake-file-tree';
import { headerWith, startWith } from '../../../test-support/numbered-start';

// The delete of the copies from before a restore (#733) with the real reader of the list, over a fake file
// system. The copies of the real migration run are in `expo-copies-before-restore.test.ts`. Synthetic data.

const DOCUMENTS = '/fake/Documents';
const at = (name: string): string => `${DOCUMENTS}/${name}`;
const copyAt = (takenAt: number): string => at(`snapshots/pre-migration-1-2-${takenAt}.db`);
const OPEN = 2000;
const LOWER = 1000;
const SIZE = 4096;
/** The copies from before the restore: 1 without a number, 2 and 3 with a lower one. */
const OLD = [copyAt(3), copyAt(2), copyAt(1)];
const DONE = { status: 'done', remains: 'nothing' };
const KEPT = { status: 'done', remains: 'copies' };
const RELOAD = { status: 'reload' };

let tree: FakeFileTree;
let headers: Map<string, Uint8Array>;
let held: StartedDatabase | undefined;
let reports: BackupReport[];

function addDatabase(path: string, number: number, mtimeMs = 7): void {
  tree.stat.addFile(path, SIZE, mtimeMs);
  headers.set(path, headerWith(number));
}

/** Adds the copy taken at `takenAt`, without a time of change. */
function addCopyWithoutTime(takenAt: number): void {
  tree.stat.addFile(copyAt(takenAt), SIZE);
  headers.set(copyAt(takenAt), headerWith(0));
}

const readCopies = () =>
  readCopiesBeforeRestore({
    files: {
      documentDirectory: DOCUMENTS,
      fileStat: tree,
      readHeader: async (path) => {
        const header = headers.get(path);
        if (header === undefined) throw new Error('test: no such file');
        return header;
      },
    },
    heldStart: () => held,
    report: (report) => void reports.push(report),
  });

/** The list as it is now. */
async function shownNow(): Promise<readonly CopyBeforeRestore[]> {
  const list = await readCopies();
  if (list.status !== 'read') throw new Error('test: no list');
  return list.copies;
}

const run = (
  shown: readonly CopyBeforeRestore[],
  options: Partial<DeleteCopiesBeforeRestoreOptions> = {},
) =>
  deleteCopiesBeforeRestore({
    lock: createDataLock(),
    tree,
    documentDirectory: DOCUMENTS,
    heldStart: () => held,
    readCopies,
    shown,
    isCancelled: () => false,
    report: (report) => void reports.push(report),
    ...options,
  });

/** Runs the delete and checks that it changed nothing. */
async function runWithoutEffect(...args: Parameters<typeof run>) {
  const before = tree.stat.snapshot();
  const result = await run(...args);
  expect(tree.stat.snapshot()).toEqual(before);
  expect(tree.calls.filter((call) => call.startsWith('unlink '))).toEqual([]);
  return result;
}

/** Every entry but the copies from before the restore. */
const others = () => tree.stat.snapshot().filter(([path]) => !OLD.includes(path));

/** Runs `hook` before the `count`th call of `operation` on `path` from now on. */
function before(
  operation: FakeFileTreeOperation,
  path: string,
  count: number,
  hook: () => void,
): void {
  let calls = 0;
  tree.onCall((called, calledPath) => {
    if (called !== operation || calledPath !== path) return;
    calls += 1;
    if (calls === count) hook();
  });
}

const fail = (path: string) => (): never => {
  throw new Error(`no ${path}`);
};

beforeEach(() => {
  tree = createFakeFileTree();
  headers = new Map();
  held = startWith(OPEN);
  reports = [];
  addDatabase(at('data/home.db'), OPEN);
  tree.stat.addFile(at('backups/safety/safety.zip'), 11, 2);
  addDatabase(copyAt(1), 0);
  addDatabase(copyAt(2), LOWER);
  addDatabase(copyAt(3), LOWER);
  // The app's own, and everything unclear.
  addDatabase(copyAt(4), OPEN);
  addDatabase(copyAt(5), OPEN + 1);
  tree.stat.addFile(copyAt(6), 0, 7);
  addDatabase(`${copyAt(1)}.partial`, 0);
  addDatabase(at('snapshots/other.db'), 0);
  tree.stat.addSymlink(copyAt(7), copyAt(4));
  tree.stat.addDirectory(copyAt(8));
  tree.stat.addOther(copyAt(9));
});

describe('the copies shown', () => {
  it('all go, one by one, and nothing else, also not the folder', async () => {
    const rest = others();

    await expect(run(await shownNow())).resolves.toEqual(DONE);

    expect(tree.unlinked).toEqual(OLD);
    expect(tree.stat.snapshot()).toEqual(rest);
    expect(tree.removedDirectories).toEqual([]);
  });

  it('can be all there is in snapshots/, which stays', async () => {
    const shown = await shownNow();
    tree.stat.remove(at('snapshots'));
    for (const number of [1, 2, 3]) addDatabase(copyAt(number), 0);

    await expect(run(shown)).resolves.toEqual(DONE);
    expect(tree.stat.lstat(at('snapshots'))).toEqual({ type: 'directory' });
  });

  it('are none: that is refused before the lock is taken', async () => {
    const lock: DeleteCopiesBeforeRestoreOptions['lock'] = {
      runExclusive: () => Promise.reject(new Error('test: locked')),
    };

    const deletion = runWithoutEffect([], { lock });

    await expect(deletion).rejects.toThrow(NoCopiesToDeleteError);
    await expect(deletion).rejects.toMatchObject({ code: 'noCopiesToDelete' });
  });
});

describe('a list that is not what was shown', () => {
  it.each<[string, () => void]>([
    ['a copy is gone', () => tree.stat.remove(copyAt(2))],
    ['a copy is new', () => addDatabase(copyAt(10), 0)],
    ['a copy has another size', () => tree.stat.addFile(copyAt(2), SIZE + 1, 7)],
    ['a copy was written at another time', () => addDatabase(copyAt(2), LOWER, 8)],
    ['a copy has no time any more', () => addCopyWithoutTime(2)],
    ['a copy holds the open data', () => addDatabase(copyAt(2), OPEN)],
    ['a copy cannot be read', () => headers.delete(copyAt(2))],
    ['a copy has another name', () => tree.stat.move(copyAt(2), copyAt(0))],
    ['snapshots/ cannot be listed', () => before('list', at('snapshots'), 1, fail('list'))],
    [
      'a data folder has the number of a copy',
      () => addDatabase(at('data.damaged-5/home.db'), LOWER),
    ],
    [
      'a data folder cannot be read',
      () => tree.stat.addFile(at('data.damaged-5/home.db'), SIZE, 7),
    ],
    ['a data folder is a link', () => tree.stat.addSymlink(at('data.damaged-5'), at('data'))],
    ['other data is open', () => (held = startWith(LOWER))],
    ['the app is in safe mode', () => (held = startWith(OPEN, 'safe-mode'))],
  ])('deletes nothing and is read again: %s', async (_label, change) => {
    const shown = await shownNow();
    expect(shown).toHaveLength(OLD.length);
    change();

    await expect(runWithoutEffect(shown)).resolves.toEqual(RELOAD);
  });

  it('deletes nothing if only a part of the list was shown', async () => {
    const shown = await shownNow();

    await expect(runWithoutEffect(shown.slice(1))).resolves.toEqual(RELOAD);
  });
});

describe('a copy without a known time of change', () => {
  it('proves nothing, so none goes, although it looks the same as shown', async () => {
    addCopyWithoutTime(2);
    const shown = await shownNow();
    expect(shown.map(({ modifiedAt }) => modifiedAt)).toEqual([7, null, 7]);

    await expect(runWithoutEffect(shown)).resolves.toEqual({ status: 'not-recognisable' });
  });
});

describe('right before the delete', () => {
  /** Runs `change` after the list was read under the lock. */
  const changingAfterRead = (change: () => void): Partial<DeleteCopiesBeforeRestoreOptions> => ({
    readCopies: async () => {
      const list = await readCopies();
      change();
      return list;
    },
  });

  it.each<[string, () => void]>([
    ['another start took the slot', () => (held = startWith(OPEN))],
    ['a copy has another size', () => tree.stat.addFile(copyAt(1), SIZE + 1, 7)],
    ['a copy was written at another time', () => tree.stat.addFile(copyAt(1), SIZE, 8)],
    ['a copy has no time', () => tree.stat.addFile(copyAt(1), SIZE)],
    ['a copy is gone', () => tree.stat.remove(copyAt(1))],
    [
      'a copy is a link',
      () => {
        tree.stat.remove(copyAt(1));
        tree.stat.addSymlink(copyAt(1), copyAt(4));
      },
    ],
    [
      'a copy is a folder',
      () => {
        tree.stat.remove(copyAt(1));
        tree.stat.addDirectory(copyAt(1));
      },
    ],
    [
      'snapshots/ is a link',
      () => {
        tree.stat.move(at('snapshots'), at('elsewhere'));
        tree.stat.addSymlink(at('snapshots'), at('elsewhere'));
      },
    ],
    ['a copy cannot be looked at', () => before('lstat', copyAt(1), 1, fail('lstat'))],
  ])('nothing goes if %s', async (_label, change) => {
    const shown = await shownNow();
    let changed: ReturnType<FakeFileTree['stat']['snapshot']> = [];
    const options = changingAfterRead(() => {
      change();
      changed = tree.stat.snapshot();
    });

    await expect(run(shown, options)).resolves.toEqual(RELOAD);

    expect(tree.stat.snapshot()).toEqual(changed);
    expect(tree.unlinked).toEqual([]);
  });

  it('each copy is checked once more, and the delete stops at one that changed', async () => {
    const shown = await shownNow();
    before('unlink', copyAt(3), 1, () => tree.stat.addFile(copyAt(2), SIZE, 8));

    await expect(run(shown)).resolves.toEqual(KEPT);

    expect(tree.unlinked).toEqual([copyAt(3)]);
  });

  it('the slot is checked once more for each copy', async () => {
    const shown = await shownNow();
    before('unlink', copyAt(3), 1, () => (held = startWith(OPEN)));

    await expect(run(shown)).resolves.toEqual(KEPT);

    expect(tree.unlinked).toEqual([copyAt(3)]);
  });
});

describe('a delete that fails', () => {
  it('says that a copy is left, deletes the others, and works when tried again', async () => {
    const rest = others();
    const shown = await shownNow();
    before('unlink', copyAt(2), 1, fail(copyAt(2)));

    await expect(run(shown)).resolves.toEqual(KEPT);

    expect(tree.unlinked).toEqual([copyAt(3), copyAt(1)]);
    expect(reports).toContainEqual({
      name: 'Error',
      code: 'error',
      step: 'delete-copies-before-restore',
    });
    expect(JSON.stringify(reports)).not.toMatch(/[/]|pre-migration/);
    // What was shown before is no longer true.
    await expect(run(shown)).resolves.toEqual(RELOAD);
    await expect(run(await shownNow())).resolves.toEqual(DONE);
    expect(tree.stat.snapshot()).toEqual(rest);
  });

  it('counts as done if the copy is gone all the same', async () => {
    const shown = await shownNow();
    before('unlink', copyAt(2), 1, () => tree.stat.remove(copyAt(2)));

    await expect(run(shown)).resolves.toEqual(DONE);
  });

  it('never says that a copy is gone if that cannot be seen', async () => {
    const shown = await shownNow();
    let isDeleted = false;
    before('unlink', copyAt(1), 1, () => (isDeleted = true));
    tree.onCall((operation) => {
      if (isDeleted && operation === 'lstat') throw new Error('EIO');
    });

    await expect(run(shown)).resolves.toEqual(KEPT);
  });
});

describe('the data lock', () => {
  it('is held before anything is read, and lets writes through', async () => {
    const shown = await shownNow();
    const lock = createDataLock();
    let release: () => void = () => undefined;
    const earlier = lock.runExclusive(() => new Promise<void>((resolve) => (release = resolve)), {
      blocksWrites: false,
    });
    const calls = tree.calls.length;
    let wasBlocked: boolean | undefined;
    const deletion = run(shown, {
      lock,
      heldStart: () => {
        wasBlocked = lock.writesBlocked();
        return held;
      },
    });
    await Promise.resolve();
    expect(tree.calls).toHaveLength(calls);
    release();
    await earlier;

    await expect(deletion).resolves.toEqual(DONE);
    expect(wasBlocked).toBe(false);
  });

  it('counts for nothing once the user called it off, also during the read', async () => {
    const shown = await shownNow();
    await expect(runWithoutEffect(shown, { isCancelled: () => true })).resolves.toEqual({
      status: 'cancelled',
    });
    let isCancelled = false;
    const options = {
      isCancelled: () => isCancelled,
      readCopies: () => {
        isCancelled = true;
        return readCopies();
      },
    };
    await expect(runWithoutEffect(shown, options)).resolves.toEqual({ status: 'cancelled' });
  });

  it('deletes nothing while a restore may be unfinished', async () => {
    const shown = await shownNow();
    for (const start of [undefined, restoreRecoveryFailedStart(true, null)]) {
      held = start;
      await expect(runWithoutEffect(shown)).resolves.toEqual({ status: 'restart-required' });
    }
  });

  it.each(RESTORE_MARKERS)('deletes nothing next to %s unless it is tolerated', async (marker) => {
    const shown = await shownNow();
    tree.stat.addFile(at(marker), 1);

    await expect(runWithoutEffect(shown)).resolves.toEqual({ status: 'restart-required' });
    held = startWith(OPEN, 'ready', [marker]);
    await expect(run(shown)).resolves.toEqual(DONE);
  });

  it('rejects if the document directory cannot be listed', async () => {
    const shown = await shownNow();
    before('list', DOCUMENTS, 1, fail(DOCUMENTS));

    await expect(runWithoutEffect(shown)).rejects.toThrow(`no ${DOCUMENTS}`);
  });
});
