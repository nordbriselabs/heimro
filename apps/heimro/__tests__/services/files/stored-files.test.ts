import { describe, expect, it } from '@jest/globals';

import { stripAndVerifyJpeg, type VerifiedJpeg } from '../../../domain/photos/verified-jpeg';
import {
  createFileSaveGuard,
  type FileSaveGuard,
  type OpenFileSave,
} from '../../../services/files/file-save-guard';
import { InvalidStoredFileNameError } from '../../../services/files/stored-file-path';
import {
  locateStoredFile,
  writeStoredDocumentPhoto,
  writeStoredPhoto,
  type StoredFilesDeps,
} from '../../../services/files/stored-files';
import { createFakeFileStat, type FakeFileStat } from '../../../test-support/fake-file-stat';
import { createFakeFileSync, type FakeFileSync } from '../../../test-support/fake-file-sync';
import {
  createFakeStoredFileWrites,
  type FakeStoredFileWrites,
} from '../../../test-support/fake-stored-file-writes';
import { syntheticJpeg } from '../../../test-support/synthetic-jpeg';

const DATA = '/doc/data';
const FILES = `${DATA}/files`;
const ID = '01890a5d-ac96-774b-bcce-b302099a8057';
const OTHER_ID = '01890a5d-ac96-774b-bcce-b302099a8058';
const PHOTO_PATH = `${FILES}/photo/${ID}.jpg`;

function verifiedJpeg(): VerifiedJpeg {
  const result = stripAndVerifyJpeg(syntheticJpeg({ width: 10, height: 10 }), {
    widthPx: 10,
    heightPx: 10,
  });
  if (!result.ok) throw new Error('synthetic JPEG did not verify');
  return result.jpeg;
}

interface Setup {
  readonly tree: FakeFileStat;
  readonly writes: FakeStoredFileWrites;
  readonly sync: FakeFileSync;
  readonly deps: StoredFilesDeps;
  readonly guard: FileSaveGuard;
  readonly save: OpenFileSave;
  readonly log: string[];
}

function setUp(options: { withFilesFolder?: boolean } = {}): Setup {
  const tree = createFakeFileStat();
  tree.addDirectory(DATA);
  tree.addFile(`${DATA}/home.db`, 4096);
  tree.addFile(`${DATA}/home.db-wal`, 512);
  if (options.withFilesFolder ?? true) tree.addDirectory(FILES);
  const writes = createFakeStoredFileWrites(tree);
  const sync = createFakeFileSync();
  const log: string[] = [];
  writes.onWrite(() => log.push('write'));
  sync.onCall(() => log.push('syncToStorage'));
  const deps: StoredFilesDeps = {
    dataDirectory: DATA,
    loadFileStat: () => ({
      lstat: (path) => {
        if (path === PHOTO_PATH && log.includes('write')) log.push('lstat');
        return tree.lstat(path);
      },
      realpath: (path) => tree.realpath(path),
    }),
    loadFileSync: () => sync,
    writes,
  };
  const guard = createFileSaveGuard();
  const save = guard.openSave();
  if (save === null) throw new Error('expected an open save');
  return { tree, writes, sync, deps, guard, save, log };
}

/** Every string inside `value`, for the check that no path leaks out. */
function serialized(value: unknown): string {
  return JSON.stringify(value) ?? '';
}

function deferredError(path: string): Error {
  return new Error(`EIO: i/o error, open '${path}'`);
}

describe('writeStoredPhoto', () => {
  it('writes, checks, then syncs, and returns the stored path (ADR-0035 §1)', async () => {
    const { tree, writes, sync, deps, save, log } = setUp();
    const jpeg = verifiedJpeg();

    const result = await writeStoredPhoto(save, deps, ID, jpeg);

    expect(result).toEqual({ ok: true, filePath: `photo/${ID}.jpg`, size: jpeg.bytes.length });
    expect(log).toEqual(['write', 'lstat', 'syncToStorage']);
    expect(Array.from(writes.written.get(PHOTO_PATH) ?? [])).toEqual(Array.from(jpeg.bytes));
    expect(sync.calls).toEqual([
      { filePath: PHOTO_PATH, topDirectory: DATA, expectedSize: jpeg.bytes.length },
    ]);
    expect(tree.lstat(PHOTO_PATH)).toEqual({ type: 'file', size: jpeg.bytes.length });
  });

  it('creates data/files/ and its kind folder when they are missing', async () => {
    const { tree, writes, deps, save } = setUp({ withFilesFolder: false });

    const result = await writeStoredPhoto(save, deps, ID, verifiedJpeg());

    expect(result.ok).toBe(true);
    expect(writes.calls.slice(0, 2)).toEqual([
      `createDirectory ${FILES}`,
      `createDirectory ${FILES}/photo`,
    ]);
    expect(tree.lstat(`${FILES}/photo`)).toEqual({ type: 'directory' });
  });

  it('refuses an ID that is no lowercase UUID v7 before any file access (#10 rule 7)', async () => {
    const { writes, sync, deps, save } = setUp();

    await expect(writeStoredPhoto(save, deps, 'home', verifiedJpeg())).rejects.toBeInstanceOf(
      InvalidStoredFileNameError,
    );
    expect(writes.calls).toEqual([]);
    expect(sync.calls).toEqual([]);
  });

  it('writes nothing where an entry already is, and never overwrites it (#10 rule 1)', async () => {
    const { tree, writes, sync, deps, save } = setUp();
    tree.addFile(PHOTO_PATH, 3);

    const result = await writeStoredPhoto(save, deps, ID, verifiedJpeg());

    expect(result).toEqual({ ok: false, failure: 'file-exists' });
    expect(writes.calls.some((call) => call.startsWith('writeNewFile'))).toBe(false);
    expect(sync.calls).toEqual([]);
    expect(tree.lstat(PHOTO_PATH)).toEqual({ type: 'file', size: 3 });
  });

  it('never writes through a link at the new path', async () => {
    const { tree, writes, deps, save } = setUp();
    tree.addDirectory(`${FILES}/photo`);
    tree.addSymlink(PHOTO_PATH, `${DATA}/home.db`);

    const result = await writeStoredPhoto(save, deps, ID, verifiedJpeg());

    expect(result).toEqual({ ok: false, failure: 'file-exists' });
    expect(writes.written.size).toBe(0);
    expect(tree.lstat(`${DATA}/home.db`)).toEqual({ type: 'file', size: 4096 });
  });

  it.each([
    ['data/files is a link', (tree: FakeFileStat) => tree.addSymlink(FILES, '/elsewhere')],
    ['data/files is a file', (tree: FakeFileStat) => tree.addFile(FILES, 1)],
    [
      'the kind folder is a link',
      (tree: FakeFileStat) => {
        tree.addDirectory(FILES);
        tree.addDirectory('/elsewhere');
        tree.addSymlink(`${FILES}/photo`, '/elsewhere');
      },
    ],
    [
      'the kind folder is a file',
      (tree: FakeFileStat) => {
        tree.addDirectory(FILES);
        tree.addFile(`${FILES}/photo`, 1);
      },
    ],
  ])('refuses to write when %s (#10 rule 4)', async (_name, arrange) => {
    const { tree, writes, sync, deps, save } = setUp({ withFilesFolder: false });
    arrange(tree);

    const result = await writeStoredPhoto(save, deps, ID, verifiedJpeg());

    expect(result).toEqual({ ok: false, failure: 'files-folder-unsafe' });
    expect(writes.written.size).toBe(0);
    expect(sync.calls).toEqual([]);
  });

  it('refuses a kind folder whose real path is not below the real data/files', async () => {
    const { tree, writes, deps, save } = setUp();
    tree.addDirectory(`${FILES}/photo`);
    const fileStat = deps.loadFileStat();
    const result = await writeStoredPhoto(
      save,
      {
        ...deps,
        loadFileStat: () => ({
          lstat: (path) => fileStat.lstat(path),
          realpath: (path) => (path === `${FILES}/photo` ? '/moved/photo' : tree.realpath(path)),
        }),
      },
      ID,
      verifiedJpeg(),
    );

    expect(result).toEqual({ ok: false, failure: 'files-folder-unsafe' });
    expect(writes.written.size).toBe(0);
  });

  it('refuses a written file whose real path lies outside data/files', async () => {
    const { tree, sync, deps, save } = setUp();
    const result = await writeStoredPhoto(
      save,
      {
        ...deps,
        loadFileStat: () => ({
          lstat: (path) => tree.lstat(path),
          realpath: (path) =>
            path === PHOTO_PATH ? `${DATA}/files-old/x.jpg` : tree.realpath(path),
        }),
      },
      ID,
      verifiedJpeg(),
    );

    expect(result).toEqual({ ok: false, failure: 'files-folder-unsafe' });
    expect(sync.calls).toEqual([]);
  });

  it('maps a failed folder creation to write-failed without a path', async () => {
    const { writes, deps, save } = setUp({ withFilesFolder: false });
    writes.failCreateDirectory(deferredError(FILES));

    const result = await writeStoredPhoto(save, deps, ID, verifiedJpeg());

    expect(result).toEqual({ ok: false, failure: 'write-failed' });
    expect(serialized(result)).not.toContain('/');
  });

  it('fails as module-unavailable when the module cannot be loaded, and writes nothing', async () => {
    const { writes, deps, save } = setUp();

    const result = await writeStoredPhoto(
      save,
      {
        ...deps,
        loadFileSync: () => {
          throw deferredError('/native');
        },
      },
      ID,
      verifiedJpeg(),
    );

    expect(result).toEqual({ ok: false, failure: 'module-unavailable' });
    expect(writes.calls).toEqual([]);
  });

  it('keeps a partly written file and maps the error without its path (#10 rules 7, 9)', async () => {
    const { tree, writes, sync, deps, save } = setUp();
    writes.failNextWrite(deferredError(PHOTO_PATH), 7);

    const result = await writeStoredPhoto(save, deps, ID, verifiedJpeg());

    expect(result).toEqual({ ok: false, failure: 'write-failed' });
    expect(serialized(result)).not.toContain(ID);
    expect(sync.calls).toEqual([]);
    expect(tree.lstat(PHOTO_PATH)).toEqual({ type: 'file', size: 7 });
  });

  it('fails as size-mismatch for a short file, keeps it and syncs nothing (ADR-0035 step 2)', async () => {
    const { tree, writes, sync, deps, save } = setUp();
    writes.shortenNextWrite(5);

    const result = await writeStoredPhoto(save, deps, ID, verifiedJpeg());

    expect(result).toEqual({ ok: false, failure: 'size-mismatch' });
    expect(sync.calls).toEqual([]);
    expect(tree.lstat(PHOTO_PATH)).toEqual({ type: 'file', size: 5 });
  });

  it('maps an lstat error after the write to write-failed', async () => {
    const { tree, deps, save } = setUp();
    tree.failOn('lstat', PHOTO_PATH, deferredError(PHOTO_PATH));

    const result = await writeStoredPhoto(save, deps, ID, verifiedJpeg());

    expect(result).toEqual({ ok: false, failure: 'write-failed' });
  });

  it('maps a realpath error after the write to write-failed', async () => {
    const { tree, sync, deps, save } = setUp();
    tree.failOn('realpath', PHOTO_PATH, deferredError(PHOTO_PATH));

    const result = await writeStoredPhoto(save, deps, ID, verifiedJpeg());

    expect(result).toEqual({ ok: false, failure: 'write-failed' });
    expect(sync.calls).toEqual([]);
  });

  it('fails as sync-failed, keeps the file and names no path (ADR-0035 step 3)', async () => {
    const { tree, sync, deps, save } = setUp();
    sync.rejectNext(deferredError(PHOTO_PATH));

    const result = await writeStoredPhoto(save, deps, ID, verifiedJpeg());

    expect(result).toEqual({ ok: false, failure: 'sync-failed' });
    expect(serialized(result)).not.toContain('/');
    expect(tree.lstat(PHOTO_PATH)?.type).toBe('file');
  });

  it('writes the same bytes to a new path on a retry with a new ID', async () => {
    const { writes, sync, deps, save } = setUp();
    const jpeg = verifiedJpeg();
    sync.rejectNext(new Error('EIO'));

    const first = await writeStoredPhoto(save, deps, ID, jpeg);
    const second = await writeStoredPhoto(save, deps, OTHER_ID, jpeg);

    expect(first.ok).toBe(false);
    expect(second).toEqual({
      ok: true,
      filePath: `photo/${OTHER_ID}.jpg`,
      size: jpeg.bytes.length,
    });
    expect(Array.from(writes.written.get(`${FILES}/photo/${OTHER_ID}.jpg`) ?? [])).toEqual(
      Array.from(jpeg.bytes),
    );
    expect(sync.calls[1]?.expectedSize).toBe(jpeg.bytes.length);
  });

  it('writes below a link above data/files/, as /var on iOS', async () => {
    const tree = createFakeFileStat();
    tree.addDirectory('/private/doc/data/files');
    tree.addSymlink('/doc', '/private/doc');
    const writes = createFakeStoredFileWrites(tree);
    const sync = createFakeFileSync();
    const { save } = setUp();
    const jpeg = verifiedJpeg();

    const result = await writeStoredPhoto(
      save,
      { dataDirectory: DATA, loadFileStat: () => tree, loadFileSync: () => sync, writes },
      ID,
      jpeg,
    );

    expect(result).toEqual({ ok: true, filePath: `photo/${ID}.jpg`, size: jpeg.bytes.length });
    expect(tree.lstat(`/private/doc/data/files/photo/${ID}.jpg`)).toEqual({
      type: 'file',
      size: jpeg.bytes.length,
    });
    expect(sync.calls).toEqual([
      { filePath: PHOTO_PATH, topDirectory: DATA, expectedSize: jpeg.bytes.length },
    ]);
  });

  it('never touches home.db or home.db-wal in data/', async () => {
    const { tree, deps, save } = setUp();

    await writeStoredPhoto(save, deps, ID, verifiedJpeg());

    expect(tree.calls.some((call) => call.endsWith(`${DATA}/home.db`))).toBe(false);
    expect(tree.lstat(`${DATA}/home.db`)).toEqual({ type: 'file', size: 4096 });
  });
});

describe('writeStoredDocumentPhoto', () => {
  it('writes, checks and syncs document/<id>.jpg, as a photo (ADR-0060 §1)', async () => {
    const { tree, writes, sync, deps, save, log } = setUp();
    const jpeg = verifiedJpeg();
    const path = `${FILES}/document/${ID}.jpg`;

    const result = await writeStoredDocumentPhoto(save, deps, ID, jpeg);

    expect(result).toEqual({ ok: true, filePath: `document/${ID}.jpg`, size: jpeg.bytes.length });
    expect(log).toEqual(['write', 'syncToStorage']);
    expect(Array.from(writes.written.get(path) ?? [])).toEqual(Array.from(jpeg.bytes));
    expect(sync.calls).toEqual([
      { filePath: path, topDirectory: DATA, expectedSize: jpeg.bytes.length },
    ]);
    expect(tree.lstat(`${FILES}/photo`)).toBeNull();
  });

  it('refuses an ID that is no lowercase UUID v7 before any file access', async () => {
    const { writes, deps, save } = setUp();

    await expect(
      writeStoredDocumentPhoto(save, deps, '../home', verifiedJpeg()),
    ).rejects.toBeInstanceOf(InvalidStoredFileNameError);
    expect(writes.calls).toEqual([]);
  });
});

describe('writeStoredPhoto and a restore (#34 AC 3)', () => {
  it('writes nothing while a restore runs: no save can be opened', () => {
    const guard = createFileSaveGuard();
    expect(guard.startRestore().started).toBe(true);

    expect(guard.openSave()).toBeNull();
  });

  it('writes nothing with a save that has ended', async () => {
    const { writes, sync, deps, save } = setUp();
    save.end();

    const result = await writeStoredPhoto(save, deps, ID, verifiedJpeg());

    expect(result).toEqual({ ok: false, failure: 'save-ended' });
    expect(writes.calls).toEqual([]);
    expect(sync.calls).toEqual([]);
  });

  it('refuses a restore while the sync of an open save is pending', async () => {
    const { sync, deps, guard, save } = setUp();
    const held = sync.holdNext();

    const writing = writeStoredPhoto(save, deps, ID, verifiedJpeg());
    await held.called;

    expect(guard.startRestore()).toEqual({ started: false, reason: 'save-open' });
    held.resolve();
    await expect(writing).resolves.toMatchObject({ ok: true });
    expect(guard.isRestoreRunning()).toBe(false);
  });

  it('discards the result of a save that ended during the sync, and the restore waits for it', async () => {
    const { sync, deps, guard, save } = setUp();
    const held = sync.holdNext();

    const writing = writeStoredPhoto(save, deps, ID, verifiedJpeg());
    await held.called;
    save.end();

    expect(guard.startRestore()).toEqual({ started: false, reason: 'save-step-running' });
    const waiting = guard.whenEndedStepsSettled();
    held.resolve();

    await expect(writing).resolves.toEqual({ ok: false, failure: 'save-ended' });
    await waiting;
    expect(guard.startRestore()).toEqual({ started: true });
  });

  it('runs no later step after the save ended during the write, so nothing reaches a swapped data/', async () => {
    const { tree, writes, sync, deps, guard, save } = setUp();
    writes.onWrite(() => save.end());

    const result = await writeStoredPhoto(save, deps, ID, verifiedJpeg());

    expect(result).toEqual({ ok: false, failure: 'save-ended' });
    expect(sync.calls).toEqual([]);
    // The step has settled, so a restore may start now, and its swap changes no later step.
    expect(guard.startRestore().started).toBe(true);
    tree.move(DATA, '/doc/data-previous');
    expect(tree.lstat(DATA)).toBeNull();
  });

  it('stops before the write when the save ended while the folders were prepared', async () => {
    const { tree, writes, deps, save } = setUp({ withFilesFolder: false });
    const fileStat = deps.loadFileStat();
    const result = await writeStoredPhoto(
      save,
      {
        ...deps,
        loadFileStat: () => ({
          lstat: (path) => fileStat.lstat(path),
          realpath: (path) => {
            if (path === `${FILES}/photo`) save.end();
            return tree.realpath(path);
          },
        }),
      },
      ID,
      verifiedJpeg(),
    );

    expect(result).toEqual({ ok: false, failure: 'save-ended' });
    expect(writes.written.size).toBe(0);
  });

  it('stops before the sync when the save ended during the size check', async () => {
    const { tree, sync, deps, save } = setUp();
    const result = await writeStoredPhoto(
      save,
      {
        ...deps,
        loadFileStat: () => ({
          lstat: (path) => tree.lstat(path),
          realpath: (path) => {
            if (path === PHOTO_PATH) save.end();
            return tree.realpath(path);
          },
        }),
      },
      ID,
      verifiedJpeg(),
    );

    expect(result).toEqual({ ok: false, failure: 'save-ended' });
    expect(sync.calls).toEqual([]);
  });
});

describe('locateStoredFile', () => {
  function readDeps(tree: FakeFileStat): Pick<StoredFilesDeps, 'dataDirectory' | 'loadFileStat'> {
    return { dataDirectory: DATA, loadFileStat: () => tree };
  }

  it('finds a regular file below data/files/', () => {
    const { tree } = setUp();
    tree.addFile(PHOTO_PATH, 1234);

    expect(locateStoredFile(readDeps(tree), `photo/${ID}.jpg`)).toEqual({
      ok: true,
      path: PHOTO_PATH,
      size: 1234,
    });
  });

  it.each([
    '',
    '../home.db',
    '/photo/a.jpg',
    'Photo/A.jpg',
    'photo//a.jpg',
    'photo\\a.jpg',
    7,
    null,
  ])('refuses %p before any file access (#10 rule 2)', (value) => {
    const { tree } = setUp();
    const before = tree.calls.length;

    expect(locateStoredFile(readDeps(tree), value)).toEqual({
      ok: false,
      failure: 'invalid-path',
    });
    expect(tree.calls.length).toBe(before);
  });

  it.each(['home.db', 'home.db-wal'])(
    'resolves %s against data/files/, never against data/ (#10 rule 3)',
    (value) => {
      const { tree } = setUp();

      expect(locateStoredFile(readDeps(tree), value)).toEqual({ ok: false, failure: 'missing' });
      expect(tree.calls).not.toContain(`lstat ${DATA}/${value}`);
    },
  );

  it('refuses the folder photos as not a file (#10 rule 5)', () => {
    const { tree } = setUp();
    tree.addDirectory(`${FILES}/photos`);
    tree.addFile(`${FILES}/photos/a.jpg`, 1);

    expect(locateStoredFile(readDeps(tree), 'photos')).toEqual({
      ok: false,
      failure: 'not-a-file',
    });
  });

  it('refuses a link as the file, also one pointing inside data/files (#10 rule 4)', () => {
    const { tree } = setUp();
    tree.addFile(`${FILES}/photo/real.jpg`, 1);
    tree.addSymlink(PHOTO_PATH, `${FILES}/photo/real.jpg`);

    expect(locateStoredFile(readDeps(tree), `photo/${ID}.jpg`)).toEqual({
      ok: false,
      failure: 'not-a-file',
    });
  });

  it('refuses a link as a folder below data/files', () => {
    const { tree } = setUp();
    tree.addFile(`${DATA}/x.jpg`, 1);
    tree.addSymlink(`${FILES}/photo`, DATA);

    expect(locateStoredFile(readDeps(tree), 'photo/x.jpg')).toEqual({
      ok: false,
      failure: 'not-a-file',
    });
  });

  it('reports a missing folder and a missing file as missing', () => {
    const { tree } = setUp();

    expect(locateStoredFile(readDeps(tree), `photo/${ID}.jpg`)).toEqual({
      ok: false,
      failure: 'missing',
    });
    tree.addDirectory(`${FILES}/photo`);
    expect(locateStoredFile(readDeps(tree), `photo/${ID}.jpg`)).toEqual({
      ok: false,
      failure: 'missing',
    });
  });

  it('reports a missing data/files as missing and a linked one as unsafe', () => {
    const missing = setUp({ withFilesFolder: false });
    expect(locateStoredFile(readDeps(missing.tree), 'photo/a.jpg')).toEqual({
      ok: false,
      failure: 'missing',
    });

    const linked = setUp({ withFilesFolder: false });
    linked.tree.addDirectory('/elsewhere/photo');
    linked.tree.addFile('/elsewhere/photo/a.jpg', 1);
    linked.tree.addSymlink(FILES, '/elsewhere');
    expect(locateStoredFile(readDeps(linked.tree), 'photo/a.jpg')).toEqual({
      ok: false,
      failure: 'files-folder-unsafe',
    });
  });

  it('accepts a link above data/files/, as /var on iOS', () => {
    const tree = createFakeFileStat();
    tree.addDirectory('/private/doc/data/files/photo');
    tree.addFile('/private/doc/data/files/photo/a.jpg', 9);
    tree.addSymlink('/doc', '/private/doc');

    expect(locateStoredFile(readDeps(tree), 'photo/a.jpg')).toEqual({
      ok: true,
      path: `${FILES}/photo/a.jpg`,
      size: 9,
    });
  });

  it('refuses a file whose real path lies outside the real data/files', () => {
    const { tree } = setUp();
    tree.addFile(PHOTO_PATH, 1);
    const result = locateStoredFile(
      {
        dataDirectory: DATA,
        loadFileStat: () => ({
          lstat: (path) => tree.lstat(path),
          realpath: (path) =>
            path === PHOTO_PATH ? `${DATA}/files-old/a.jpg` : tree.realpath(path),
        }),
      },
      `photo/${ID}.jpg`,
    );

    expect(result).toEqual({ ok: false, failure: 'files-folder-unsafe' });
  });

  it('maps a FileStat error to read-failed without the path (#10 rule 7)', () => {
    const { tree } = setUp();
    tree.addFile(PHOTO_PATH, 1);
    tree.failOn('lstat', PHOTO_PATH, deferredError(PHOTO_PATH));

    const result = locateStoredFile(readDeps(tree), `photo/${ID}.jpg`);

    expect(result).toEqual({ ok: false, failure: 'read-failed' });
    expect(serialized(result)).not.toContain('/');
  });

  it('maps a module that cannot be loaded to module-unavailable', () => {
    expect(
      locateStoredFile(
        {
          dataDirectory: DATA,
          loadFileStat: () => {
            throw deferredError('/native');
          },
        },
        'photo/a.jpg',
      ),
    ).toEqual({ ok: false, failure: 'module-unavailable' });
  });

  it('checks again on every call', () => {
    const { tree } = setUp();
    tree.addFile(PHOTO_PATH, 1);
    expect(locateStoredFile(readDeps(tree), `photo/${ID}.jpg`).ok).toBe(true);

    tree.remove(PHOTO_PATH);
    tree.addSymlink(PHOTO_PATH, `${DATA}/home.db`);

    expect(locateStoredFile(readDeps(tree), `photo/${ID}.jpg`)).toEqual({
      ok: false,
      failure: 'not-a-file',
    });
  });
});
