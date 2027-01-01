import { beforeEach, describe, expect, it } from '@jest/globals';
import type { DeviceId, MigratedDatabase } from '@nordbrise/home-core';

import type { BackupReport } from '../../../services/backup/backup-service';
import {
  judgeCopiesBeforeRestore,
  readCopiesBeforeRestore,
  type CopiesBeforeRestore,
  type JudgedCopies,
  type ReadCopiesBeforeRestoreOptions,
} from '../../../services/backup/copies-before-restore';
import type { StartedDatabase } from '../../../services/database/start-database';
import { craftDatabase, HEADER_OFFSETS } from '../../../test-support/crafted-backup';
import { failedStart } from '../../../test-support/failed-start';
import { createFakeFileTree, type FakeFileTree } from '../../../test-support/fake-file-tree';

// What a file holds and what fails, over a fake file system. The copies of the real migration run are in
// `expo-copies-before-restore.test.ts`. Synthetic data only.

const DOCUMENTS = '/fake/Documents';
const SNAPSHOTS = `${DOCUMENTS}/snapshots`;
const OPEN = 2000;
const LOWER = 1000;
const SIZE = 4096;

const copyName = (takenAt: number): string => `pre-migration-1-2-${takenAt}.db`;

/** A database header with `number` in its two fields (ADR-0055 §1); 0 is "no number". */
const headerWith = (number: number): Uint8Array =>
  craftDatabase(100, {
    [HEADER_OFFSETS.applicationId]: Math.floor(number / 2 ** 32),
    [HEADER_OFFSETS.userVersion]: number % 2 ** 32,
  });
const INVALID = headerWith(8.64e15 + 1);
const FOREIGN = new Uint8Array(100);

let tree: FakeFileTree;
/** What a read of each file gives; an error makes it fail. */
let headers: Map<string, Uint8Array | Error>;
let held: StartedDatabase | undefined;
/** Runs before every read of a header. */
let beforeRead: (path: string) => void;
let reports: BackupReport[];

/** A start whose open database answers the two header pragmas with `number`. */
function startWith(number: number, kind: 'ready' | 'safe-mode' = 'ready'): StartedDatabase {
  const database = {
    all: () => [{ application_id: Math.floor(number / 2 ** 32), user_version: number | 0 }],
  } as unknown as MigratedDatabase;
  const connection = { database, close: () => undefined };
  if (kind === 'safe-mode') return { ...failedStart('migration-failed'), connection };
  return {
    status: { kind, database, deviceId: 'synthetic' as DeviceId, snapshotPath: null },
    connection,
    dataFolder: 'ready',
  };
}

/** Adds a database file with `header` at `path` below the document directory. */
function addDatabase(path: string, header: Uint8Array | Error, mtimeMs?: number): void {
  tree.stat.addFile(`${DOCUMENTS}/${path}`, SIZE, mtimeMs);
  headers.set(`${DOCUMENTS}/${path}`, header);
}

const addCopy = (takenAt: number, header: Uint8Array | Error): void =>
  addDatabase(`snapshots/${copyName(takenAt)}`, header, 7);

/** Makes `operation` on `path` below the document directory throw from now on. */
function failOn(operation: 'list' | 'lstat' | 'realpath', path: string): void {
  tree.onCall((called, calledPath) => {
    if (called === operation && calledPath === path) throw new Error(`no ${path}`);
  });
}

function readOptions(): ReadCopiesBeforeRestoreOptions {
  return {
    files: {
      documentDirectory: DOCUMENTS,
      fileStat: tree,
      readHeader: async (path) => {
        beforeRead(path);
        const header = headers.get(path);
        if (header === undefined) throw new Error('test: no such file');
        if (header instanceof Error) throw header;
        return header;
      },
    },
    heldStart: () => held,
    report: (report) => void reports.push(report),
  };
}

/** Reads the list and checks that it only read, never in `data/`, and that no report names an entry. */
async function read(): Promise<CopiesBeforeRestore> {
  const before = tree.stat.snapshot();
  const result = await readCopiesBeforeRestore(readOptions());
  expect(tree.stat.snapshot()).toEqual(before);
  expect(tree.calls.filter((call) => !/^(list|lstat|realpath) /.test(call))).toEqual([]);
  expect(tree.calls.filter((call) => call.includes(`${DOCUMENTS}/data/`))).toEqual([]);
  expect(JSON.stringify(reports)).not.toMatch(/[/]|data[.]|restore-staging|pre-migration/);
  return result;
}

/** The times of the copies in the list. */
async function offered(): Promise<readonly number[]> {
  const result = await read();
  if (result.status !== 'read') throw new Error('test: expected a list');
  return result.copies.map(({ takenAt }) => takenAt);
}

const READ_FAILED = { name: 'Error', code: 'error', step: 'copies-before-restore' };

beforeEach(() => {
  tree = createFakeFileTree();
  headers = new Map();
  held = startWith(OPEN);
  beforeRead = () => undefined;
  reports = [];
  tree.stat.addDirectory(SNAPSHOTS);
  addDatabase('data/home.db', headerWith(OPEN));
});

describe('the list', () => {
  it('holds each copy with its name, time, size and time of change, the latest first', async () => {
    addCopy(10, headerWith(0));
    addCopy(30, headerWith(LOWER));
    addDatabase('snapshots/pre-migration-2-3-10.db', headerWith(0));
    addCopy(20, headerWith(0));

    expect(await read()).toEqual({
      status: 'read',
      copies: [
        { name: copyName(30), takenAt: 30, sizeInBytes: SIZE, modifiedAt: 7 },
        { name: copyName(20), takenAt: 20, sizeInBytes: SIZE, modifiedAt: 7 },
        {
          name: 'pre-migration-2-3-10.db',
          takenAt: 10,
          sizeInBytes: SIZE,
          // `lstat` gave none.
          modifiedAt: null,
        },
        { name: copyName(10), takenAt: 10, sizeInBytes: SIZE, modifiedAt: 7 },
      ],
    });
    expect(reports).toEqual([]);
  });

  it('holds numbers that need both header fields', async () => {
    held = startWith(1_798_761_600_000);
    addCopy(1, headerWith(1_798_761_600_000));
    addCopy(2, headerWith(1_798_761_599_999));
    addCopy(3, headerWith(1_798_761_600_001));

    expect(await offered()).toEqual([2]);
  });

  it('names a copy once that a damaged folder lists twice', async () => {
    addCopy(1, headerWith(0));
    const { list } = tree;
    tree.list = (path) => [...list(path), ...list(path)];

    expect(await offered()).toEqual([1]);
  });

  it.each([
    ['the same number', headerWith(OPEN), 0],
    ['a higher number', headerWith(OPEN + 1), 0],
    ['values no restore writes', INVALID, 0],
    ['a foreign header', FOREIGN, 0],
    ['a header that is cut short', headerWith(0).slice(0, 60), 1],
    ['a header that cannot be read', new Error('EIO'), 1],
  ])('leaves out a copy with %s', async (_label, header, failures) => {
    addCopy(1, header);
    addCopy(2, headerWith(0));

    expect(await offered()).toEqual([2]);
    expect(reports).toHaveLength(failures);
  });

  it('leaves out a copy that is shorter than a header', async () => {
    addCopy(1, headerWith(0).slice(0, 40));
    tree.stat.addFile(`${SNAPSHOTS}/${copyName(1)}`, 40);

    expect(await offered()).toEqual([]);
  });

  it.each([
    ['a link', () => tree.stat.addSymlink(`${SNAPSHOTS}/${copyName(1)}`, copyName(2))],
    ['a folder', () => tree.stat.addDirectory(`${SNAPSHOTS}/${copyName(1)}`)],
    ['another entry', () => tree.stat.addOther(`${SNAPSHOTS}/${copyName(1)}`)],
    ['a `.partial`', () => addDatabase(`snapshots/${copyName(1)}.partial`, headerWith(0))],
    ['a log', () => addDatabase(`snapshots/${copyName(1)}-wal`, headerWith(0))],
    ['a foreign name', () => addDatabase('snapshots/copy.db', headerWith(0))],
  ])('leaves out %s', async (_label, add) => {
    addCopy(2, headerWith(0));
    add();

    expect(await offered()).toEqual([2]);
  });

  it('leaves out every copy behind a link that replaced the folder after the listing', async () => {
    addCopy(1, headerWith(0));
    const { realpath } = tree;
    tree.realpath = (path) => realpath(path).replace('/snapshots/', '/elsewhere/');

    expect(await offered()).toEqual([]);
    expect(reports).toEqual([
      { name: 'PathRedirectedError', code: 'pathRedirected', step: 'copies-before-restore' },
    ]);
  });
});

describe('snapshots/', () => {
  it('is unreadable if it cannot be listed', async () => {
    addCopy(1, headerWith(0));
    failOn('list', SNAPSHOTS);

    expect(await read()).toEqual({ status: 'unreadable' });
    expect(reports).toEqual([READ_FAILED]);
  });

  it('is unreadable if it is a link', async () => {
    tree.stat.remove(SNAPSHOTS);
    tree.stat.addSymlink(SNAPSHOTS, `${DOCUMENTS}/data`);

    expect(await read()).toEqual({ status: 'unreadable' });
  });

  it('holds no copy if there is surely no such folder', async () => {
    tree.stat.remove(SNAPSHOTS);

    expect(await read()).toEqual({ status: 'read', copies: [] });
    expect(reports).toEqual([]);
  });
});

describe('without open data that has a number', () => {
  const unreadableNumber = (): StartedDatabase => {
    const started = startWith(OPEN);
    const all = (): never => {
      throw new Error('EIO at /secret');
    };
    return {
      ...started,
      connection: { database: { all } as unknown as MigratedDatabase, close: () => undefined },
    };
  };

  it.each<[string, () => StartedDatabase | undefined]>([
    ['before the first start', () => undefined],
    ['in safe mode, also with an open connection', () => startWith(OPEN, 'safe-mode')],
    ['if the data folder looks unexpected', () => failedStart('data-folder-unexpected')],
    ['if no connection is named', () => ({ ...startWith(OPEN), connection: null })],
    ['if the data was never restored', () => startWith(0)],
    ['if the number is not valid', () => startWith(8.64e15 + 1)],
    ['if the number cannot be read', unreadableNumber],
  ])('offers nothing and looks at no file %s', async (_label, start) => {
    addCopy(1, headerWith(0));
    addCopy(2, headerWith(LOWER));
    held = start();

    expect(await read()).toEqual({ status: 'read', copies: [] });
    expect(tree.calls).toEqual([]);
  });

  it('offers nothing if another start took the slot during the read', async () => {
    addCopy(1, headerWith(0));
    beforeRead = () => {
      held = startWith(OPEN);
    };

    expect(await read()).toEqual({ status: 'read', copies: [] });
  });
});

describe('another data folder', () => {
  const WITHOUT_NUMBER = 1;
  const WITH_NUMBER = 2;
  const ALL = [WITH_NUMBER, WITHOUT_NUMBER];
  const FOLDERS = [
    'data.damaged-5',
    'data.damaged-5-unused',
    'data.damaged-5-unread',
    'data.damaged-other',
    'data.previous',
    'data.failed',
    'data.discard',
    'restore-staging',
  ];

  beforeEach(() => {
    addCopy(WITHOUT_NUMBER, headerWith(0));
    addCopy(WITH_NUMBER, headerWith(LOWER));
  });

  it.each(FOLDERS)('with the number of a copy holds that copy back: %s', async (folder) => {
    addCopy(3, headerWith(LOWER - 1));
    addDatabase(`${folder}/home.db`, headerWith(LOWER));

    expect(await offered()).toEqual([3, WITHOUT_NUMBER]);

    tree.stat.remove(`${DOCUMENTS}/${folder}`);
    expect(await offered()).toEqual([3, ...ALL]);
    expect(reports).toEqual([]);
  });

  it('with another number holds nothing back, whatever its log has', async () => {
    addDatabase('data.damaged-5/home.db', headerWith(LOWER + 1));
    tree.stat.addFile(`${DOCUMENTS}/data.damaged-5/home.db-wal`, 9);
    addDatabase('restore-staging/home.db', headerWith(OPEN));

    expect(await offered()).toEqual(ALL);
  });

  it.each([
    ['a database without a number and without a log', () => undefined],
    ['an empty log', () => tree.stat.addFile(`${DOCUMENTS}/data.damaged-5/home.db-wal`, 0)],
    ['no database', () => tree.stat.remove(`${DOCUMENTS}/data.damaged-5/home.db`)],
  ])('that surely has no number holds nothing back: %s', async (_label, change) => {
    addDatabase('data.damaged-5/home.db', headerWith(0));
    change();

    expect(await offered()).toEqual(ALL);
    expect(reports).toEqual([]);
  });

  const IN_FOLDER = `${DOCUMENTS}/data.damaged-5`;
  const noDatabase = (): void => tree.stat.remove(`${IN_FOLDER}/home.db`);
  it.each<[string, () => void]>([
    ['a header that cannot be read', () => headers.set(`${IN_FOLDER}/home.db`, new Error('EIO'))],
    [
      'a header that is cut short',
      () => headers.set(`${IN_FOLDER}/home.db`, headerWith(0).slice(0, 60)),
    ],
    [
      'a file shorter than a header',
      () => {
        addDatabase('data.damaged-5/home.db', headerWith(0).slice(0, 40));
        tree.stat.addFile(`${IN_FOLDER}/home.db`, 40);
      },
    ],
    ['a foreign header', () => headers.set(`${IN_FOLDER}/home.db`, FOREIGN)],
    ['values no restore writes', () => headers.set(`${IN_FOLDER}/home.db`, INVALID)],
    ['facts that cannot be read', () => failOn('lstat', `${IN_FOLDER}/home.db`)],
    [
      'a link instead of the database',
      () => {
        noDatabase();
        tree.stat.addSymlink(`${IN_FOLDER}/home.db`, '../data/home.db');
      },
    ],
    ['no number, but a log with content', () => tree.stat.addFile(`${IN_FOLDER}/home.db-wal`, 1)],
    [
      'no database, but a log with content',
      () => {
        noDatabase();
        tree.stat.addFile(`${IN_FOLDER}/home.db-wal`, 1);
      },
    ],
    ['a folder instead of the log', () => tree.stat.addDirectory(`${IN_FOLDER}/home.db-wal`)],
    ['a log that cannot be looked at', () => failOn('lstat', `${IN_FOLDER}/home.db-wal`)],
    [
      'a link instead of the folder',
      () => {
        tree.stat.remove(IN_FOLDER);
        tree.stat.addSymlink(IN_FOLDER, `${DOCUMENTS}/data`);
      },
    ],
    [
      'a file instead of the folder',
      () => {
        tree.stat.remove(IN_FOLDER);
        tree.stat.addFile(IN_FOLDER, 1);
      },
    ],
    ['a document directory that cannot be listed', () => failOn('list', DOCUMENTS)],
  ])('that is not certain holds back only the copies with a number: %s', async (_label, change) => {
    addDatabase('data.damaged-5/home.db', headerWith(0));
    change();

    expect(await offered()).toEqual([WITHOUT_NUMBER]);
  });

  it('that is renamed during the read holds back the copies with a number', async () => {
    addDatabase('restore-staging/home.db', headerWith(LOWER));
    tree.onCall((operation, path) => {
      if (operation !== 'lstat' || path !== `${DOCUMENTS}/restore-staging/home.db`) return;
      tree.stat.move(`${DOCUMENTS}/restore-staging`, `${DOCUMENTS}/data.damaged-9`);
    });

    const result = await readCopiesBeforeRestore({
      files: {
        documentDirectory: DOCUMENTS,
        fileStat: tree,
        readHeader: async (path) => headers.get(path) as Uint8Array,
      },
      heldStart: () => held,
      report: (report) => void reports.push(report),
    });

    expect(result).toMatchObject({ status: 'read', copies: [{ takenAt: WITHOUT_NUMBER }] });
    expect(reports).toMatchObject([{ name: 'EntryMissingError' }]);
  });

  it('is not looked for without a copy that has a lower number', async () => {
    tree.stat.remove(`${SNAPSHOTS}/${copyName(WITH_NUMBER)}`);
    failOn('list', DOCUMENTS);

    expect(await offered()).toEqual([WITHOUT_NUMBER]);
    expect(reports).toEqual([]);
  });
});

describe('judgeCopiesBeforeRestore (ADR-0061 §3)', () => {
  const judge = (...times: readonly number[]): Promise<JudgedCopies> =>
    judgeCopiesBeforeRestore(times.map(copyName), readOptions());

  /** The times of the copies found, and how many are not clear. */
  async function judged(...times: readonly number[]) {
    const result = await judge(...times);
    if (result.status !== 'judged') throw new Error('test: expected a judgement');
    return { found: result.copies.map(({ takenAt }) => takenAt), unclear: result.unclear };
  }

  it.each<[string, () => void]>([
    ['a header that cannot be read', () => addCopy(1, new Error('EIO'))],
    ['a header that is cut short', () => addCopy(1, headerWith(0).slice(0, 60))],
    [
      'a file shorter than a header',
      () => {
        addCopy(1, headerWith(0).slice(0, 40));
        tree.stat.addFile(`${SNAPSHOTS}/${copyName(1)}`, 40);
      },
    ],
    ['a foreign header', () => addCopy(1, FOREIGN)],
    ['values no restore writes', () => addCopy(1, INVALID)],
    ['a link', () => tree.stat.addSymlink(`${SNAPSHOTS}/${copyName(1)}`, copyName(2))],
    ['nothing at its path', () => undefined],
  ])('counts a copy with %s as unclear', async (_label, add) => {
    add();
    addCopy(2, headerWith(0));

    expect(await judged(1, 2)).toEqual({ found: [2], unclear: 1 });
  });

  it('does not count what is left out on purpose', async () => {
    addCopy(1, headerWith(OPEN));
    addCopy(2, headerWith(OPEN + 1));
    addCopy(3, headerWith(LOWER));
    addDatabase('data.damaged-5/home.db', headerWith(LOWER));

    expect(await judged(1, 2, 3)).toEqual({ found: [], unclear: 0 });

    // Now it is not certain which number the folder has.
    headers.set(`${DOCUMENTS}/data.damaged-5/home.db`, FOREIGN);
    expect(await judged(1, 2, 3)).toEqual({ found: [], unclear: 0 });
  });

  it('skips a name that is not one of a finished copy, and looks at no other copy', async () => {
    addCopy(1, headerWith(0));
    addCopy(2, headerWith(0));

    await expect(
      judgeCopiesBeforeRestore([`${copyName(1)}.partial`, 'copy.db', copyName(2)], readOptions()),
    ).resolves.toMatchObject({ copies: [{ takenAt: 2 }], unclear: 0 });
  });

  it('says that there is none without open data that has a number', async () => {
    addCopy(1, new Error('EIO'));
    for (const start of [undefined, startWith(0), startWith(OPEN, 'safe-mode')]) {
      held = start;
      expect(await judge(1)).toEqual({ status: 'none' });
    }
  });

  it('does not say that there is none if the number cannot be read', async () => {
    const all = (): never => {
      throw new Error('EIO at /secret');
    };
    const database = { all } as unknown as MigratedDatabase;
    held = { ...startWith(OPEN), connection: { database, close: () => undefined } };

    expect(await judge(1)).toEqual({ status: 'unknown' });
    expect(reports).toHaveLength(1);
    expect(JSON.stringify(reports)).not.toContain('secret');
  });

  it('does not say that there is none if another start took the slot during the read', async () => {
    addCopy(1, headerWith(0));
    beforeRead = () => {
      held = startWith(OPEN);
    };

    expect(await judge(1)).toEqual({ status: 'unknown' });
  });
});
