import { beforeEach, describe, expect, it } from '@jest/globals';

import type { BackupReport } from '../../../services/backup/backup-service';
import {
  deleteDataFolderAside,
  InvalidDataFolderDeleteRequestError,
  type DeleteDataFolderAsideOptions,
  type ShownDataFolder,
} from '../../../services/backup/data-folder-aside-deletion';
import { readDataFoldersAside } from '../../../services/backup/data-folders-aside';
import { createDataLock } from '../../../services/backup/data-lock';
import { removeFolderWithLinks } from '../../../services/backup/folder-with-links-removal';
import { RESTORE_MARKERS } from '../../../services/database/data-folder';
import { restoreRecoveryFailedStart } from '../../../services/database/hold-restore-recovery-failed';
import { UNEXPECTED_START } from '../../../services/database/retry-database-start';
import { failedStart } from '../../../test-support/failed-start';
import {
  createFakeFileTree,
  type FakeFileTree,
  type FakeFileTreeOperation,
} from '../../../test-support/fake-file-tree';

// The backup screen's delete of a data folder set aside (#508). Synthetic data only.

const DOCUMENTS = '/fake/Documents';
const at = (name: string): string => `${DOCUMENTS}/${name}`;
const NAME = 'data.damaged-5';
const FOLDER = at(NAME);
const SUFFIXES = ['', '-unused', '-unread'];
/** The folders of a restore under their first name, and other names that are none set aside. */
const OTHER_NAMES = [
  'data',
  'data.previous',
  'data.failed',
  'data.discard',
  'restore-staging',
  'snapshots',
  'backups',
  '',
  'data.damaged-',
  'data.damaged-05',
  'data.damaged-5-other',
  'data.damaged-5/files',
  '../data.damaged-5',
];
const DONE = { status: 'done', remains: 'nothing' };
const KEPT = { status: 'done', remains: 'folder' };

let tree: FakeFileTree;
let reports: BackupReport[];

beforeEach(() => {
  tree = createFakeFileTree();
  reports = [];
  tree.stat.addFile(at('data/home.db'), 100, 9000);
  tree.stat.addFile(at('backups/manual/1/Backup.zip'), 10, 1);
  tree.stat.addFile(at('backups/safety/safety.zip'), 11, 2);
  tree.stat.addFile(at('snapshots/copy.db'), 12, 3);
  addFolder(NAME);
});

function addFolder(name: string, newest = 80): void {
  tree.stat.addFile(at(`${name}/home.db`), 50, 70);
  tree.stat.addFile(at(`${name}/files/a.jpg`), 7, newest);
}

/** The folder `name` as the list shows it now. */
function shown(name = NAME): ShownDataFolder {
  const list = readDataFoldersAside({
    tree,
    documentDirectory: DOCUMENTS,
    report: () => undefined,
  });
  if (list.status !== 'read') throw new Error('test: no list');
  const folder = list.folders.find(({ deletableName }) => deletableName === name);
  if (folder === undefined) throw new Error('test: the folder is not in the list');
  return folder;
}

function run(options: Partial<DeleteDataFolderAsideOptions> = {}) {
  return deleteDataFolderAside({
    lock: createDataLock(),
    tree,
    documentDirectory: DOCUMENTS,
    removeFolder: (path) => removeFolderWithLinks({ tree, documentDirectory: DOCUMENTS }, path),
    heldStart: () => failedStart('unexpected'),
    shown: options.shown ?? shown(),
    confirmation: { stillHolds: () => Promise.resolve(true), isCancelled: () => false },
    report: (report) => reports.push(report),
    ...options,
  });
}

/** Every entry outside the folders set aside. */
const others = () => tree.stat.snapshot().filter(([path]) => !path.startsWith(at('data.damaged-')));

/** Makes `operation` on `path` throw while the returned object says so. */
function failOn(operation: FakeFileTreeOperation, path: string): { active: boolean } {
  const fault = { active: true };
  tree.onCall((called, calledPath) => {
    if (fault.active && called === operation && calledPath === path) throw new Error(`no ${path}`);
  });
  return fault;
}

/** Runs the delete and checks that it changed nothing. */
async function runWithoutEffect(options: Partial<DeleteDataFolderAsideOptions> = {}) {
  const before = tree.stat.snapshot();
  const result = await run(options);
  expect(tree.stat.snapshot()).toEqual(before);
  return result;
}

describe('the chosen folder', () => {
  it.each(SUFFIXES)('alone is deleted, with the ending "%s"', async (suffix) => {
    for (const other of SUFFIXES) addFolder(`${NAME}${other}`);
    addFolder('data.damaged-6');
    const chosen = `${NAME}${suffix}`;
    const rest = tree.stat
      .snapshot()
      .filter(([path]) => path !== at(chosen) && !path.startsWith(`${at(chosen)}/`));

    await expect(run({ shown: shown(chosen) })).resolves.toEqual(DONE);

    expect(tree.stat.snapshot()).toEqual(rest);
    expect(reports).toEqual([]);
  });

  it.each(OTHER_NAMES)('is refused as "%s" before the lock is taken', async (name) => {
    let locked = false;
    const lock: DeleteDataFolderAsideOptions['lock'] = {
      runExclusive: (operation) => {
        locked = true;
        return operation();
      },
    };
    const request = { ...shown(), deletableName: name };

    await expect(runWithoutEffect({ lock, shown: request })).rejects.toThrow(
      InvalidDataFolderDeleteRequestError,
    );
    expect(locked).toBe(false);
  });

  it('is refused as an entry of the list that cannot be deleted', async () => {
    tree.stat.addFile(at('data.previous/home.db'), 1, 1);
    const list = readDataFoldersAside({
      tree,
      documentDirectory: DOCUMENTS,
      report: () => undefined,
    });
    const rest =
      list.status === 'read' ? list.folders.find((one) => one.deletableName === null) : undefined;
    if (rest === undefined) throw new Error('test: no rest');

    await expect(runWithoutEffect({ shown: rest })).rejects.toMatchObject({
      name: 'InvalidDataFolderDeleteRequestError',
      code: 'invalidDataFolderDeleteRequest',
    });
  });

  it('goes with its links, and nothing they lead to is touched', async () => {
    tree.stat.addSymlink(`${FOLDER}/to-data`, at('data'));
    tree.stat.addSymlink(`${FOLDER}/files/to-database`, at('data/home.db'));
    tree.stat.addSymlink(`${FOLDER}/files/to-backups`, at('backups'));
    tree.stat.addSymlink(`${FOLDER}/broken`, at('gone'));
    const before = others();

    await expect(run()).resolves.toEqual(DONE);

    expect(tree.stat.snapshot()).toEqual(before);
    expect(tree.unlinked.every((path) => path.startsWith(`${FOLDER}/`))).toBe(true);
  });

  it('can be empty', async () => {
    tree.stat.addDirectory(at('data.damaged-7'));

    await expect(run({ shown: shown('data.damaged-7') })).resolves.toEqual(DONE);
  });
});

describe('what the user agreed to', () => {
  const HOLDS = { stillHolds: () => Promise.resolve(true), isCancelled: () => false };

  it('is asked under the lock, and nothing goes if it is no longer true', async () => {
    const confirmation = { ...HOLDS, stillHolds: () => Promise.resolve(false) };
    await expect(runWithoutEffect({ confirmation })).resolves.toEqual({ status: 'reload' });
    const failing = { ...HOLDS, stillHolds: () => Promise.reject(new Error('test: no lists')) };
    await expect(runWithoutEffect({ confirmation: failing })).rejects.toThrow('test: no lists');
  });

  it('counts for nothing once the user called it off, also while it is checked', async () => {
    await expect(
      runWithoutEffect({ confirmation: { ...HOLDS, isCancelled: () => true } }),
    ).resolves.toEqual({ status: 'cancelled' });
    let isCancelled = false;
    const confirmation = {
      stillHolds: () => {
        isCancelled = true;
        return Promise.resolve(true);
      },
      isCancelled: () => isCancelled,
    };
    await expect(runWithoutEffect({ confirmation })).resolves.toEqual({ status: 'cancelled' });
  });
});

describe('the lock after a restore', () => {
  it('is asked only once the data lock is held, and lets writes through', async () => {
    const lock = createDataLock();
    let release: () => void = () => undefined;
    const before = lock.runExclusive(() => new Promise<void>((resolve) => (release = resolve)), {
      blocksWrites: false,
    });
    let held = failedStart('unexpected');
    let blocked: boolean | undefined;
    const deletion = runWithoutEffect({
      lock,
      heldStart: () => {
        blocked = lock.writesBlocked();
        return held;
      },
    });
    await Promise.resolve();
    expect(blocked).toBeUndefined();
    held = restoreRecoveryFailedStart(true, null);
    release();
    await before;

    await expect(deletion).resolves.toEqual({ status: 'restart-required' });
    expect(blocked).toBe(false);
  });

  it('stops the delete while no start is held', async () => {
    await expect(runWithoutEffect({ heldStart: () => undefined })).resolves.toEqual({
      status: 'restart-required',
    });
  });

  it('stops the delete if a repair may be due after a start that could not look', async () => {
    tree.stat.addFile(at('data.failed/home.db'), 1, 1);

    await expect(runWithoutEffect({ heldStart: () => UNEXPECTED_START })).resolves.toEqual({
      status: 'restart-required',
    });
  });

  it.each([...RESTORE_MARKERS, 'data.previous'])(
    'stops the delete next to %s only if it is not tolerated',
    async (rest) => {
      tree.stat.addFile(at(rest), 1);

      await expect(runWithoutEffect()).resolves.toEqual({ status: 'restart-required' });
      await expect(run({ heldStart: () => failedStart('unexpected', [rest]) })).resolves.toEqual(
        DONE,
      );
      expect(tree.stat.lstat(at(rest))).not.toBeNull();
    },
  );

  it('rejects if the document directory cannot be listed', async () => {
    const chosen = shown();
    failOn('list', DOCUMENTS);

    await expect(runWithoutEffect({ shown: chosen })).rejects.toThrow('no /fake/Documents');
  });
});

describe('without data/', () => {
  const heldStart = () => failedStart('data-folder-unexpected');

  it.each(SUFFIXES)('goes only after a confirmation of its own, with "%s"', async (suffix) => {
    const name = `${NAME}${suffix}`;
    addFolder(name);
    tree.stat.remove(at('data'));
    const before = others();
    const chosen = shown(name);

    await expect(runWithoutEffect({ heldStart, shown: chosen })).resolves.toEqual({
      status: 'confirm-without-data',
    });
    await expect(run({ heldStart, shown: chosen, confirmedWithoutData: true })).resolves.toEqual(
      DONE,
    );

    // `backups/` and `snapshots/` among them.
    expect(others()).toEqual(before);
    expect(reports).toEqual([]);
  });

  it('asks as well if data/ went missing since the list was read', async () => {
    const chosen = shown();
    tree.stat.remove(at('data'));

    await expect(runWithoutEffect({ shown: chosen })).resolves.toEqual({
      status: 'confirm-without-data',
    });
  });

  it.each([
    ['holds no database', () => tree.stat.remove(at('data/home.db')), 0],
    ['holds an empty database', () => tree.stat.addFile(at('data/home.db'), 0, 1), 0],
    [
      'holds a folder instead of one',
      () => {
        tree.stat.remove(at('data/home.db'));
        tree.stat.addDirectory(at('data/home.db'));
      },
      0,
    ],
    [
      'is a link',
      () => {
        tree.stat.move(at('data'), at('elsewhere'));
        tree.stat.addSymlink(at('data'), at('elsewhere'));
      },
      1,
    ],
    ['cannot be read', () => void failOn('lstat', at('data/home.db')), 1],
  ])('asks as well if data/ %s', async (_state, change, reported) => {
    change();

    await expect(runWithoutEffect()).resolves.toEqual({ status: 'confirm-without-data' });
    expect(reports).toHaveLength(reported);
  });

  it('checks the folder again after the confirmation', async () => {
    const chosen = shown();
    tree.stat.remove(at('data'));
    tree.stat.addFile(`${FOLDER}/home.db`, 51, 70);

    await expect(
      runWithoutEffect({ heldStart, shown: chosen, confirmedWithoutData: true }),
    ).resolves.toEqual({ status: 'reload' });
  });
});

describe('another state than the one shown', () => {
  it.each<[string, () => void, number]>([
    ['is gone', () => tree.stat.remove(FOLDER), 1],
    [
      'is a link',
      () => {
        tree.stat.move(FOLDER, at('elsewhere'));
        tree.stat.addSymlink(FOLDER, at('elsewhere'));
      },
      1,
    ],
    [
      'is a file',
      () => {
        tree.stat.remove(FOLDER);
        tree.stat.addFile(FOLDER, 57, 80);
      },
      0,
    ],
    [
      'is another folder of the same size',
      () => {
        tree.stat.remove(FOLDER);
        addFolder(NAME, 81);
      },
      0,
    ],
    ['has another size', () => tree.stat.addFile(`${FOLDER}/home.db-wal`, 1, 70), 0],
  ])('deletes nothing and asks for a reload if the folder %s', async (_state, change, reported) => {
    const chosen = shown();
    change();

    await expect(runWithoutEffect({ shown: chosen })).resolves.toEqual({ status: 'reload' });
    expect(reports).toHaveLength(reported);
  });

  it('deletes nothing if a repair took "-unread" away and gave the name to that folder', async () => {
    const chosen = shown();
    tree.stat.remove(FOLDER);
    tree.stat.addFile(at(`${NAME}-unread/home.db`), 57, 90);
    tree.stat.move(at(`${NAME}-unread`), FOLDER);

    await expect(runWithoutEffect({ shown: chosen })).resolves.toEqual({ status: 'reload' });
  });

  it('deletes nothing if a part that could be read cannot be read now', async () => {
    const chosen = shown();
    // Nothing is missing in the sum, so only the failed read shows it.
    tree.stat.addDirectory(`${FOLDER}/more`);
    failOn('list', `${FOLDER}/more`);

    await expect(runWithoutEffect({ shown: chosen })).resolves.toEqual({ status: 'reload' });
    expect(reports).toHaveLength(1);
  });
});

describe('a folder nothing can tell from another', () => {
  const UNKNOWN = { status: 'not-recognisable' };

  it('stays if none of it can be read', async () => {
    failOn('list', FOLDER);

    await expect(runWithoutEffect()).resolves.toEqual(UNKNOWN);
  });

  it('stays if a file has no time, also once the user confirmed it without data', async () => {
    tree.stat.addFile(`${FOLDER}/other`, 1);
    tree.stat.remove(at('data'));

    await expect(runWithoutEffect()).resolves.toEqual(UNKNOWN);
    await expect(runWithoutEffect({ confirmedWithoutData: true })).resolves.toEqual(UNKNOWN);
  });

  it('stays if only an empty file of it can be read', async () => {
    tree.stat.addFile(at('data.damaged-8/home.db-wal'), 0, 5);
    tree.stat.addFile(at('data.damaged-8/home.db'), 9, 5);
    failOn('lstat', at('data.damaged-8/home.db'));

    await expect(runWithoutEffect({ shown: shown('data.damaged-8') })).resolves.toEqual(UNKNOWN);
  });

  it('stays if it cannot be looked at', async () => {
    const chosen = shown();
    failOn('realpath', FOLDER);

    await expect(runWithoutEffect({ shown: chosen })).resolves.toEqual(KEPT);
  });
});

describe('a delete that does not finish', () => {
  it('leaves the rest under its name, wherever it stops, and the next one finishes', async () => {
    let calls = 0;
    let end = Number.POSITIVE_INFINITY;
    tree.onCall(() => {
      calls += 1;
      if (calls >= end) throw new Error('test: the app ended');
    });
    const start = tree.stat.snapshot();
    const outside = others();
    const chosen = shown();
    const removeFolder: DeleteDataFolderAsideOptions['removeFolder'] = (path) => {
      calls = 0;
      return removeFolderWithLinks({ tree, documentDirectory: DOCUMENTS }, path);
    };
    await run({ shown: chosen, removeFolder });
    const total = calls;
    expect(total).toBeGreaterThan(20);

    // The last call is the look whether the folder is gone.
    for (let stop = 1; stop < total; stop += 1) {
      tree.stat.restore(start);
      calls = 0;
      end = Number.POSITIVE_INFINITY;
      const result = await run({
        shown: chosen,
        removeFolder: (path) => {
          end = stop;
          return removeFolder(path);
        },
      });
      expect(result).toEqual(KEPT);
      end = Number.POSITIVE_INFINITY;
      expect(tree.stat.lstat(FOLDER)).toEqual({ type: 'directory' });
      expect(others()).toEqual(outside);

      await expect(run({ shown: shown() })).resolves.toEqual(DONE);
      expect(tree.stat.snapshot()).toEqual(outside);
    }
  });

  it('says that the folder is gone if the delete threw but landed', async () => {
    const removeFolder = (path: string) => {
      removeFolderWithLinks({ tree, documentDirectory: DOCUMENTS }, path);
      throw new Error(`failed at ${path}`);
    };

    await expect(run({ removeFolder })).resolves.toEqual(DONE);
    expect(reports).toHaveLength(1);
  });

  it('says what stays if the folder holds an entry the app never deletes, also twice', async () => {
    tree.stat.addOther(`${FOLDER}/files/socket`);

    await expect(run()).resolves.toEqual({ status: 'done', remains: 'refused-entries' });
    expect(tree.stat.lstat(`${FOLDER}/home.db`)).toBeNull();
    await expect(runWithoutEffect()).resolves.toEqual({
      status: 'done',
      remains: 'refused-entries',
    });
  });

  it('reports an error without a path or a folder name', async () => {
    const fault = failOn('unlink', `${FOLDER}/home.db`);

    await expect(run()).resolves.toEqual(KEPT);

    expect(reports).toEqual([{ name: 'Error', code: 'error', step: 'delete-data-folder-aside' }]);
    expect(new InvalidDataFolderDeleteRequestError().message).not.toMatch(/[/]|damaged/);
    fault.active = false;
    await expect(run()).resolves.toEqual(DONE);
  });
});
