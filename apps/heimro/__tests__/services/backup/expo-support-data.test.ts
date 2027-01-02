import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { DeviceId, MigratedDatabase } from '@nordbrise/home-core';

import { FileStatFailedError } from '../../../modules/stored-file-stat';
import { BACKUP_APP } from '../../../services/backup/backup-app';
import { appDataLock } from '../../../services/backup/data-lock';
import {
  createExpoSupportDataFiles,
  DirectoryNotEmptyError,
  discardLiveSupportData,
  discardSupportDataAtStart,
  writeLiveSupportData,
} from '../../../services/backup/expo-support-data';
import { CheckStuckError, markCheckStuck } from '../../../services/backup/stuck-check';
import {
  SupportDataError,
  SupportFolderUnexpectedError,
} from '../../../services/backup/support-data';
import { holdDatabase, releaseDatabase } from '../../../services/database/live-database-slot';
import type { SyncDatabase } from '../../../services/database/start-database';
import { sessionKeptPurgedFiles } from '../../../services/housekeeping/kept-purged-files';

/** The in-memory stand-in for expo-file-system and the native module, keyed by plain path. */
interface FakePlatform {
  readonly tree: Map<string, 'directory' | Uint8Array>;
  /** Folders expo-file-system lists as empty, as on Android, and the native `list` throws for. */
  readonly unreadable: Set<string>;
  /** Entries the native `lstat` throws for, and so the native `list` of their folder. */
  readonly broken: Set<string>;
  /** Entries whose `name` expo-file-system throws for. */
  readonly undecodable: Set<string>;
  /** Files the native `unlink` throws for. */
  readonly undeletable: Set<string>;
  readonly calls: string[];
  availableDiskSpace: number | null;
}

// No native modules in Jest: `expo` hands out a stand-in for `StoredFileStat` over the same tree,
// expo-file-system a stand-in for `File`, `Directory` and `Paths`, and expo-crypto fixed bytes.
jest.mock('expo', () => {
  const fake: FakePlatform = {
    tree: new Map(),
    unreadable: new Set(),
    broken: new Set(),
    undecodable: new Set(),
    undeletable: new Set(),
    calls: [],
    availableDiskSpace: null,
  };
  return {
    requireNativeModule: (name: string) => {
      fake.calls.push(`requireNativeModule ${name}`);
      return {
        lstat: (path: string) => {
          if (fake.broken.has(path)) throw new Error('fake: EIO');
          const entry = fake.tree.get(path);
          if (entry === undefined) return null;
          return entry === 'directory'
            ? { type: 'directory' }
            : { type: 'file', size: entry.length };
        },
        realpath: (path: string) => path,
        list: (path: string) => {
          if (fake.unreadable.has(path)) throw new Error('fake: EIO');
          const isInside = (entry: string) => entry.slice(0, entry.lastIndexOf('/')) === path;
          if ([...fake.broken].some(isInside)) throw new Error('fake: EIO');
          return [...fake.tree]
            .filter(([key]) => key.slice(0, key.lastIndexOf('/')) === path)
            .map(([key, entry]) => ({
              name: key.slice(path.length + 1),
              type: entry === 'directory' ? 'directory' : 'file',
            }));
        },
        unlink: (path: string) => {
          fake.calls.push(`native.unlink ${path}`);
          if (!(fake.tree.get(path) instanceof Uint8Array)) throw new Error('fake: no file');
          if (fake.undeletable.has(path)) throw new Error(`fake: EIO ${path}`);
          fake.tree.delete(path);
        },
        removeEmptyDirectory: (path: string) => {
          fake.calls.push(`native.delete ${path}`);
          if ([...fake.tree.keys()].some((key) => key.startsWith(`${path}/`))) {
            throw new Error('fake: ENOTEMPTY');
          }
          fake.tree.delete(path);
        },
      };
    },
    __fake: fake,
  };
});

jest.mock('expo-file-system', () => {
  const { __fake: fake } = jest.requireMock<{ __fake: FakePlatform }>('expo');
  const pathOf = (uri: string): string => decodeURIComponent(uri.replace(/^file:\/\//, ''));
  const parentOf = (path: string): string => path.slice(0, path.lastIndexOf('/'));
  class Entry {
    readonly path: string;
    constructor(uri: string) {
      this.path = pathOf(uri);
    }
    get name(): string {
      if (fake.undecodable.has(this.path)) throw new Error('fake: URI malformed');
      return this.path.slice(this.path.lastIndexOf('/') + 1);
    }
  }
  class File extends Entry {
    create(): void {
      fake.calls.push(`File.create ${this.path}`);
      if (fake.tree.has(this.path)) throw new Error('fake: exists');
      fake.tree.set(this.path, new Uint8Array());
    }
    delete(): void {
      fake.calls.push(`File.delete ${this.path}`);
      fake.tree.delete(this.path);
    }
    rename(name: string): void {
      const data = fake.tree.get(this.path);
      if (data === undefined) throw new Error('fake: missing');
      fake.tree.delete(this.path);
      fake.tree.set(`${parentOf(this.path)}/${name}`, data);
    }
    open(mode: string) {
      fake.calls.push(`File.open ${this.path} ${mode}`);
      const path = this.path;
      const current = (): Uint8Array => {
        const data = fake.tree.get(path);
        if (!(data instanceof Uint8Array)) throw new Error('fake: no file');
        return data;
      };
      const handle = {
        offset: 0,
        get size(): number {
          return current().length;
        },
        readBytes: (length: number) => {
          const chunk = current().slice(handle.offset, handle.offset + length);
          handle.offset += chunk.length;
          return Promise.resolve(chunk);
        },
        writeBytes: (bytes: Uint8Array) => {
          const data = current();
          const next = new Uint8Array(data.length + bytes.length);
          next.set(data);
          next.set(bytes, data.length);
          fake.tree.set(path, next);
          return Promise.resolve();
        },
        close: () => undefined,
      };
      return handle;
    }
  }
  class Directory extends Entry {
    list(): Entry[] {
      if (fake.unreadable.has(this.path)) return [];
      return [...fake.tree.keys()]
        .filter((key) => parentOf(key) === this.path)
        .map((key) => new Entry(`file://${key}`));
    }
    create(): void {
      fake.calls.push(`Directory.create ${this.path}`);
      if (fake.tree.has(this.path)) throw new Error('fake: exists');
      fake.tree.set(this.path, 'directory');
    }
  }
  const Paths = {
    document: { uri: 'file:///app/Documents/' },
    cache: { uri: 'file:///app/Caches/' },
    get availableDiskSpace(): number | null {
      return fake.availableDiskSpace;
    },
    info: (uri: string) => {
      const entry = fake.tree.get(pathOf(uri));
      if (entry === undefined) return { exists: false, isDirectory: null };
      return { exists: true, isDirectory: entry === 'directory' };
    },
  };
  return { File, Directory, Paths, FileMode: { ReadOnly: 'r', WriteOnly: 'w' } };
});

jest.mock('expo-crypto', () => ({
  getRandomValues: (array: Uint8Array) => array.fill(0x5a),
}));

const fake = jest.requireMock<{ __fake: FakePlatform }>('expo').__fake;

const SUPPORT = '/app/Caches/support';
const FOLDER = `${SUPPORT}/${'5a'.repeat(16)}`;
const ZIP = `${FOLDER}/Heimro-Supportdaten-kein-Backup.zip`;

const bytes = (text: string): Uint8Array => Uint8Array.from(text, (c) => c.charCodeAt(0));

beforeEach(() => {
  fake.tree.clear();
  fake.unreadable.clear();
  fake.broken.clear();
  fake.undecodable.clear();
  fake.undeletable.clear();
  fake.calls.length = 0;
  fake.availableDiskSpace = 1_000_000_000;
  for (const folder of ['/app', '/app/Documents', '/app/Documents/data', '/app/Caches']) {
    fake.tree.set(folder, 'directory');
  }
  fake.tree.set('/app/Documents/data/home.db', bytes('database'));
});

afterEach(() => {
  jest.restoreAllMocks();
  releaseDatabase();
  delete globalThis.__nordbriseWalloryDataLock;
  delete globalThis.__nordbriseHeimroStuckCheck;
});

describe('writeLiveSupportData', () => {
  it('writes the ZIP under the cache with the German file name and the build values', async () => {
    const written = await writeLiveSupportData('snapshot-damaged');

    expect(written.path).toBe(ZIP);
    const zip = fake.tree.get(ZIP);
    if (!(zip instanceof Uint8Array)) throw new Error('no ZIP written');
    expect(written.size).toBe(zip.length);
    const text = String.fromCharCode(...zip);
    expect(text).toContain(`"app":{"id":"${BACKUP_APP.id}","version":"${BACKUP_APP.version}"}`);
    expect(text).toContain('"state":"snapshot-damaged"');
    expect(text).toContain('data/home.db');
    expect(fake.calls).toContain(`File.open ${ZIP}.partial w`);
    expect(fake.calls).toContain('File.open /app/Documents/data/home.db r');
    expect(fake.calls).toContain('requireNativeModule StoredFileStat');
  });

  it('packs what expo-file-system still lists of a folder the native list fails for (#339)', async () => {
    const photos = '/app/Documents/data/files/photo';
    fake.tree.set('/app/Documents/data/files', 'directory');
    fake.tree.set(photos, 'directory');
    fake.tree.set(`${photos}/a.jpg`, bytes('photo a'));
    fake.tree.set(`${photos}/b.jpg`, bytes('photo b'));
    fake.broken.add(`${photos}/b.jpg`);

    const written = await writeLiveSupportData('snapshot-damaged');

    expect(written.missing).toEqual({ databaseFiles: 0, walFiles: 0, storedFiles: 1, folders: 1 });
    const zip = fake.tree.get(written.path);
    if (!(zip instanceof Uint8Array)) throw new Error('no ZIP written');
    const text = String.fromCharCode(...zip);
    expect(text).toContain('data/home.db');
    expect(text).toContain('photo/a.jpg');
    expect(text).not.toContain('photo/b.jpg');
  });

  it('packs the other files of a folder with a name that cannot be decoded', async () => {
    const photos = '/app/Documents/data/files/photo';
    fake.tree.set('/app/Documents/data/files', 'directory');
    fake.tree.set(photos, 'directory');
    fake.tree.set(`${photos}/a.jpg`, bytes('photo a'));
    fake.tree.set(`${photos}/b.jpg`, bytes('photo b'));
    fake.broken.add(`${photos}/a.jpg`);
    fake.undecodable.add(`${photos}/a.jpg`);

    const written = await writeLiveSupportData('snapshot-damaged');

    // The folder counts as not fully known, which covers the entry without a name.
    expect(written.missing).toEqual({ databaseFiles: 0, walFiles: 0, storedFiles: 0, folders: 1 });
    const zip = fake.tree.get(written.path);
    if (!(zip instanceof Uint8Array)) throw new Error('no ZIP written');
    const text = String.fromCharCode(...zip);
    expect(text).toContain('photo/b.jpg');
    expect(text).not.toContain('photo/a.jpg');
  });

  it('counts a folder expo-file-system lists as empty after the native list failed', async () => {
    fake.tree.set('/app/Documents/data/files', 'directory');
    fake.unreadable.add('/app/Documents/data/files');

    const written = await writeLiveSupportData('snapshot-damaged');

    expect(written.missing).toEqual({ databaseFiles: 0, walFiles: 0, storedFiles: 0, folders: 1 });
  });

  it('records no-connection while the slot holds no database', async () => {
    const written = await writeLiveSupportData('snapshot-damaged');

    const zip = fake.tree.get(written.path);
    if (!(zip instanceof Uint8Array)) throw new Error('no ZIP written');
    expect(String.fromCharCode(...zip)).toContain('"wal_checkpoint":"no-connection"');
  });

  it("records the session's files the purges left, without taking the pending note (#167)", async () => {
    sessionKeptPurgedFiles.recordManual(2);

    const written = await writeLiveSupportData('snapshot-damaged');

    const zip = fake.tree.get(written.path);
    if (!(zip instanceof Uint8Array)) throw new Error('no ZIP written');
    expect(String.fromCharCode(...zip)).toContain(
      '"purge_files_kept":{"manual":2,"automatic":0,"pending":0}',
    );
  });

  it('checkpoints the connection the slot holds and records the outcome', async () => {
    const all = jest.fn(() => [{ busy: 0, log: 2, checkpointed: 2 }]);
    const database = { all } as unknown as SyncDatabase;
    holdDatabase({
      status: {
        kind: 'ready',
        database: database as unknown as MigratedDatabase,
        deviceId: '019a0000-0000-7000-8000-0000000000aa' as DeviceId,
        snapshotPath: null,
      },
      connection: { database, close: () => undefined },
      dataFolder: 'ready',
    });

    const written = await writeLiveSupportData('snapshot-damaged');

    expect(all).toHaveBeenCalledTimes(1);
    const zip = fake.tree.get(written.path);
    if (!(zip instanceof Uint8Array)) throw new Error('no ZIP written');
    expect(String.fromCharCode(...zip)).toContain('"wal_checkpoint":"truncated"');
  });

  it('rejects with insufficient-storage and leaves nothing in the cache', async () => {
    fake.availableDiskSpace = 1_000;

    const error = await writeLiveSupportData('snapshot-damaged').catch((reason: unknown) => reason);

    expect(error).toBeInstanceOf(SupportDataError);
    expect((error as SupportDataError).detail.code).toBe('insufficient-storage');
    expect([...fake.tree.keys()].filter((key) => key.startsWith(SUPPORT))).toEqual([]);
  });

  it('ends the wait for the data lock if a backup or restore hangs (#709)', async () => {
    void appDataLock().runExclusive(() => new Promise(() => undefined), { blocksWrites: true });
    const writing = writeLiveSupportData('snapshot-damaged');
    markCheckStuck();

    await expect(writing).rejects.toBeInstanceOf(CheckStuckError);
    await expect(writeLiveSupportData('snapshot-damaged')).rejects.toBeInstanceOf(CheckStuckError);
    expect([...fake.tree.keys()].filter((key) => key.startsWith(SUPPORT))).toEqual([]);
  });

  it('writes nothing and deletes nothing if the lock gets free after the hang (#712)', async () => {
    await writeLiveSupportData('snapshot-damaged');
    const before = new Map(fake.tree);
    let release = (): void => undefined;
    const hanging = appDataLock().runExclusive(
      () => new Promise<void>((resolve) => (release = resolve)),
      { blocksWrites: true },
    );
    const writing = writeLiveSupportData('snapshot-damaged');
    fake.calls.length = 0;
    markCheckStuck();
    await expect(writing).rejects.toBeInstanceOf(CheckStuckError);

    release();
    await hanging;
    // Waits for the turn of the refused write.
    await appDataLock().runExclusive(() => Promise.resolve(), { blocksWrites: false });

    // Not one step ran, so the ZIP from before is still there.
    expect(fake.calls).toEqual([]);
    expect(fake.tree).toEqual(before);
  });
});

describe('discardLiveSupportData', () => {
  it('deletes the support data', async () => {
    await writeLiveSupportData('snapshot-damaged');

    await expect(discardLiveSupportData()).resolves.toBe(true);

    expect([...fake.tree.keys()].filter((key) => key.startsWith(SUPPORT))).toEqual([]);
  });

  it('says that a partial file may be left if neither the write nor any delete worked (#767)', async () => {
    const { File } = jest.requireMock<{ File: { prototype: { rename(name: string): void } } }>(
      'expo-file-system',
    );
    jest.spyOn(File.prototype, 'rename').mockImplementation(() => {
      throw new Error(`fake: cannot rename ${ZIP}`);
    });
    fake.undeletable.add(`${ZIP}.partial`);
    const log = jest.spyOn(console, 'error').mockImplementation(() => undefined);

    const error = await writeLiveSupportData('snapshot-damaged').catch((reason: unknown) => reason);

    expect(error).toBeInstanceOf(SupportDataError);
    expect(`${String(error)} ${JSON.stringify(error)}`).not.toContain('/');
    await expect(discardLiveSupportData()).resolves.toBe(false);
    expect(fake.tree.has(`${ZIP}.partial`)).toBe(true);
    expect(JSON.stringify(log.mock.calls)).not.toContain('/');

    fake.undeletable.clear();
    await expect(discardLiveSupportData()).resolves.toBe(true);
    expect(fake.tree.has(SUPPORT)).toBe(false);
  });

  // Every file of the app is deleted then, and the entry stays for good: no reason to warn (#767).
  it('says that the file is gone if only an entry the app never wrote is left', async () => {
    await writeLiveSupportData('snapshot-damaged');
    fake.tree.set(`${SUPPORT}/unexpected`, 'directory');
    const log = jest.spyOn(console, 'error').mockImplementation(() => undefined);

    await expect(discardLiveSupportData()).resolves.toBe(true);

    expect([...fake.tree.keys()].filter((key) => key.startsWith(SUPPORT))).toEqual([
      SUPPORT,
      `${SUPPORT}/unexpected`,
    ]);
    expect(log).toHaveBeenCalledWith('Support data could not be deleted', {
      name: 'SupportFolderUnexpectedError',
    });
  });

  it('never rejects, and logs only the error name', async () => {
    fake.tree.set(SUPPORT, bytes('a file'));
    const log = jest.spyOn(console, 'error').mockImplementation(() => undefined);

    await expect(discardLiveSupportData()).resolves.toBe(false);

    expect(log).toHaveBeenCalledWith('Support data could not be deleted', {
      name: 'SupportFolderUnexpectedError',
    });
  });

  it.each([
    ['a thrown non-error by its type', 'a string, not an error', 'string'],
    [
      'a foreign error, whose name can hold a path, only as Error',
      Object.assign(new Error('fake'), { name: '/var/secret' }),
      'Error',
    ],
  ])('logs %s', async (_kind, thrown, name) => {
    const { Paths } = jest.requireMock<{ Paths: { info: (uri: string) => unknown } }>(
      'expo-file-system',
    );
    jest.spyOn(Paths, 'info').mockImplementation(() => {
      throw thrown;
    });
    fake.tree.set(SUPPORT, 'directory');
    fake.tree.set(FOLDER, 'directory');
    fake.tree.set(ZIP, bytes('zip'));
    const log = jest.spyOn(console, 'error').mockImplementation(() => undefined);

    await expect(discardLiveSupportData()).resolves.toBe(false);

    expect(log).toHaveBeenCalledWith('Support data could not be deleted', { name });
  });

  it('logs nothing in a release build', async () => {
    const scope = globalThis as unknown as { __DEV__: boolean };
    const wasDevelopment = scope.__DEV__;
    scope.__DEV__ = false;
    try {
      fake.tree.set(SUPPORT, bytes('a file'));
      const log = jest.spyOn(console, 'error').mockImplementation(() => undefined);

      await expect(discardLiveSupportData()).resolves.toBe(false);

      expect(log).not.toHaveBeenCalled();
    } finally {
      scope.__DEV__ = wasDevelopment;
    }
  });
});

describe('discardSupportDataAtStart', () => {
  it('deletes support data left from an earlier run, deciding with the native module', () => {
    fake.tree.set(SUPPORT, 'directory');
    fake.tree.set(FOLDER, 'directory');
    fake.tree.set(`${ZIP}.partial`, bytes('cut'));

    discardSupportDataAtStart();

    expect([...fake.tree.keys()].filter((key) => key.startsWith(SUPPORT))).toEqual([]);
    expect(fake.calls).toContain('requireNativeModule StoredFileStat');
  });

  it('throws for the start cleanup run to report, and leaves an unknown entry', () => {
    fake.tree.set(SUPPORT, 'directory');
    fake.tree.set(`${SUPPORT}/unexpected`, 'directory');

    expect(() => discardSupportDataAtStart()).toThrow(SupportFolderUnexpectedError);

    expect(fake.tree.has(`${SUPPORT}/unexpected`)).toBe(true);
  });
});

describe('createExpoSupportDataFiles', () => {
  it('takes the cache directory from Paths.cache and loads FileStat on first use only', () => {
    const load = jest.fn(() => ({
      lstat: () => null,
      realpath: (path: string) => path,
      list: () => [],
      unlink: () => undefined,
      removeEmptyDirectory: () => undefined,
    }));

    const files = createExpoSupportDataFiles(load);

    expect(files.cacheDirectory).toBe('/app/Caches');
    expect(load).not.toHaveBeenCalled();
    expect(files.fileStat.lstat('/app')).toBeNull();
    expect(files.fileStat.lstat('/app')).toBeNull();
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('deletes only an empty folder', () => {
    fake.tree.set(SUPPORT, 'directory');
    fake.tree.set(FOLDER, 'directory');
    const files = createExpoSupportDataFiles();

    expect(() => files.removeEmptyDirectory(SUPPORT)).toThrow(DirectoryNotEmptyError);
    expect(fake.tree.has(FOLDER)).toBe(true);

    files.removeEmptyDirectory(FOLDER);
    expect(fake.tree.has(FOLDER)).toBe(false);
  });

  it('deletes no folder it cannot read (#333)', () => {
    fake.tree.set(SUPPORT, 'directory');
    fake.tree.set(FOLDER, 'directory');
    fake.tree.set(ZIP, bytes('zip'));
    fake.unreadable.add(FOLDER);

    expect(() => createExpoSupportDataFiles().removeEmptyDirectory(FOLDER)).toThrow(
      FileStatFailedError,
    );
    expect(() => discardSupportDataAtStart()).toThrow(FileStatFailedError);

    expect(fake.calls.filter((call) => /[.](delete|unlink) /.test(call))).toEqual([]);
    expect(fake.tree.get(ZIP)).toEqual(bytes('zip'));
  });

  it('creates a new file only where nothing is', () => {
    fake.tree.set(ZIP, bytes('old'));
    const files = createExpoSupportDataFiles();

    expect(() => files.createNew(ZIP)).toThrow();
    expect(fake.tree.get(ZIP)).toEqual(bytes('old'));
  });

  it('reports the free storage from Paths', () => {
    fake.availableDiskSpace = 42;

    expect(createExpoSupportDataFiles().availableDiskSpace()).toBe(42);
  });
});
