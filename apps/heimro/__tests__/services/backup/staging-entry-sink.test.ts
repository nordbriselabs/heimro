import { describe, expect, it } from '@jest/globals';
import type { BackupManifestEntry } from '@nordbrise/home-core';

import {
  createStagingEntrySink,
  StagingPathRefusedError,
  type StagingFiles,
  type StagingPathRefusal,
} from '../../../services/backup/staging-entry-sink';
import { createFakeFileStat, type FakeFileStat } from '../../../test-support/fake-file-stat';

const DOCUMENT = '/doc';
const STAGING = `${DOCUMENT}/restore-staging`;
const PHOTO_ENTRY = 'files/photo/0194f3a2-7c1e-7abc-8def-0123456789ab.jpg';
const INVOICE_ENTRY = 'files/document/0194f3a2-7c1e-7abc-8def-0123456789ac.pdf';
const SHA256 = 'a'.repeat(64);

const entry = (path: string, size = 3): BackupManifestEntry => ({ path, size, sha256: SHA256 });

/** A fake disk: `FileStat` facts, the bytes each created file got, and every call in order. */
interface Disk {
  readonly fileStat: FakeFileStat;
  readonly contents: Map<string, number[]>;
  readonly calls: string[];
  readonly files: StagingFiles;
  /** If set, `createNew` adds this instead of a regular file (a race to a link or folder). */
  createAs: ((path: string) => void) | null;
}

function disk(): Disk {
  const fileStat = createFakeFileStat();
  fileStat.addDirectory(DOCUMENT);
  const state: Disk = {
    fileStat,
    contents: new Map(),
    calls: [],
    createAs: null,
    files: {
      documentDirectory: DOCUMENT,
      fileStat,
      createDirectory: (path) => {
        state.calls.push(`mkdir ${path}`);
        if (fileStat.lstat(path) !== null) throw new Error('fake: exists');
        fileStat.addDirectory(path);
      },
      createNew: (path) => {
        state.calls.push(`create ${path}`);
        if (fileStat.lstat(path) !== null) throw new Error('fake: exists');
        if (state.createAs === null) fileStat.addFile(path, 0);
        else state.createAs(path);
        const bytes: number[] = [];
        state.contents.set(path, bytes);
        return {
          writeBytes: (chunk) => {
            bytes.push(...chunk);
            return Promise.resolve();
          },
          close: () => {
            state.calls.push(`close ${path}`);
          },
        };
      },
    },
  };
  return state;
}

async function expectRefused(promise: Promise<unknown>, reason: StagingPathRefusal): Promise<void> {
  const error = await promise.then(
    () => null,
    (failure: unknown) => failure,
  );
  expect(error).toBeInstanceOf(StagingPathRefusedError);
  expect(error).toMatchObject({ code: 'stagingPathRefused', reason });
  // Fixed identifiers only: no path in the message.
  expect((error as Error).message).not.toContain('/');
}

describe('createStagingEntrySink', () => {
  it('creates restore-staging new and names where the database is staged', () => {
    const { files, calls } = disk();
    const sink = createStagingEntrySink(files);
    expect(sink.stagingDirectory).toBe(STAGING);
    expect(sink.databasePath).toBe(`${STAGING}/home.db`);
    expect(calls).toEqual([`mkdir ${STAGING}`]);
  });

  it('refuses a staging folder that is already there and creates nothing', () => {
    const state = disk();
    state.fileStat.addDirectory(STAGING);
    expect(() => createStagingEntrySink(state.files)).toThrow(
      expect.objectContaining({ reason: 'staging-exists' }),
    );
    expect(state.calls).toEqual([]);
  });

  it('refuses a link at restore-staging, also a dangling one, without following it', () => {
    const state = disk();
    state.fileStat.addSymlink(STAGING, '/elsewhere');
    expect(() => createStagingEntrySink(state.files)).toThrow(
      expect.objectContaining({ reason: 'staging-exists' }),
    );
    expect(state.calls).toEqual([]);
  });

  it('refuses a link that appeared at restore-staging while it was created', () => {
    const state = disk();
    const files: StagingFiles = {
      ...state.files,
      createDirectory: (path) => {
        state.fileStat.addDirectory('/elsewhere');
        state.fileStat.addSymlink(path, '/elsewhere');
      },
    };
    expect(() => createStagingEntrySink(files)).toThrow(
      expect.objectContaining({ reason: 'not-a-folder' }),
    );
  });

  it('tells the caller the folder is its own only once createDirectory returned', () => {
    const state = disk();
    const created: string[] = [];
    const files: StagingFiles = {
      ...state.files,
      createDirectory: (path) => {
        // The hook must not have run yet: until here, the folder is not this run's.
        expect(created).toEqual([]);
        state.files.createDirectory(path);
      },
    };
    createStagingEntrySink(files, { onStagingCreated: (path) => created.push(path) });
    expect(created).toEqual([STAGING]);
  });

  it('tells the caller about the created folder also when a later check refuses it', () => {
    const state = disk();
    const created: string[] = [];
    const files: StagingFiles = {
      ...state.files,
      createDirectory: (path) => {
        state.fileStat.addDirectory('/elsewhere');
        state.fileStat.addSymlink(path, '/elsewhere');
      },
    };
    expect(() =>
      createStagingEntrySink(files, { onStagingCreated: (path) => created.push(path) }),
    ).toThrow(expect.objectContaining({ reason: 'not-a-folder' }));
    expect(created).toEqual([STAGING]);
  });

  it('never tells the caller about a folder it did not create', () => {
    const existing = disk();
    existing.fileStat.addDirectory(STAGING);
    const created: string[] = [];
    const onStagingCreated = (path: string): number => created.push(path);
    expect(() => createStagingEntrySink(existing.files, { onStagingCreated })).toThrow(
      expect.objectContaining({ reason: 'staging-exists' }),
    );

    // A folder that appeared between `lstat` and the create: `createDirectory` throws.
    const raced = disk();
    const files: StagingFiles = {
      ...raced.files,
      createDirectory: (path) => {
        raced.fileStat.addDirectory(path);
        raced.files.createDirectory(path);
      },
    };
    expect(() => createStagingEntrySink(files, { onStagingCreated })).toThrow('fake: exists');
    expect(created).toEqual([]);
  });

  it('accepts a document directory that is reached through a platform link', () => {
    const state = disk();
    // iOS: `/var` → `/private/var`; links above the document directory belong to the platform.
    state.fileStat.addDirectory('/private/var/doc');
    state.fileStat.addSymlink('/var', '/private/var');
    const files: StagingFiles = {
      ...state.files,
      documentDirectory: '/var/doc',
      // The fake keys entries by their resolved path; the platform creates through the link.
      createDirectory: (path) =>
        state.fileStat.addDirectory(path.replace('/var/', '/private/var/')),
    };
    const sink = createStagingEntrySink(files);
    expect(sink.stagingDirectory).toBe('/var/doc/restore-staging');
  });
});

describe('openEntry', () => {
  it('stages database.sqlite as home.db and files/<p> below files/, creating folders', async () => {
    const state = disk();
    const sink = createStagingEntrySink(state.files);

    const database = await sink.openEntry(entry('database.sqlite'));
    await database.write(Uint8Array.of(1, 2, 3));
    await database.close();
    const photo = await sink.openEntry(entry(PHOTO_ENTRY, 1));
    await photo.write(Uint8Array.of(9));
    await photo.close();
    const invoice = await sink.openEntry(entry(INVOICE_ENTRY, 0));
    await invoice.close();

    expect(state.contents.get(`${STAGING}/home.db`)).toEqual([1, 2, 3]);
    expect(state.contents.get(`${STAGING}/${PHOTO_ENTRY}`)).toEqual([9]);
    expect(state.contents.get(`${STAGING}/${INVOICE_ENTRY}`)).toEqual([]);
    expect(state.calls).toEqual([
      `mkdir ${STAGING}`,
      `create ${STAGING}/home.db`,
      `close ${STAGING}/home.db`,
      `mkdir ${STAGING}/files`,
      `mkdir ${STAGING}/files/photo`,
      `create ${STAGING}/${PHOTO_ENTRY}`,
      `close ${STAGING}/${PHOTO_ENTRY}`,
      // `files/` exists already and is reused; only the new folder is created.
      `mkdir ${STAGING}/files/document`,
      `create ${STAGING}/${INVOICE_ENTRY}`,
      `close ${STAGING}/${INVOICE_ENTRY}`,
    ]);
  });

  it.each([
    ['an unknown name', 'home.db-wal'],
    ['a files/ entry that breaks the path rule', 'files/../home.db'],
    ['upper case', 'files/Photo/a.jpg'],
  ])('refuses %s before creating anything', async (_, path) => {
    const state = disk();
    const sink = createStagingEntrySink(state.files);
    await expectRefused(sink.openEntry(entry(path)), 'unknown-entry');
    expect(state.calls).toEqual([`mkdir ${STAGING}`]);
  });

  it('never opens the same entry twice, so nothing is written over', async () => {
    const state = disk();
    const sink = createStagingEntrySink(state.files);
    await (await sink.openEntry(entry('database.sqlite'))).close();
    await expectRefused(sink.openEntry(entry('database.sqlite')), 'opened-twice');
    expect(state.calls.filter((call) => call.startsWith('create'))).toHaveLength(1);
  });

  it('refuses a target that is already there', async () => {
    const state = disk();
    const sink = createStagingEntrySink(state.files);
    state.fileStat.addFile(`${STAGING}/home.db`, 7);
    await expectRefused(sink.openEntry(entry('database.sqlite')), 'target-exists');
    expect(state.calls).toEqual([`mkdir ${STAGING}`]);
  });

  it('refuses a link at the target without following it', async () => {
    const state = disk();
    const sink = createStagingEntrySink(state.files);
    state.fileStat.addSymlink(`${STAGING}/home.db`, `${DOCUMENT}/data/home.db`);
    await expectRefused(sink.openEntry(entry('database.sqlite')), 'target-exists');
    expect(state.calls).toEqual([`mkdir ${STAGING}`]);
  });

  it.each([
    ['a link', (fileStat: FakeFileStat) => fileStat.addSymlink(`${STAGING}/files`, '/doc/data')],
    ['a file', (fileStat: FakeFileStat) => fileStat.addFile(`${STAGING}/files`, 1)],
    ['another entry', (fileStat: FakeFileStat) => fileStat.addOther(`${STAGING}/files`)],
  ])('refuses %s where a folder belongs and writes nothing below it', async (_, place) => {
    const state = disk();
    const sink = createStagingEntrySink(state.files);
    place(state.fileStat);
    await expectRefused(sink.openEntry(entry(PHOTO_ENTRY)), 'not-a-folder');
    expect(state.calls).toEqual([`mkdir ${STAGING}`]);
  });

  it('refuses a created target that is no regular file, and closes it', async () => {
    const state = disk();
    const sink = createStagingEntrySink(state.files);
    state.createAs = (path) => state.fileStat.addSymlink(path, `${DOCUMENT}/data/home.db`);
    await expectRefused(sink.openEntry(entry('database.sqlite')), 'target-exists');
    expect(state.calls).toEqual([
      `mkdir ${STAGING}`,
      `create ${STAGING}/home.db`,
      `close ${STAGING}/home.db`,
    ]);
  });

  it.each([
    ['the staging folder', STAGING],
    ['a folder on the way', `${STAGING}/files`],
    ['the target', `${STAGING}/${PHOTO_ENTRY}`],
  ])('refuses an entry when %s resolves elsewhere', async (_, redirectedPath) => {
    const state = disk();
    const files: StagingFiles = {
      ...state.files,
      fileStat: {
        lstat: (path) => state.fileStat.lstat(path),
        realpath: (path) =>
          path === redirectedPath ? '/elsewhere' : state.fileStat.realpath(path),
      },
    };
    const open = async () => createStagingEntrySink(files).openEntry(entry(PHOTO_ENTRY));
    await expectRefused(open(), 'redirected');
  });

  it('passes a write error and a close error of the file on', async () => {
    const state = disk();
    const failing: StagingFiles = {
      ...state.files,
      createNew: (path) => {
        state.fileStat.addFile(path, 0);
        return {
          writeBytes: () => Promise.reject(new Error('disk full')),
          close: () => {
            throw new Error('close failed');
          },
        };
      },
    };
    const sink = createStagingEntrySink(failing);
    const writer = await sink.openEntry(entry('database.sqlite'));
    await expect(writer.write(Uint8Array.of(1))).rejects.toThrow('disk full');
    await expect(writer.close()).rejects.toThrow('close failed');
  });
});
