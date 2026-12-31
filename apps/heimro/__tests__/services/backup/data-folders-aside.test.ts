import { describe, expect, it } from '@jest/globals';

import type { BackupReport } from '../../../services/backup/backup-service';
import {
  nameDataFoldersAside,
  readDataFoldersAside,
  type DataFolderAside,
  type DataFoldersAside,
} from '../../../services/backup/data-folders-aside';
import { recoverInterruptedRestore } from '../../../services/backup/restore-recovery';
import { createFakeFileTree, type FakeFileTree } from '../../../test-support/fake-file-tree';
import {
  createFakeSwapFiles,
  DATA,
  doc,
  DOCUMENT,
  FAILED,
  markerFor,
  PREVIOUS,
  real,
  STAGING,
} from '../../../test-support/fake-restore-swap';

// Synthetic data only. `readWithReports` compares every entry before and after.

const DOCUMENTS = '/fake/Documents';
const at = (name: string): string => `${DOCUMENTS}/${name}`;
const STUCK = ['data.previous', 'data.failed', 'data.discard', 'restore-staging'];

function documents(): FakeFileTree {
  const tree = createFakeFileTree();
  tree.stat.addDirectory(DOCUMENTS);
  return tree;
}

/** Makes `operation` on `path` throw from now on. */
function failOn(tree: FakeFileTree, operation: 'list' | 'lstat', path: string): void {
  tree.onCall((called, calledPath) => {
    if (called === operation && calledPath === path) throw new Error(`no ${path}`);
  });
}

/** Reads the model and checks that it only read and that no report names a path or a folder. */
function readWithReports(
  tree: FakeFileTree,
  documentDirectory = DOCUMENTS,
): { readonly result: DataFoldersAside; readonly reports: readonly BackupReport[] } {
  const before = tree.stat.snapshot();
  const reports: BackupReport[] = [];
  const result = readDataFoldersAside({
    tree,
    documentDirectory,
    report: (report) => reports.push(report),
  });
  expect(tree.stat.snapshot()).toEqual(before);
  expect(tree.calls.filter((call) => !/^(list|lstat) /.test(call))).toEqual([]);
  expect(JSON.stringify(reports)).not.toMatch(/[/]|data[.]|restore-staging/);
  return { result, reports };
}

function read(tree: FakeFileTree, documentDirectory?: string): readonly DataFolderAside[] {
  const { result } = readWithReports(tree, documentDirectory);
  if (result.status !== 'read') throw new Error('test: expected a list');
  return result.folders;
}

const READ_FAILED = { name: 'Error', code: 'error', step: 'data-folders-aside' };

describe('the list', () => {
  it('holds every folder set aside with its date and size, the latest first', () => {
    const tree = documents();
    tree.stat.addFile(at('data.damaged-9/home.db'), 1);
    tree.stat.addFile(at('data.damaged-1000-unused/home.db'), 2);
    tree.stat.addFile(at('data.damaged-200-unread/home.db'), 3);
    tree.stat.addFile(at('data.damaged-1000/home.db'), 4);

    expect(read(tree)).toEqual([
      {
        setAsideAt: 1000,
        content: 'may-hold-newer-entries',
        sizeInBytes: 4,
        sizeIsMinimum: false,
        newestFileAt: null,
        deletableName: 'data.damaged-1000',
      },
      {
        setAsideAt: 1000,
        content: 'unused-backup',
        sizeInBytes: 2,
        sizeIsMinimum: false,
        newestFileAt: null,
        deletableName: 'data.damaged-1000-unused',
      },
      {
        setAsideAt: 200,
        content: 'may-hold-newer-entries',
        sizeInBytes: 3,
        sizeIsMinimum: false,
        newestFileAt: null,
        deletableName: 'data.damaged-200-unread',
      },
      {
        setAsideAt: 9,
        content: 'may-hold-newer-entries',
        sizeInBytes: 1,
        sizeIsMinimum: false,
        newestFileAt: null,
        deletableName: 'data.damaged-9',
      },
    ]);
  });

  it('is empty without such a folder', () => {
    const tree = documents();
    tree.stat.addFile(at('data/home.db'), 10);
    tree.stat.addFile(at('backups/safety/safety.zip'), 10);
    expect(read(tree)).toEqual([]);
  });

  it.each([
    ['without data/, next to snapshots/ (data-folder-unexpected)', 'snapshots/copy.db'],
    ['next to data/ without a database', 'data/files/photo/a.jpg'],
    ['next to a restore marker', 'restore.json'],
  ])('works %s', (_state, file) => {
    const tree = documents();
    tree.stat.addFile(at(file), 1);
    for (const suffix of ['', '-unused', '-unread']) {
      tree.stat.addFile(at(`data.damaged-5${suffix}/home.db`), 1);
    }
    expect(read(tree)).toHaveLength(3);
  });

  it('leaves out a foreign name, a link and a file with a fitting name', () => {
    const tree = documents();
    for (const name of [
      'data.damaged-',
      'data.damaged-01',
      'data.damaged--1',
      'data.damaged-5-used',
      'data.damaged-5-unused-unread',
      'data.damaged-5.zip',
      'data.previous-5',
      'other',
    ]) {
      tree.stat.addFile(at(`${name}/home.db`), 1);
    }
    tree.stat.addFile(at('data/home.db'), 1);
    tree.stat.addSymlink(at('data.damaged-1'), at('data'));
    tree.stat.addSymlink(at('data.previous'), at('data'));
    tree.stat.addFile(at('data.damaged-2-unused'), 1);
    tree.stat.addFile(at('data.failed'), 1);
    tree.stat.addOther(at('data.discard'));
    expect(read(tree)).toEqual([]);
  });

  it('keeps a folder whose number is no time, without a date and last', () => {
    const tree = documents();
    tree.stat.addDirectory(at('data.damaged-9999999999999999'));
    tree.stat.addDirectory(at('data.damaged-0'));
    tree.stat.addDirectory(at('data.damaged-8640000000000000'));
    expect(read(tree).map(({ setAsideAt }) => setAsideAt)).toEqual([8.64e15, 0, null]);
  });

  it('holds a folder once that a damaged directory names twice', () => {
    const tree = documents();
    tree.stat.addFile(at('data.damaged-5/home.db'), 1);
    tree.stat.addFile(at('data.previous/home.db'), 1);
    const twice = {
      lstat: tree.lstat,
      list: (path: string) =>
        path === DOCUMENTS ? [...tree.list(path), ...tree.list(path)] : tree.list(path),
    };
    const options = { tree: twice, documentDirectory: DOCUMENTS, report: () => undefined };
    for (const list of [readDataFoldersAside(options), nameDataFoldersAside(options)]) {
      expect(list).toMatchObject({
        folders: [{ deletableName: 'data.damaged-5' }, { deletableName: null }],
      });
    }
  });

  it('can be read by the names alone, without a look into a folder', () => {
    const tree = documents();
    tree.stat.addFile(at('data.damaged-5-unused/home.db'), 1);
    const options = { tree, documentDirectory: DOCUMENTS, report: () => undefined };
    expect(nameDataFoldersAside(options)).toEqual({
      status: 'read',
      folders: [
        { setAsideAt: 5, content: 'unused-backup', deletableName: 'data.damaged-5-unused' },
      ],
    });
    expect(tree.calls).toEqual([`list ${DOCUMENTS}`]);
    failOn(tree, 'list', DOCUMENTS);
    expect(nameDataFoldersAside(options)).toEqual({ status: 'unreadable' });
  });

  it('is a state of its own if the document directory cannot be listed', () => {
    const tree = documents();
    tree.stat.addFile(at('data.damaged-5/home.db'), 1);
    failOn(tree, 'list', DOCUMENTS);
    expect(readWithReports(tree)).toEqual({
      result: { status: 'unreadable' },
      reports: [READ_FAILED],
    });
  });
});

describe('a rest under its first name', () => {
  it.each(STUCK)('%s is shown without a date and cannot be deleted', (name) => {
    const tree = documents();
    tree.stat.addFile(at('data/home.db'), 1);
    tree.stat.addFile(at(`${name}/home.db`), 7);
    const folders = read(tree);
    expect(folders).toEqual([
      {
        setAsideAt: null,
        content: 'may-hold-newer-entries',
        sizeInBytes: 7,
        sizeIsMinimum: false,
        newestFileAt: null,
        deletableName: null,
      },
    ]);
    expect(JSON.stringify(folders)).not.toContain(name);
  });

  it('comes after the folders set aside', () => {
    const tree = documents();
    for (const name of STUCK) tree.stat.addDirectory(at(name));
    tree.stat.addDirectory(at('data.damaged-5'));
    expect(read(tree).map(({ deletableName }) => deletableName)).toEqual([
      'data.damaged-5',
      null,
      null,
      null,
      null,
    ]);
  });

  // The message `undoneEntriesAside` leads the user to these folders.
  it.each([
    ['restore-staging', STAGING, DATA],
    ['data.failed', FAILED, PREVIOUS],
  ])('%s is there after a repair that could not set it aside', async (_name, stuck, old) => {
    const files = createFakeSwapFiles();
    files.fileStat.addFile(real(`${old}/home.db`), 4096);
    files.fileStat.addFile(real(`${stuck}/home.db`), 4096);
    files.fileStat.addFile(real(`${stuck}/home.db-wal`), 32);
    if (stuck === STAGING) files.fileStat.addFile(real(doc('restore.json')), 0);
    files.failOn('rename', stuck);
    const outcome = await recoverInterruptedRestore({
      files,
      readMarker: async () => ({ status: 'valid', marker: markerFor('zip') }),
      now: () => 5000,
      unreadableHeader: 'refuse',
      keepSnapshots: () => undefined,
      report: () => undefined,
    });
    expect(outcome).toEqual({ status: 'undone', entriesAside: true });

    const tree = createFakeFileTree();
    tree.stat.restore(files.fileStat.snapshot());
    expect(read(tree, real(DOCUMENT))).toEqual([
      {
        setAsideAt: null,
        content: 'may-hold-newer-entries',
        sizeInBytes: 4128,
        sizeIsMinimum: false,
        newestFileAt: null,
        deletableName: null,
      },
    ]);
  });
});

describe('the size', () => {
  const FOLDER = at('data.damaged-5');
  const sizeOf = (tree: FakeFileTree): Partial<DataFolderAside> => {
    const [folder] = read(tree);
    return { sizeInBytes: folder?.sizeInBytes, sizeIsMinimum: folder?.sizeIsMinimum };
  };

  it('counts every file, also in folders and under names the app never writes', () => {
    const tree = documents();
    tree.stat.addFile(`${FOLDER}/home.db`, 100);
    tree.stat.addFile(`${FOLDER}/home.db-wal`, 20);
    tree.stat.addFile(`${FOLDER}/files/photo/a.jpg`, 3);
    tree.stat.addFile(`${FOLDER}/a/b/c/d/e/f/g/h/i/j/foreign`, 4);
    expect(sizeOf(tree)).toEqual({ sizeInBytes: 127, sizeIsMinimum: false });
  });

  it('is 0 for an empty folder', () => {
    const tree = documents();
    tree.stat.addDirectory(FOLDER);
    expect(sizeOf(tree)).toEqual({ sizeInBytes: 0, sizeIsMinimum: false });
  });

  it('neither follows nor counts a link or another entry', () => {
    const tree = documents();
    tree.stat.addFile(at('data/home.db'), 1000);
    tree.stat.addFile(`${FOLDER}/home.db`, 5);
    tree.stat.addSymlink(`${FOLDER}/files`, at('data'));
    tree.stat.addSymlink(`${FOLDER}/file`, at('data/home.db'));
    tree.stat.addSymlink(`${FOLDER}/loop`, FOLDER);
    tree.stat.addOther(`${FOLDER}/socket`);
    expect(sizeOf(tree)).toEqual({ sizeInBytes: 5, sizeIsMinimum: false });
    expect(tree.calls.join()).not.toContain(at('data/'));
  });

  it.each(['link', 'nothing'])('leaves out a file that is %s since the listing', (now) => {
    const tree = documents();
    tree.stat.addFile(at('data/home.db'), 1000);
    tree.stat.addFile(`${FOLDER}/home.db`, 5);
    const reader = {
      list: (path: string) =>
        path === FOLDER
          ? [...tree.list(path), { name: 'late', type: 'file' as const }]
          : tree.list(path),
      lstat: tree.lstat,
    };
    if (now === 'link') tree.stat.addSymlink(`${FOLDER}/late`, at('data/home.db'));
    const result = readDataFoldersAside({
      tree: reader,
      documentDirectory: DOCUMENTS,
      report: () => undefined,
    });
    expect(result).toMatchObject({ folders: [{ sizeInBytes: 5, sizeIsMinimum: false }] });
  });

  it('is a minimum if a part cannot be read, reported once per folder', () => {
    const tree = documents();
    tree.stat.addFile(`${FOLDER}/home.db`, 5);
    tree.stat.addFile(`${FOLDER}/bad`, 1);
    tree.stat.addFile(`${FOLDER}/files/a`, 1);
    tree.stat.addFile(at('data.damaged-4/home.db'), 6);
    failOn(tree, 'lstat', `${FOLDER}/bad`);
    failOn(tree, 'list', `${FOLDER}/files`);
    const { result, reports } = readWithReports(tree);
    expect(result).toMatchObject({
      folders: [
        { setAsideAt: 5, sizeInBytes: 5, sizeIsMinimum: true, deletableName: 'data.damaged-5' },
        { setAsideAt: 4, sizeInBytes: 6, sizeIsMinimum: false },
      ],
    });
    expect(reports).toEqual([READ_FAILED]);
  });

  it.each([-1, Number.NaN, 2 ** 53])('is a minimum without a file that says %d bytes', (size) => {
    const tree = documents();
    tree.stat.addFile(`${FOLDER}/home.db`, 5);
    tree.stat.addFile(`${FOLDER}/bad`, size);
    expect(sizeOf(tree)).toEqual({ sizeInBytes: 5, sizeIsMinimum: true });
  });

  it('comes with the time of the newest file, a link not counted', () => {
    const tree = documents();
    tree.stat.addFile(at('data/home.db'), 1, 9000);
    tree.stat.addFile(`${FOLDER}/home.db`, 5, 70);
    tree.stat.addFile(`${FOLDER}/files/a`, 5, 80);
    tree.stat.addFile(`${FOLDER}/files/b`, 5, 60);
    tree.stat.addSymlink(`${FOLDER}/link`, at('data/home.db'));
    expect(read(tree)).toMatchObject([{ newestFileAt: 80 }]);
  });

  it('comes without a time if one file has none', () => {
    const tree = documents();
    tree.stat.addFile(`${FOLDER}/home.db`, 5, 70);
    tree.stat.addFile(`${FOLDER}/other`, 5);
    expect(read(tree)).toMatchObject([{ newestFileAt: null }]);
  });

  it('is unknown if nothing can be read, and the folder stays in the list', () => {
    const tree = documents();
    tree.stat.addFile(`${FOLDER}/home.db`, 5);
    tree.stat.addFile(at('data.previous/home.db'), 5);
    failOn(tree, 'list', FOLDER);
    failOn(tree, 'lstat', at('data.previous/home.db'));
    const { result, reports } = readWithReports(tree);
    expect(result).toMatchObject({
      folders: [
        { deletableName: 'data.damaged-5', sizeInBytes: null, sizeIsMinimum: false },
        { deletableName: null, sizeInBytes: null, sizeIsMinimum: false },
      ],
    });
    expect(reports).toEqual([READ_FAILED, READ_FAILED]);
  });
});
