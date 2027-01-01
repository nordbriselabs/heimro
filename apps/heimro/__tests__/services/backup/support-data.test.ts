import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import {
  readBackupManifest,
  readBackupManifestBytes,
  STORAGE_RESERVE_BYTES,
  type DeviceId,
  type MigratedDatabase,
  type SyncDatabase,
  type SyncDeps,
  type ZipByteSource,
} from '@nordbrise/home-core';

import { i18n } from '../../../i18n';
import { BACKUP_APP } from '../../../services/backup/backup-app';
import { createDataLock, type DataLock } from '../../../services/backup/data-lock';
import { FreeStorageUnknownError } from '../../../services/backup/snapshot-files';
import type { MissingSupportData } from '../../../services/backup/support-data-gaps';
import {
  CopiesNotJudgedError,
  SupportDataSourceOutsideError,
} from '../../../services/backup/support-data-sources';
import {
  discardSupportData,
  encodeSupportDataManifest,
  removeSupportData,
  SUPPORT_DATA_FORMAT,
  SUPPORT_DATA_STATES,
  SUPPORT_FILE_BASE_NAMES,
  SUPPORT_WAL_CHECKPOINTS,
  SupportDataError,
  SupportDataUnreadableError,
  SupportFolderUnexpectedError,
  writeSupportData,
  type ReadableFile,
  type SupportDataFiles,
  type SupportDataState,
  type SupportWalCheckpoint,
  type WritableFile,
  type WriteSupportDataOptions,
} from '../../../services/backup/support-data';
import { dataAccessFor } from '../../../services/data-access/data-access';
import {
  WritesBlockedError,
  type Repositories,
} from '../../../services/data-access/guarded-repositories';
import type { EntryKind } from '../../../services/database/data-folder';
import type { FileStat } from '../../../services/files/file-stat';
import {
  createKeptPurgedFilesCounter,
  type KeptPurgedFilesCounts,
} from '../../../services/housekeeping/kept-purged-files';
import {
  createWalCheckpointMissCounter,
  type WalCheckpointMissCounts,
} from '../../../services/housekeeping/wal-checkpoint-misses';
import { createFakeFileStat, type FakeFileStat } from '../../../test-support/fake-file-stat';

const DOCUMENTS = '/app/Documents';
const CACHE = '/app/Caches';
const SUPPORT = `${CACHE}/support`;
const FILE_BASE_NAME = 'Heimro-Supportdaten-kein-Backup';
const PHOTO = 'photo/0194f3a2-7c1e-7abc-8def-0123456789ab.jpg';
const CREATED_AT = 1_798_761_600_000;
/** Stands for a path or error text that must never reach the manifest. */
const SECRET_TEXT = '/private/var/mobile/secret/photo/a.jpg';
/** The random bytes the tests hand out: 0x00, 0x01, … 0x0f. */
const RANDOM_FOLDER = '000102030405060708090a0b0c0d0e0f';
/** Synthetic IDs for the repository write the guard is asked about. */
const ENTITY_ID = '019a0000-0000-7000-8000-000000000001';
const DEVICE_ID = '019a0000-0000-7000-8000-0000000000aa' as DeviceId;
const SYNC_DEPS: SyncDeps = {
  clock: { now: () => new Date(CREATED_AT) },
  newId: () => ENTITY_ID,
};

const bytes = (text: string): Uint8Array => Uint8Array.from(text, (c) => c.charCodeAt(0));

type Node =
  | { readonly type: 'directory' }
  | { readonly type: 'file'; data: Uint8Array }
  | { readonly type: 'symlink'; readonly target: string }
  | { readonly type: 'other' };

/**
 * An in-memory file system for support data: the tree below `/`, with file contents and absolute
 * links. Below the document directory its `fileStat` is a `FakeFileStat` kept in step by the
 * `add…` helpers, so `lstat` keeps the size a file had when it was added – a test that changes
 * the data afterwards simulates a changed file. Below the cache, `fileStat.lstat` reads the tree
 * itself (never following the last link), so it sees what the writer creates. `list` and the
 * removes follow links, as expo-file-system does.
 */
interface FakeSupportFiles extends SupportDataFiles {
  readonly tree: Map<string, Node>;
  readonly stat: FakeFileStat;
  addDirectory(path: string): void;
  addFile(path: string, data: Uint8Array): void;
  addSymlink(path: string, target: string): void;
  addOther(path: string): void;
  /** Makes the entry at `path` defective: `lstat` on it throws, and so does `list` of its folder. */
  breakEntry(path: string): void;
  /** Folders `list` throws for and expo-file-system lists as empty, as on Android. */
  readonly unreadableFolders: Set<string>;
  /** Called on every `openForReading`, with how often `path` was opened before. */
  onOpen: (path: string, openedBefore: number) => void;
  writeFailsAt: number | null;
  closeFails: boolean;
  freeBytes: number | null;
  readonly calls: string[];
}

const parentOf = (path: string): string => path.slice(0, path.lastIndexOf('/')) || '/';
const nameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

function createFakeSupportFiles(): FakeSupportFiles {
  const tree = new Map<string, Node>([['/', { type: 'directory' }]]);
  const stat = createFakeFileStat();
  const opens = new Map<string, number>();
  const calls: string[] = [];
  const brokenEntries = new Set<string>();
  const unreadableFolders = new Set<string>();
  const namesIn = (path: string): string[] => {
    if (kindOf(path) !== 'directory') throw new Error('fake: not a folder');
    const folder = resolve(path);
    return [...tree.keys()].filter((key) => key !== '/' && parentOf(key) === folder).map(nameOf);
  };
  const ensureParents = (path: string): void => {
    const parent = parentOf(path);
    if (tree.has(parent)) return;
    ensureParents(parent);
    tree.set(parent, { type: 'directory' });
  };
  /** `path` with every link followed, as expo-file-system resolves it. */
  const resolve = (path: string): string => {
    let current = '';
    for (const segment of path.split('/').filter((part) => part !== '')) {
      current = `${current}/${segment}`;
      let node = tree.get(current);
      for (let hops = 0; node?.type === 'symlink' && hops < 40; hops += 1) {
        current = node.target;
        node = tree.get(current);
      }
    }
    return current === '' ? '/' : current;
  };
  const kindOf = (path: string): EntryKind => {
    const node = tree.get(resolve(path));
    if (node === undefined) return 'missing';
    return node.type === 'directory' ? 'directory' : 'file';
  };
  const cacheStat: FileStat = {
    lstat: (path) => {
      if (!path.startsWith(CACHE)) return stat.lstat(path);
      const node = tree.get(path);
      if (node === undefined) return null;
      return node.type === 'file' ? { type: 'file', size: node.data.length } : { type: node.type };
    },
    realpath: (path) => (path.startsWith(CACHE) ? path : stat.realpath(path)),
  };
  const fake: FakeSupportFiles = {
    tree,
    stat,
    calls,
    cacheDirectory: CACHE,
    fileStat: cacheStat,
    onOpen: () => undefined,
    writeFailsAt: null,
    closeFails: false,
    freeBytes: 10 * STORAGE_RESERVE_BYTES,
    addDirectory: (path) => {
      ensureParents(path);
      tree.set(path, { type: 'directory' });
      stat.addDirectory(path);
    },
    addFile: (path, data) => {
      ensureParents(path);
      tree.set(path, { type: 'file', data });
      stat.addFile(path, data.length);
    },
    addSymlink: (path, target) => {
      ensureParents(path);
      tree.set(path, { type: 'symlink', target });
      stat.addSymlink(path, target);
    },
    addOther: (path) => {
      ensureParents(path);
      tree.set(path, { type: 'other' });
      stat.addOther(path);
    },
    unreadableFolders,
    breakEntry: (path) => {
      brokenEntries.add(path);
      stat.failOn('lstat', path, new Error(`EIO ${path}`));
    },
    list: (path) => {
      const hasBrokenEntry = [...brokenEntries].some((entry) => parentOf(entry) === path);
      if (hasBrokenEntry || unreadableFolders.has(path)) throw new Error(`EIO ${path}`);
      return namesIn(path);
    },
    listPossiblyIncomplete: (path) => (unreadableFolders.has(path) ? [] : namesIn(path)),
    removeFile: (path) => {
      calls.push(`removeFile ${path}`);
      if (tree.get(resolve(path))?.type !== 'file') throw new Error('fake: not a file');
      tree.delete(resolve(path));
    },
    removeEmptyDirectory: (path) => {
      calls.push(`removeEmptyDirectory ${path}`);
      if (fake.list(path).length > 0) throw new Error('fake: not empty');
      // Like Android's `deleteRecursively`, a link to a folder deletes the folder it points to.
      tree.delete(resolve(path));
      tree.delete(path);
    },
    createDirectory: (path) => {
      calls.push(`createDirectory ${path}`);
      if (tree.has(path)) throw new Error('fake: exists');
      if (kindOf(parentOf(path)) !== 'directory') throw new Error('fake: no parent');
      tree.set(path, { type: 'directory' });
    },
    availableDiskSpace: () => fake.freeBytes,
    openForReading: (path) => {
      const openedBefore = opens.get(path) ?? 0;
      opens.set(path, openedBefore + 1);
      fake.onOpen(path, openedBefore);
      const node = tree.get(path);
      if (node?.type !== 'file') throw new Error('fake: no file');
      return readable(node.data, () => fake.closeFails);
    },
    createNew: (path) => {
      calls.push(`createNew ${path}`);
      if (tree.has(path)) throw new Error('fake: exists');
      const node: Node = { type: 'file', data: new Uint8Array() };
      tree.set(path, node);
      return writable(node, fake);
    },
    rename: (from, to) => {
      calls.push(`rename ${from} ${to}`);
      const node = tree.get(from);
      if (node === undefined || tree.has(to)) throw new Error('fake: rename');
      tree.delete(from);
      tree.set(to, node);
    },
  };
  return fake;
}

function readable(data: Uint8Array, closeFails: () => boolean): ReadableFile {
  const handle = {
    offset: 0 as number | null,
    size: data.length as number | null,
    readBytes: (length: number): Promise<Uint8Array<ArrayBuffer>> => {
      const start = handle.offset ?? 0;
      const chunk = data.slice(start, start + length);
      handle.offset = start + chunk.length;
      return Promise.resolve(chunk);
    },
    close: () => {
      if (closeFails()) throw new Error('fake: close failed');
    },
  };
  return handle as unknown as ReadableFile;
}

function writable(
  node: { data: Uint8Array },
  fake: Pick<FakeSupportFiles, 'writeFailsAt' | 'closeFails'>,
): WritableFile {
  let writes = 0;
  return {
    writeBytes: (chunk) => {
      writes += 1;
      if (writes === fake.writeFailsAt) return Promise.reject(new Error('fake: disk full'));
      const next = new Uint8Array(node.data.length + chunk.length);
      next.set(node.data);
      next.set(chunk, node.data.length);
      node.data = next;
      return Promise.resolve();
    },
    close: () => {
      if (fake.closeFails) throw new Error('fake: close failed');
    },
  };
}

let files: FakeSupportFiles;
let lock: DataLock;

/**
 * The entries cap of format v1 (home-core's `MAX_ENTRIES`, ADR-0012 §1: the database plus every
 * file), which home-core does not export. Support data is not format v1 and must pass it.
 */
const FORMAT_V1_MAX_ENTRIES = 100_000;

/**
 * `createNew` for archives with many entries: it keeps the chunks and joins them once on
 * `close`, where the fake's default copies the whole file on every write. Fails no write.
 */
function createNewJoinedOnClose(path: string): WritableFile {
  if (files.tree.has(path)) throw new Error('fake: exists');
  const node: Node = { type: 'file', data: new Uint8Array() };
  files.tree.set(path, node);
  const chunks: Uint8Array[] = [];
  return {
    writeBytes: (chunk) => {
      chunks.push(chunk.slice());
      return Promise.resolve();
    },
    close: () => {
      const data = new Uint8Array(chunks.reduce((size, chunk) => size + chunk.length, 0));
      let offset = 0;
      for (const chunk of chunks) {
        data.set(chunk, offset);
        offset += chunk.length;
      }
      node.data = data;
    },
  };
}

function options(overrides: Partial<WriteSupportDataOptions> = {}): WriteSupportDataOptions {
  return {
    documentDirectory: DOCUMENTS,
    files,
    lock,
    now: () => CREATED_AT,
    randomValues: (array) => {
      array.forEach((_, index) => {
        array[index] = index;
      });
    },
    app: BACKUP_APP,
    state: 'snapshot-damaged',
    judgeCopies: () => Promise.reject(new Error('test: only for copies-before-restore')),
    fileBaseName: FILE_BASE_NAME,
    liveDatabase: () => null,
    walCheckpointMisses: () => createWalCheckpointMissCounter().read(),
    purgeFilesKept: () => createKeptPurgedFilesCounter().read(),
    ...overrides,
  };
}

/** The ZIP's entries as the strict layout lays them out: name and data, in order. */
function entriesOf(zip: Uint8Array): { name: string; data: string }[] {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const entries: { name: string; data: string }[] = [];
  let offset = 0;
  while (view.getUint32(offset, true) === 0x04034b50) {
    const size = view.getUint32(offset + 18, true);
    const nameLength = view.getUint16(offset + 26, true);
    const extraLength = view.getUint16(offset + 28, true);
    const nameStart = offset + 30;
    const dataStart = nameStart + nameLength + extraLength;
    entries.push({
      name: String.fromCharCode(...zip.slice(nameStart, nameStart + nameLength)),
      data: String.fromCharCode(...zip.slice(dataStart, dataStart + size)),
    });
    offset = dataStart + size;
  }
  return entries;
}

function zipAt(path: string): Uint8Array {
  const node = files.tree.get(path);
  if (node?.type !== 'file') throw new Error(`no ZIP at ${path}`);
  return node.data;
}

function supportEntries(): string[] {
  return [...files.tree.keys()].filter((key) => key.startsWith(`${SUPPORT}`)).sort();
}

async function failureOf(promise: Promise<unknown>): Promise<SupportDataError> {
  const error = await promise.then(
    () => null,
    (reason: unknown) => reason,
  );
  if (!(error instanceof SupportDataError)) throw new Error('expected a SupportDataError');
  return error;
}

/** The screens' repositories over a stand-in database, guarded by `gate` as in the app. */
function repositoriesGuardedBy(gate: DataLock): Repositories {
  // A stand-in: a refused write never reaches it, an allowed one fails on it with another error.
  const database = { fake: 'database' } as unknown as MigratedDatabase;
  const access = dataAccessFor(
    { kind: 'ready', database, deviceId: DEVICE_ID, snapshotPath: null },
    {
      syncDeps: SYNC_DEPS,
      gate,
      connectionState: () => 'current',
      onRollbackFailed: () => undefined,
    },
  );
  if (access.kind !== 'ready') throw new Error('expected a ready data access');
  return access.repositories;
}

/** Whether the guard refuses a repository write right now (`WritesBlockedError`). */
function writeIsRefused(repositories: Repositories): boolean {
  try {
    repositories.property.create(ENTITY_ID, { name: 'Haus' });
    return false;
  } catch (error) {
    return error instanceof WritesBlockedError;
  }
}

beforeEach(() => {
  files = createFakeSupportFiles();
  lock = createDataLock();
  files.addDirectory(CACHE);
  files.addFile(`${DOCUMENTS}/data/home.db`, bytes('database'));
  files.addFile(`${DOCUMENTS}/data/home.db-wal`, bytes('wal'));
  files.addFile(`${DOCUMENTS}/data/files/${PHOTO}`, bytes('photo'));
});

describe('writeSupportData: what it packs (AC 1)', () => {
  it('packs home.db, home.db-wal and files/ of every data folder found, manifest first', async () => {
    files.addFile(`${DOCUMENTS}/data.previous/home.db`, bytes('previous'));
    files.addFile(`${DOCUMENTS}/data.damaged-1798761600000/files/document/a.pdf`, bytes('pdf'));
    files.addFile(`${DOCUMENTS}/data.damaged-1798761600000-unused/home.db`, bytes('unused'));
    files.addFile(`${DOCUMENTS}/data.damaged-1798761600000-unread/home.db`, bytes('unread'));
    files.addFile(`${DOCUMENTS}/restore-staging/home.db`, bytes('staged'));
    files.addFile(`${DOCUMENTS}/data.failed/home.db`, bytes('failed'));
    files.addFile(`${DOCUMENTS}/data.discard/home.db`, bytes('discard'));

    const written = await writeSupportData(options());

    expect(entriesOf(zipAt(written.path)).map(({ name }) => name)).toEqual([
      'manifest.json',
      'data/home.db',
      'data/home.db-wal',
      `data/files/${PHOTO}`,
      'data.damaged-1798761600000/files/document/a.pdf',
      'data.damaged-1798761600000-unread/home.db',
      'data.damaged-1798761600000-unused/home.db',
      'data.discard/home.db',
      'data.failed/home.db',
      'data.previous/home.db',
      'restore-staging/home.db',
    ]);
    expect(entriesOf(zipAt(written.path))[1]).toEqual({ name: 'data/home.db', data: 'database' });
    expect(written.size).toBe(zipAt(written.path).length);
  });

  it('leaves out -shm, unknown files and folders, links, other types and names outside the path rule', async () => {
    files.addFile(`${DOCUMENTS}/data/home.db-shm`, bytes('shm'));
    files.addFile(`${DOCUMENTS}/data/home.db-journal`, bytes('journal'));
    files.addFile(`${DOCUMENTS}/data/notes.txt`, bytes('notes'));
    files.addFile(`${DOCUMENTS}/data/files/photo/Upper.jpg`, bytes('upper'));
    files.addFile(`${DOCUMENTS}/data/files/photo/.hidden`, bytes('hidden'));
    files.addFile(`${DOCUMENTS}/data/files/photo/${'a'.repeat(101)}.jpg`, bytes('long'));
    files.addSymlink(`${DOCUMENTS}/data/files/photo/link.jpg`, '/etc/passwd');
    files.addSymlink(`${DOCUMENTS}/data/files/linked`, '/elsewhere');
    files.addFile('/elsewhere/secret.jpg', bytes('secret'));
    files.addOther(`${DOCUMENTS}/data/files/photo/socket`);
    files.addFile(`${DOCUMENTS}/snapshots/pre-migration-1-2-3.db`, bytes('snapshot'));
    files.addFile(`${DOCUMENTS}/backups/manual/1/Backup.zip`, bytes('backup'));
    files.addFile(`${DOCUMENTS}/data.old/home.db`, bytes('old'));
    files.addFile(`${DOCUMENTS}/data.damaged-01/home.db`, bytes('bad ms'));
    files.addFile('/elsewhere/home.db', bytes('elsewhere'));
    files.addSymlink(`${DOCUMENTS}/data.previous`, '/elsewhere');
    files.addFile(`${DOCUMENTS}/data.failed`, bytes('a file, not a folder'));

    const written = await writeSupportData(options());

    expect(entriesOf(zipAt(written.path)).map(({ name }) => name)).toEqual([
      'manifest.json',
      'data/home.db',
      'data/home.db-wal',
      `data/files/${PHOTO}`,
    ]);
    // In files/: three bad names, two links and the socket; the linked and the file data folder.
    expect(written.missing).toEqual({ databaseFiles: 0, walFiles: 0, storedFiles: 6, folders: 2 });
  });

  it('walks files/ down to the eight levels of the path rule and no further', async () => {
    const eight = 'a/b/c/d/e/f/g/h.jpg';
    files.addFile(`${DOCUMENTS}/data/files/${eight}`, bytes('eight'));
    files.addFile(`${DOCUMENTS}/data/files/a/b/c/d/e/f/g/h/i.jpg`, bytes('nine'));

    const written = await writeSupportData(options());

    const names = entriesOf(zipAt(written.path)).map(({ name }) => name);
    expect(names).toContain(`data/files/${eight}`);
    expect(names).not.toContain('data/files/a/b/c/d/e/f/g/h/i.jpg');
    // The folder `h/` at the eighth level, which is not entered.
    expect(written.missing).toEqual({ databaseFiles: 0, walFiles: 0, storedFiles: 0, folders: 1 });
  });

  it('packs a data folder without home.db or files/ with what it has', async () => {
    files.tree.delete(`${DOCUMENTS}/data/files/${PHOTO}`);
    files.tree.delete(`${DOCUMENTS}/data/files/photo`);
    files.tree.delete(`${DOCUMENTS}/data/files`);
    files.addFile(`${DOCUMENTS}/data/files`, bytes('a file named files'));
    files.addDirectory(`${DOCUMENTS}/data.previous`);

    const written = await writeSupportData(options());

    expect(entriesOf(zipAt(written.path)).map(({ name }) => name)).toEqual([
      'manifest.json',
      'data/home.db',
      'data/home.db-wal',
    ]);
  });

  it('fails rather than packing a file that resolves outside its data folder', async () => {
    const racing: FileStat = {
      lstat: (path) => files.stat.lstat(path),
      realpath: (path) =>
        path.endsWith('.jpg') ? '/elsewhere/photo.jpg' : files.stat.realpath(path),
    };
    Object.assign(files, { fileStat: racing });

    const error = await failureOf(writeSupportData(options()));

    expect(error.detail).toEqual({ code: 'support-data-failed', reason: 'error' });
    expect(supportEntries()).toEqual([]);
  });
});

describe('writeSupportData: an unexpected data folder (ADR-0051, #342)', () => {
  const COPY = 'snapshots/pre-migration-5-6-1798761600000.db';
  const OLDER_COPY = 'snapshots/pre-migration-4-5-1798000000000.db';
  const UNEXPECTED = { state: 'data-folder-unexpected' } as const;

  const packedNames = async (): Promise<readonly string[]> => {
    const { path } = await writeSupportData(options(UNEXPECTED));
    return entriesOf(zipAt(path)).map(({ name }) => name);
  };

  /** Removes `data/`, as if it was lost; `snapshots/` is what stays. */
  function loseData(): void {
    for (const path of [...files.tree.keys()]) {
      if (path.startsWith(`${DOCUMENTS}/data`)) files.tree.delete(path);
    }
    files.stat.remove(`${DOCUMENTS}/data`);
  }

  it('packs the copies before migrations, also when they are all that is left', async () => {
    loseData();
    files.addFile(`${DOCUMENTS}/${COPY}`, bytes('copy'));
    files.addFile(`${DOCUMENTS}/${OLDER_COPY}`, bytes('older'));
    // Nothing the start finished: a half-written copy, a side file, a name of its own.
    files.addFile(`${DOCUMENTS}/${COPY}.partial`, bytes('half'));
    files.addFile(`${DOCUMENTS}/${COPY}-journal`, bytes('journal'));
    files.addFile(`${DOCUMENTS}/snapshots/notes.txt`, bytes('notes'));

    const written = await writeSupportData(options(UNEXPECTED));

    expect(entriesOf(zipAt(written.path)).slice(1)).toEqual([
      { name: OLDER_COPY, data: 'older' },
      { name: COPY, data: 'copy' },
    ]);
    expect(written.missing).toEqual({ databaseFiles: 0, walFiles: 0, storedFiles: 0, folders: 0 });
  });

  it('packs them after the data folders that are there', async () => {
    files.addFile(`${DOCUMENTS}/${COPY}`, bytes('copy'));

    expect(await packedNames()).toEqual([
      'manifest.json',
      'data/home.db',
      'data/home.db-wal',
      `data/files/${PHOTO}`,
      COPY,
    ]);
  });

  it('counts a copy it cannot pack as a database file, and still packs the others', async () => {
    files.addFile(`${DOCUMENTS}/${COPY}`, bytes('copy'));
    files.addSymlink(`${DOCUMENTS}/${OLDER_COPY}`, '/elsewhere/home.db');
    const damaged = 'snapshots/pre-migration-3-4-1797000000000.db';
    files.addFile(`${DOCUMENTS}/${damaged}`, bytes('shorter than reported'));
    files.tree.set(`${DOCUMENTS}/${damaged}`, { type: 'file', data: bytes('short') });

    const written = await writeSupportData(options(UNEXPECTED));

    const names = entriesOf(zipAt(written.path)).map(({ name }) => name);
    expect(names.filter((name) => name.startsWith('snapshots/'))).toEqual([COPY]);
    expect(written.missing).toEqual({ databaseFiles: 2, walFiles: 0, storedFiles: 0, folders: 0 });
  });

  it('packs what the second listing gives of a folder the native one fails for', async () => {
    files.addFile(`${DOCUMENTS}/${COPY}`, bytes('copy'));
    files.addFile(`${DOCUMENTS}/${OLDER_COPY}`, bytes('older'));
    files.breakEntry(`${DOCUMENTS}/${OLDER_COPY}`);

    const written = await writeSupportData(options(UNEXPECTED));

    expect(entriesOf(zipAt(written.path)).map(({ name }) => name)).toContain(COPY);
    expect(written.missing).toEqual({ databaseFiles: 1, walFiles: 0, storedFiles: 0, folders: 1 });
  });

  it('follows no link at snapshots/ and counts it', async () => {
    files.addFile(`/elsewhere/${COPY.slice('snapshots/'.length)}`, bytes('elsewhere'));
    files.addSymlink(`${DOCUMENTS}/snapshots`, '/elsewhere');

    const written = await writeSupportData(options(UNEXPECTED));

    expect(entriesOf(zipAt(written.path)).map(({ name }) => name)).not.toContain(COPY);
    expect(written.missing.folders).toBe(1);
  });

  it('says that nothing was found instead of writing a ZIP with the manifest alone', async () => {
    loseData();
    files.addDirectory(`${DOCUMENTS}/snapshots`);

    const error = await failureOf(writeSupportData(options(UNEXPECTED)));

    expect(error.detail).toEqual({ code: 'support-data-failed', reason: 'nothing-found' });
    expect(supportEntries()).toEqual([]);
  });
});

describe('writeSupportData: only the copies from before a restore (ADR-0061 §3, #734)', () => {
  const nameAt = (takenAt: number): string => `pre-migration-5-6-${takenAt}.db`;
  const pathAt = (takenAt: number): string => `${DOCUMENTS}/snapshots/${nameAt(takenAt)}`;
  const NOTHING_MISSING = { databaseFiles: 0, walFiles: 0, storedFiles: 0, folders: 0 };
  const FAILED = { code: 'support-data-failed', reason: 'error' };

  /** A `judgeCopies` that finds the copies taken at `times` and `unclear` others. */
  const judging =
    (times: readonly number[], unclear = 0): WriteSupportDataOptions['judgeCopies'] =>
    () =>
      Promise.resolve({
        status: 'judged',
        copies: times.map((takenAt) => ({
          name: nameAt(takenAt),
          takenAt,
          sizeInBytes: 1,
          modifiedAt: null,
        })),
        unclear,
      });

  const write = (judgeCopies: WriteSupportDataOptions['judgeCopies']) =>
    writeSupportData(options({ state: 'copies-before-restore', judgeCopies }));

  beforeEach(() => {
    files.addFile(`${DOCUMENTS}/data.damaged-7/home.db`, bytes('set aside'));
    files.addFile(pathAt(1), bytes('old one'));
    files.addFile(pathAt(2), bytes('old two'));
    files.addFile(pathAt(3), bytes('of the app'));
    files.addFile(`${pathAt(4)}.partial`, bytes('half'));
  });

  it('packs the manifest and these copies, and nothing else', async () => {
    const written = await write(judging([2, 1]));

    expect(entriesOf(zipAt(written.path)).slice(1)).toEqual([
      { name: `snapshots/${nameAt(1)}`, data: 'old one' },
      { name: `snapshots/${nameAt(2)}`, data: 'old two' },
    ]);
    expect(manifestAt(written.path)).toMatchObject({
      format: SUPPORT_DATA_FORMAT,
      format_version: 1,
      state: 'copies-before-restore',
      missing: { database_files: 0, wal_files: 0, stored_files: 0, folders: 0 },
    });
    expect(written.missing).toEqual(NOTHING_MISSING);
  });

  it('asks once, under the lock with writes blocked, and only for finished copies', async () => {
    const judgeCopies = jest.fn((names: readonly string[]) => {
      expect(lock.writesBlocked()).toBe(true);
      return judging([1])(names);
    });

    await write(judgeCopies);

    expect(judgeCopies.mock.calls).toEqual([[[nameAt(1), nameAt(2), nameAt(3)]]]);
  });

  it('counts a copy that is not clear, one that cannot be read and one that is no regular file', async () => {
    files.addSymlink(pathAt(5), pathAt(1));
    files.addDirectory(pathAt(6));
    files.onOpen = (path) => {
      if (path === pathAt(2)) throw new Error(`EIO ${path}`);
    };

    const written = await write(judging([2, 1], 1));

    expect(entriesOf(zipAt(written.path)).slice(1)).toEqual([
      { name: `snapshots/${nameAt(1)}`, data: 'old one' },
    ]);
    expect(written.missing).toEqual({ ...NOTHING_MISSING, databaseFiles: 4 });
  });

  it('packs what the second listing gives if snapshots/ cannot be listed, and counts the folder', async () => {
    files.breakEntry(pathAt(2));

    const written = await write(judging([1]));

    expect(entriesOf(zipAt(written.path)).map(({ name }) => name)).toEqual([
      'manifest.json',
      `snapshots/${nameAt(1)}`,
    ]);
    expect(written.missing).toEqual({ ...NOTHING_MISSING, databaseFiles: 1, folders: 1 });
  });

  it('finds nothing if every copy is left out on purpose', async () => {
    const error = await failureOf(write(judging([])));

    expect(error.detail).toEqual({ code: 'support-data-failed', reason: 'nothing-found' });
    expect(supportEntries()).toEqual([]);
  });

  it('finds nothing if there can be no such copy, whatever else is in snapshots/', async () => {
    files.addSymlink(pathAt(5), pathAt(1));

    const error = await failureOf(write(() => Promise.resolve({ status: 'none' })));

    expect(error.detail).toEqual({ code: 'support-data-failed', reason: 'nothing-found' });
  });

  it.each<[string, WriteSupportDataOptions['judgeCopies'], () => void]>([
    ['a copy is not clear', judging([], 1), () => undefined],
    [
      'snapshots/ cannot be read',
      judging([]),
      () => files.unreadableFolders.add(`${DOCUMENTS}/snapshots`),
    ],
    [
      'the only copy cannot be read',
      judging([1]),
      () => {
        files.onOpen = () => {
          throw new Error('EIO');
        };
      },
    ],
  ])('fails without a ZIP if nothing can be packed and %s', async (_label, judgeCopies, change) => {
    change();

    const error = await failureOf(write(judgeCopies));

    expect(error.detail).toEqual(FAILED);
    expect(error.cause).toBeInstanceOf(SupportDataUnreadableError);
    expect(supportEntries()).toEqual([]);
  });

  it('fails, and never says "nothing found", if the copies could not be judged', async () => {
    const error = await failureOf(write(() => Promise.resolve({ status: 'unknown' })));

    expect(error.detail).toEqual(FAILED);
    expect(error.cause).toBeInstanceOf(CopiesNotJudgedError);
    expect(supportEntries()).toEqual([]);
  });

  it('checks the space for the copies alone, before it writes', async () => {
    const { size } = await write(judging([1]));
    files.freeBytes = size + STORAGE_RESERVE_BYTES - 1;

    const error = await failureOf(write(judging([1])));

    expect(error.detail).toMatchObject({
      code: 'insufficient-storage',
      bytesNeeded: size + STORAGE_RESERVE_BYTES,
    });
    expect(supportEntries()).toEqual([]);
  });
});

describe('writeSupportData: a data folder swapped for a link while it is found (#342)', () => {
  it.each(['data', 'snapshots'])('ends rather than taking the target of %s/', async (folder) => {
    files.addFile(`${DOCUMENTS}/snapshots/pre-migration-5-6-1.db`, bytes('copy'));
    // `lstat` still saw the folder; `realpath` already follows the link that replaced it.
    const swapped = `${DOCUMENTS}/${folder}`;
    const realpath = (path: string): string =>
      path === swapped || path.startsWith(`${swapped}/`)
        ? path.replace(swapped, '/elsewhere')
        : files.stat.realpath(path);
    Object.assign(files, { fileStat: { lstat: files.fileStat.lstat, realpath } });

    const error = await failureOf(writeSupportData(options({ state: 'data-folder-unexpected' })));

    expect(error.cause).toBeInstanceOf(SupportDataSourceOutsideError);
    expect(supportEntries()).toEqual([]);
  });
});

describe('writeSupportData: what cannot be read (ADR-0050, #339)', () => {
  const OTHER_PHOTO = 'photo/0194f3a2-7c1e-7abc-8def-0123456789ac.jpg';
  const EVERYTHING = ['data/home.db', 'data/home.db-wal', `data/files/${PHOTO}`];

  /** Writes support data; returns the packed names and what the manifest and the result report. */
  async function packed() {
    const written = await writeSupportData(options());
    const { missing } = manifestAt(written.path);
    expect(missing).toEqual({
      database_files: written.missing.databaseFiles,
      wal_files: written.missing.walFiles,
      stored_files: written.missing.storedFiles,
      folders: written.missing.folders,
    });
    expect(written.size).toBe(zipAt(written.path).length);
    const names = entriesOf(zipAt(written.path)).map(({ name }) => name);
    expect(names[0]).toBe('manifest.json');
    return { names: names.slice(1), missing: written.missing };
  }

  it('reports nothing missing when everything can be read', async () => {
    const { names, missing } = await packed();

    expect(names).toEqual(EVERYTHING);
    expect(missing).toEqual({ databaseFiles: 0, walFiles: 0, storedFiles: 0, folders: 0 });
  });

  it('packs the other files of a folder with one defective entry', async () => {
    files.addFile(`${DOCUMENTS}/data/files/${OTHER_PHOTO}`, bytes('broken'));
    files.breakEntry(`${DOCUMENTS}/data/files/${OTHER_PHOTO}`);

    const { names, missing } = await packed();

    expect(names).toEqual(EVERYTHING);
    // The entry, and the folder: the second listing cannot prove that it is complete.
    expect(missing).toEqual({ databaseFiles: 0, walFiles: 0, storedFiles: 1, folders: 1 });
  });

  it('packs the rest when a folder below files/ cannot be listed at all', async () => {
    files.addFile(`${DOCUMENTS}/data/files/document/a.pdf`, bytes('pdf'));
    files.unreadableFolders.add(`${DOCUMENTS}/data/files/document`);

    const { names, missing } = await packed();

    expect(names).toEqual(EVERYTHING);
    expect(missing).toEqual({ databaseFiles: 0, walFiles: 0, storedFiles: 0, folders: 1 });
  });

  it('packs the rest when the second listing throws too', async () => {
    files.unreadableFolders.add(`${DOCUMENTS}/data/files`);
    files.listPossiblyIncomplete = () => {
      throw new Error('EIO');
    };

    const { names, missing } = await packed();

    expect(names).toEqual(['data/home.db', 'data/home.db-wal']);
    expect(missing).toEqual({ databaseFiles: 0, walFiles: 0, storedFiles: 0, folders: 1 });
  });

  it('packs home.db when the document directory cannot be listed', async () => {
    files.addFile(`${DOCUMENTS}/data.previous/home.db`, bytes('previous'));
    files.unreadableFolders.add(DOCUMENTS);

    const { names, missing } = await packed();

    expect(names).toEqual([...EVERYTHING, 'data.previous/home.db']);
    expect(missing).toEqual({ databaseFiles: 0, walFiles: 0, storedFiles: 0, folders: 1 });
  });

  it('finds data.damaged-<ms>/ next to a defective entry, and packs no folder twice', async () => {
    files.addFile(`${DOCUMENTS}/data.damaged-5/home.db`, bytes('damaged'));
    files.addFile(`${DOCUMENTS}/broken`, bytes('broken'));
    files.breakEntry(`${DOCUMENTS}/broken`);

    const { names, missing } = await packed();

    expect(names).toEqual([...EVERYTHING, 'data.damaged-5/home.db']);
    expect(missing).toEqual({ databaseFiles: 0, walFiles: 0, storedFiles: 0, folders: 1 });
  });

  it.each(['lstat', 'realpath'] as const)(
    'packs the other data folders when %s fails for one',
    async (operation) => {
      files.addFile(`${DOCUMENTS}/data.previous/home.db`, bytes('previous'));
      files.stat.failOn(operation, `${DOCUMENTS}/data.previous`, new Error('EIO'));

      const { names, missing } = await packed();

      expect(names).toEqual(EVERYTHING);
      expect(missing).toEqual({ databaseFiles: 0, walFiles: 0, storedFiles: 0, folders: 1 });
    },
  );

  it('counts home.db-wal that cannot be examined and a home.db that is a link', async () => {
    files.stat.failOn('lstat', `${DOCUMENTS}/data/home.db-wal`, new Error('EIO'));
    files.addSymlink(`${DOCUMENTS}/data.failed/home.db`, '/elsewhere/home.db');

    const { names, missing } = await packed();

    expect(names).toEqual(['data/home.db', `data/files/${PHOTO}`]);
    expect(missing).toEqual({ databaseFiles: 1, walFiles: 1, storedFiles: 0, folders: 0 });
  });

  it('counts a file whose real path cannot be read and one that is listed but not there', async () => {
    files.stat.failOn('realpath', `${DOCUMENTS}/data/files/${PHOTO}`, new Error('EIO'));
    files.addFile(`${DOCUMENTS}/data/files/${OTHER_PHOTO}`, bytes('gone'));
    files.stat.remove(`${DOCUMENTS}/data/files/${OTHER_PHOTO}`);

    const { names, missing } = await packed();

    expect(names).toEqual(['data/home.db', 'data/home.db-wal']);
    expect(missing).toEqual({ databaseFiles: 0, walFiles: 0, storedFiles: 2, folders: 0 });
  });

  it.each([
    [
      'a stored file',
      `${DOCUMENTS}/data/files/${PHOTO}`,
      { databaseFiles: 0, walFiles: 0, storedFiles: 1 },
    ],
    ['home.db', `${DOCUMENTS}/data/home.db`, { databaseFiles: 1, walFiles: 0, storedFiles: 0 }],
    [
      'home.db-wal',
      `${DOCUMENTS}/data/home.db-wal`,
      { databaseFiles: 0, walFiles: 1, storedFiles: 0 },
    ],
  ])('leaves out %s whose content cannot be read', async (_case, path, counts) => {
    files.onOpen = (opened) => {
      if (opened === path) throw new Error(`EIO ${path}`);
    };

    const { names, missing } = await packed();

    expect(names).toEqual(EVERYTHING.filter((name) => `${DOCUMENTS}/${name}` !== path));
    expect(missing).toEqual({ ...counts, folders: 0 });
  });

  it('leaves out a stored file whose size is not the one lstat reported', async () => {
    const node = files.tree.get(`${DOCUMENTS}/data/files/${PHOTO}`);
    if (node?.type !== 'file') throw new Error('setup');
    node.data = bytes('cut');

    const { names, missing } = await packed();

    expect(names).toEqual(['data/home.db', 'data/home.db-wal']);
    expect(missing).toEqual({ databaseFiles: 0, walFiles: 0, storedFiles: 1, folders: 0 });
  });

  it.each([-1, 0.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1])(
    'leaves out only the stored file whose reported size is %p',
    async (size) => {
      files.stat.addFile(`${DOCUMENTS}/data/files/${PHOTO}`, size);

      const { names, missing } = await packed();

      expect(names).toEqual(['data/home.db', 'data/home.db-wal']);
      expect(missing).toEqual({ databaseFiles: 0, walFiles: 0, storedFiles: 1, folders: 0 });
    },
  );

  it('reports too little storage for a valid but huge size, before reading any file', async () => {
    files.stat.addFile(`${DOCUMENTS}/data/files/${PHOTO}`, 2 ** 50);
    const opened: string[] = [];
    files.onOpen = (path) => {
      opened.push(path);
    };

    const error = await failureOf(writeSupportData(options()));

    expect(error.detail.code).toBe('insufficient-storage');
    expect(opened).toEqual([]);
  });

  it('fails when not one file can be read, rather than sharing an empty ZIP', async () => {
    files.onOpen = () => {
      throw new Error('EIO');
    };

    const error = await failureOf(writeSupportData(options()));

    expect(error.detail).toEqual({ code: 'support-data-failed', reason: 'error' });
    expect(error.cause).toBeInstanceOf(SupportDataUnreadableError);
    expect(supportEntries()).toEqual([]);
  });

  it('fails when a stored file can be read for its checksum but not for the ZIP', async () => {
    files.onOpen = (opened, openedBefore) => {
      if (opened.endsWith('.jpg') && openedBefore === 1) throw new Error('EIO');
    };

    const error = await failureOf(writeSupportData(options()));

    expect(error.detail).toEqual({ code: 'support-data-failed', reason: 'error' });
    expect(supportEntries()).toEqual([]);
  });

  it('writes no path or error text of a defective entry into the manifest', async () => {
    files.addFile(`${DOCUMENTS}/data/files/${OTHER_PHOTO}`, bytes('broken'));
    files.breakEntry(`${DOCUMENTS}/data/files/${OTHER_PHOTO}`);

    const written = await writeSupportData(options());

    const manifest = entriesOf(zipAt(written.path))[0]?.data ?? '';
    expect(manifest).toContain(
      '"missing":{"database_files":0,"wal_files":0,"stored_files":1,"folders":1}',
    );
    expect(manifest).not.toContain('EIO');
    expect(manifest).not.toContain('photo');
  });
});

describe('writeSupportData: the manifest (AC 2)', () => {
  it('holds format, format_version, app, created_at and the state, and no entry list', async () => {
    const written = await writeSupportData(options());

    const manifest = entriesOf(zipAt(written.path))[0];
    expect(manifest?.name).toBe('manifest.json');
    expect(JSON.parse(manifest?.data ?? '')).toEqual({
      format: 'nordbrise-home-support-data',
      format_version: 1,
      app: { id: 'de.nordbriselabs.wallory', version: BACKUP_APP.version },
      created_at: CREATED_AT,
      state: 'snapshot-damaged',
      wal_checkpoint: 'no-connection',
      wal_checkpoint_misses: {
        blocked: { count: 0, last_at: null },
        'not-wal': { count: 0, last_at: null },
        failed: { count: 0, last_at: null },
      },
      purge_files_kept: { manual: 0, automatic: 0, pending: 0 },
      missing: { database_files: 0, wal_files: 0, stored_files: 0, folders: 0 },
    });
  });

  it('writes the files the purges of this session left (#167)', async () => {
    const counter = createKeptPurgedFilesCounter();
    counter.recordManual(2);
    counter.recordAutomatic(3);
    counter.takePending();
    counter.recordAutomatic(1);

    const written = await writeSupportData(options({ purgeFilesKept: () => counter.read() }));

    expect(manifestAt(written.path)).toMatchObject({
      purge_files_kept: { manual: 2, automatic: 4, pending: 1 },
    });
    // Reading it for the support data never resets the note.
    expect(counter.read().pending).toBe(1);
  });

  it('is written for backup-too-large even when the data folder is over the entries cap of format v1', async () => {
    // One file more than the cap allows next to the database (ADR-0019 §4).
    for (let index = 0; index < FORMAT_V1_MAX_ENTRIES; index += 1) {
      files.addFile(`${DOCUMENTS}/data/files/photo/${index}.jpg`, bytes('p'));
    }

    const written = await writeSupportData(
      options({
        files: { ...files, createNew: createNewJoinedOnClose },
        state: 'backup-too-large',
      }),
    );

    const zip = zipAt(written.path);
    const entries = entriesOf(zip);
    // The manifest, home.db, home.db-wal, PHOTO and the photos added here.
    expect(entries).toHaveLength(FORMAT_V1_MAX_ENTRIES + 4);
    expect(entries.at(-1)).toEqual({
      name: `data/files/photo/${FORMAT_V1_MAX_ENTRIES - 1}.jpg`,
      data: 'p',
    });
    expect(JSON.parse(entries[0]?.data ?? '')).toMatchObject({ state: 'backup-too-large' });
    expect(written.size).toBe(zip.length);
  }, 120_000);

  it('is rejected by the restore (R1) as backup-not-recognized', async () => {
    const zip = zipAt((await writeSupportData(options())).path);
    const source: ZipByteSource = {
      size: zip.length,
      read: (offset, length) => Promise.resolve(zip.slice(offset, offset + length)),
    };

    const manifestBytes = await readBackupManifestBytes(source);
    if (!manifestBytes.ok) throw new Error('the container part of R1 must read the manifest');

    expect(readBackupManifest(manifestBytes.value, { fileSize: zip.length })).toEqual({
      ok: false,
      error: { code: 'backup-not-recognized' },
    });
  });
});

/**
 * The parts of Node's `child_process`, `fs`, `os` and `path` the `unzip -t` test uses. Typed here
 * because the app's `tsconfig.json` has no Node types (the app runs on Hermes); Jest runs on Node.
 */
interface NodeTools {
  readonly childProcess: {
    spawnSync(
      command: string,
      args: readonly string[],
      options: { readonly encoding: 'utf8' },
    ): { readonly status: number | null; readonly stdout: string; readonly error?: Error };
  };
  readonly fs: {
    mkdtempSync(prefix: string): string;
    writeFileSync(path: string, data: Uint8Array): void;
    rmSync(path: string, options: { readonly recursive: true; readonly force: true }): void;
  };
  readonly os: { tmpdir(): string };
  readonly path: { join(...segments: string[]): string };
}

const node: NodeTools = {
  childProcess: jest.requireActual<NodeTools['childProcess']>('child_process'),
  fs: jest.requireActual<NodeTools['fs']>('fs'),
  os: jest.requireActual<NodeTools['os']>('os'),
  path: jest.requireActual<NodeTools['path']>('path'),
};

/**
 * Runs Info-ZIP `unzip` on `zip`. Required, not optional: CI (ubuntu-latest) has it, and a machine
 * without it fails here with a message naming the tool instead of passing silently.
 */
function runUnzip(zip: Uint8Array, args: readonly string[]): string {
  const directory = node.fs.mkdtempSync(node.path.join(node.os.tmpdir(), 'wallory-support-'));
  try {
    const zipPath = node.path.join(directory, 'support.zip');
    node.fs.writeFileSync(zipPath, zip);
    const result = node.childProcess.spawnSync('unzip', [...args, zipPath], { encoding: 'utf8' });
    if (result.error !== undefined) {
      throw new Error(`unzip could not run – is Info-ZIP unzip installed? ${result.error.message}`);
    }
    if (result.status !== 0) throw new Error(`unzip failed (${result.status}): ${result.stdout}`);
    return result.stdout;
  } finally {
    node.fs.rmSync(directory, { recursive: true, force: true });
  }
}

describe('writeSupportData: standard tools read it (AC 5)', () => {
  it('passes unzip -t, with every entry and its CRC-32', async () => {
    files.addFile(`${DOCUMENTS}/data.previous/home.db`, bytes('previous'));
    files.addFile(`${DOCUMENTS}/data/files/document/empty.pdf`, new Uint8Array());
    files.addFile(`${DOCUMENTS}/data/files/photo/a/b/c/d/e/f/deep.jpg`, bytes('PK\x03\x04 deep'));
    const zip = zipAt((await writeSupportData(options())).path);

    const output = runUnzip(zip, ['-t']);

    expect(output).toContain('No errors detected');
    expect(runUnzip(zip, ['-Z1']).trim().split('\n')).toEqual([
      'manifest.json',
      'data/home.db',
      'data/home.db-wal',
      'data/files/document/empty.pdf',
      `data/files/${PHOTO}`,
      'data/files/photo/a/b/c/d/e/f/deep.jpg',
      'data.previous/home.db',
    ]);
  });
});

describe('encodeSupportDataManifest', () => {
  const input = {
    app: BACKUP_APP,
    createdAt: CREATED_AT,
    state: 'restore-recovery-failed' as SupportDataState,
    walCheckpoint: 'truncated' as SupportWalCheckpoint,
    walCheckpointMisses: createWalCheckpointMissCounter().read(),
    purgeFilesKept: createKeptPurgedFilesCounter().read(),
    missing: { databaseFiles: 0, walFiles: 0, storedFiles: 0, folders: 0 } as MissingSupportData,
  };

  it('writes only the four counts of what is missing (ADR-0050)', () => {
    const missing = {
      databaseFiles: 1,
      walFiles: 4,
      storedFiles: 2,
      folders: 3,
      path: SECRET_TEXT,
    } as MissingSupportData;

    const text = String.fromCharCode(...encodeSupportDataManifest({ ...input, missing }));

    expect(text).not.toContain(SECRET_TEXT);
    expect(JSON.parse(text).missing).toEqual({
      database_files: 1,
      wal_files: 4,
      stored_files: 2,
      folders: 3,
    });
  });

  it.each([
    ['a negative count', { databaseFiles: -1 }],
    ['a fractional count', { storedFiles: 0.5 }],
    ['a missing count', { folders: undefined }],
  ])('refuses what is missing with %s', (_label, change) => {
    const missing = { ...input.missing, ...change } as MissingSupportData;

    expect(() => encodeSupportDataManifest({ ...input, missing })).toThrow(RangeError);
  });

  it('writes only the three counts of the files the purges left', () => {
    const kept = {
      manual: 1,
      automatic: 2,
      pending: 0,
      path: SECRET_TEXT,
    } as unknown as KeptPurgedFilesCounts;

    const text = String.fromCharCode(
      ...encodeSupportDataManifest({ ...input, purgeFilesKept: kept }),
    );

    expect(text).not.toContain(SECRET_TEXT);
    expect(JSON.parse(text).purge_files_kept).toEqual({ manual: 1, automatic: 2, pending: 0 });
  });

  it.each([
    ['a negative count', { manual: -1 }],
    ['a fractional count', { automatic: 0.5 }],
    ['a count as text', { pending: '1' }],
    ['a missing count', { pending: undefined }],
  ])('refuses kept files with %s', (_label, change) => {
    const kept = {
      ...createKeptPurgedFilesCounter().read(),
      ...change,
    } as unknown as KeptPurgedFilesCounts;

    expect(() => encodeSupportDataManifest({ ...input, purgeFilesKept: kept })).toThrow(RangeError);
  });

  it('writes the checkpoint misses per outcome: counts and times only', () => {
    const counter = createWalCheckpointMissCounter();
    counter.record('blocked', CREATED_AT - 10);
    counter.record('failed', CREATED_AT - 20);
    counter.record('failed', CREATED_AT - 5);
    const text = String.fromCharCode(
      ...encodeSupportDataManifest({ ...input, walCheckpointMisses: counter.read() }),
    );

    expect(JSON.parse(text)).toMatchObject({
      wal_checkpoint_misses: {
        blocked: { count: 1, last_at: CREATED_AT - 10 },
        'not-wal': { count: 0, last_at: null },
        failed: { count: 2, last_at: CREATED_AT - 5 },
      },
    });
  });

  it('writes only the known outcomes and fields of the misses', () => {
    const misses = {
      ...createWalCheckpointMissCounter().read(),
      path: { count: 1, lastAt: 1, note: SECRET_TEXT },
      blocked: { count: 1, lastAt: 2, note: SECRET_TEXT },
    } as unknown as WalCheckpointMissCounts;

    const text = String.fromCharCode(
      ...encodeSupportDataManifest({ ...input, walCheckpointMisses: misses }),
    );

    expect(text).not.toContain(SECRET_TEXT);
    expect(Object.keys(JSON.parse(text).wal_checkpoint_misses)).toEqual([
      'blocked',
      'not-wal',
      'failed',
    ]);
  });

  it.each([
    ['a missing outcome', { blocked: undefined }],
    ['a negative count', { failed: { count: -1, lastAt: null } }],
    ['a fractional count', { failed: { count: 0.5, lastAt: null } }],
    ['a count as text', { failed: { count: '1', lastAt: null } }],
    ['a negative time', { 'not-wal': { count: 1, lastAt: -1 } }],
    ['a time that is no integer', { 'not-wal': { count: 1, lastAt: Number.NaN } }],
  ])('refuses misses with %s', (_label, change) => {
    const misses = {
      ...createWalCheckpointMissCounter().read(),
      ...change,
    } as unknown as WalCheckpointMissCounts;

    expect(() => encodeSupportDataManifest({ ...input, walCheckpointMisses: misses })).toThrow(
      RangeError,
    );
  });

  it.each(SUPPORT_WAL_CHECKPOINTS)('writes the checkpoint outcome %s', (walCheckpoint) => {
    const text = String.fromCharCode(...encodeSupportDataManifest({ ...input, walCheckpoint }));
    expect(JSON.parse(text)).toMatchObject({ wal_checkpoint: walCheckpoint });
  });

  it('knows exactly the five checkpoint codes of ADR-0028 §2', () => {
    expect([...SUPPORT_WAL_CHECKPOINTS].sort()).toEqual([
      'blocked',
      'failed',
      'no-connection',
      'not-wal',
      'truncated',
    ]);
  });

  it.each(SUPPORT_DATA_STATES)('accepts the dead end %s', (state) => {
    const text = String.fromCharCode(...encodeSupportDataManifest({ ...input, state }));
    expect(JSON.parse(text)).toMatchObject({ state });
  });

  it('knows exactly the dead ends of ADR-0019 §2, ADR-0030 §5 and ADR-0051, and the state of ADR-0061 §3', () => {
    expect([...SUPPORT_DATA_STATES].sort()).toEqual([
      'archive-failed',
      'backup-too-large',
      'copies-before-restore',
      'data-folder-unexpected',
      'restore-check-failed',
      'restore-recovery-failed',
      'restore-staging-failed',
      'snapshot-damaged',
      'snapshot-failed',
    ]);
  });

  it('encodes ASCII JSON with the support data format', () => {
    const text = String.fromCharCode(...encodeSupportDataManifest(input));
    expect(JSON.parse(text)).toMatchObject({ format: SUPPORT_DATA_FORMAT, format_version: 1 });
  });

  it.each([
    ['a negative created_at', { createdAt: -1 }],
    ['a fractional created_at', { createdAt: 1.5 }],
    // The casts stand for a caller that bypasses the type; the runtime check must still hold.
    ['a state outside ADR-0012 §9', { state: 'backup-failed' as SupportDataState }],
    ['an empty state', { state: '' as SupportDataState }],
    ['a checkpoint code outside ADR-0028 §2', { walCheckpoint: 'busy' as SupportWalCheckpoint }],
    ['a non-ASCII app id', { app: { id: 'wällory', version: '1.0.0' } }],
    ['an app version with a space', { app: { id: 'a', version: '1.0 (42)' } }],
  ])('refuses %s', (_label, change) => {
    expect(() => encodeSupportDataManifest({ ...input, ...change })).toThrow(RangeError);
  });
});

/** The row `PRAGMA wal_checkpoint(TRUNCATE)` answers with on a live database in WAL mode. */
const TRUNCATED_ROW = { busy: 0, log: 3, checkpointed: 3 };

/**
 * A stand-in for the live connection: `all` records the call in `files.calls` and runs `answer`,
 * which returns the pragma's rows or throws. Only `checkpointWal` touches it.
 */
function liveDatabaseAnswering(answer: () => unknown): SyncDatabase {
  return {
    all: () => {
      files.calls.push('checkpoint');
      return answer();
    },
  } as unknown as SyncDatabase;
}

/** The manifest of the support data at `path`, parsed. */
function manifestAt(path: string): Record<string, unknown> {
  return JSON.parse(entriesOf(zipAt(path))[0]?.data ?? '') as Record<string, unknown>;
}

describe('writeSupportData: the WAL checkpoint (ADR-0028 §2)', () => {
  it('checkpoints the live connection once, with writes blocked, before the first file is read', async () => {
    let writesBlockedAtCheckpoint = false;
    const database = liveDatabaseAnswering(() => {
      writesBlockedAtCheckpoint = lock.writesBlocked();
      return [TRUNCATED_ROW];
    });
    files.onOpen = (path) => {
      files.calls.push(`open ${path}`);
    };

    const written = await writeSupportData(options({ liveDatabase: () => database }));

    const checkpoint = files.calls.indexOf('checkpoint');
    const firstOpen = files.calls.findIndex((call) => call.startsWith('open '));
    expect(checkpoint).toBeGreaterThanOrEqual(0);
    expect(firstOpen).toBeGreaterThan(checkpoint);
    expect(files.calls.filter((call) => call === 'checkpoint')).toHaveLength(1);
    expect(writesBlockedAtCheckpoint).toBe(true);
    expect(manifestAt(written.path)).toMatchObject({ wal_checkpoint: 'truncated' });
  });

  it('writes the session counts of missed checkpoints, read after its own checkpoint', async () => {
    const counter = createWalCheckpointMissCounter();
    counter.record('blocked', CREATED_AT - 1);
    const database = liveDatabaseAnswering(() => [TRUNCATED_ROW]);
    const walCheckpointMisses = jest.fn(() => {
      files.calls.push('misses');
      return counter.read();
    });

    const written = await writeSupportData(
      options({ liveDatabase: () => database, walCheckpointMisses }),
    );

    expect(walCheckpointMisses).toHaveBeenCalledTimes(1);
    expect(files.calls.indexOf('misses')).toBeGreaterThan(files.calls.indexOf('checkpoint'));
    expect(manifestAt(written.path)).toMatchObject({
      wal_checkpoint: 'truncated',
      wal_checkpoint_misses: {
        blocked: { count: 1, last_at: CREATED_AT - 1 },
        'not-wal': { count: 0, last_at: null },
        failed: { count: 0, last_at: null },
      },
    });
  });

  it('finds the files after the checkpoint, so a truncated -wal is packed empty', async () => {
    const database = liveDatabaseAnswering(() => {
      files.addFile(`${DOCUMENTS}/data/home.db`, bytes('database with the log'));
      files.addFile(`${DOCUMENTS}/data/home.db-wal`, new Uint8Array());
      return [TRUNCATED_ROW];
    });

    const written = await writeSupportData(options({ liveDatabase: () => database }));

    const entries = entriesOf(zipAt(written.path));
    expect(entries[1]).toEqual({ name: 'data/home.db', data: 'database with the log' });
    expect(entries[2]).toEqual({ name: 'data/home.db-wal', data: '' });
  });

  it.each([
    ['blocked', { busy: 1, log: 3, checkpointed: 1 }],
    ['not-wal', { busy: 0, log: -1, checkpointed: -1 }],
  ] as const)('records %s and packs as before', async (outcome, row) => {
    const database = liveDatabaseAnswering(() => [row]);

    const written = await writeSupportData(options({ liveDatabase: () => database }));

    expect(manifestAt(written.path)).toMatchObject({ wal_checkpoint: outcome });
    expect(entriesOf(zipAt(written.path))[2]).toEqual({ name: 'data/home.db-wal', data: 'wal' });
  });

  it('records a throwing checkpoint as failed, with no message or path, and still packs every file', async () => {
    const database = liveDatabaseAnswering(() => {
      throw new Error(`SQLITE_IOERR: ${DOCUMENTS}/data/home.db`);
    });

    const written = await writeSupportData(options({ liveDatabase: () => database }));

    const manifest = manifestAt(written.path);
    expect(manifest).toMatchObject({ wal_checkpoint: 'failed' });
    expect(JSON.stringify(manifest)).not.toContain('SQLITE');
    expect(JSON.stringify(manifest)).not.toContain(DOCUMENTS);
    expect(entriesOf(zipAt(written.path)).map(({ name }) => name)).toEqual([
      'manifest.json',
      'data/home.db',
      'data/home.db-wal',
      `data/files/${PHOTO}`,
    ]);
  });

  it('records an answer of the wrong shape as failed', async () => {
    const database = liveDatabaseAnswering(() => []);

    const written = await writeSupportData(options({ liveDatabase: () => database }));

    expect(manifestAt(written.path)).toMatchObject({ wal_checkpoint: 'failed' });
  });

  it('records failed when finding the live connection throws', async () => {
    const liveDatabase = (): SyncDatabase => {
      throw new Error('fake: no slot');
    };

    const written = await writeSupportData(options({ liveDatabase }));

    expect(manifestAt(written.path)).toMatchObject({ wal_checkpoint: 'failed' });
  });

  it('records no-connection without a live connection and runs no checkpoint', async () => {
    const liveDatabase = jest.fn((): SyncDatabase | null => null);

    const written = await writeSupportData(options({ liveDatabase }));

    expect(liveDatabase).toHaveBeenCalledTimes(1);
    expect(files.calls).not.toContain('checkpoint');
    expect(manifestAt(written.path)).toMatchObject({ wal_checkpoint: 'no-connection' });
  });
});

describe('writeSupportData: where it goes (AC 3)', () => {
  it('writes <cache>/support/<random 128-bit name>/<name>.zip via a .partial and a rename', async () => {
    const written = await writeSupportData(options());

    const folder = `${SUPPORT}/${RANDOM_FOLDER}`;
    const finalPath = `${folder}/${FILE_BASE_NAME}.zip`;
    expect(written.path).toBe(finalPath);
    expect(files.calls.filter((call) => !call.startsWith('remove'))).toEqual([
      `createDirectory ${SUPPORT}`,
      `createDirectory ${folder}`,
      `createNew ${finalPath}.partial`,
      `rename ${finalPath}.partial ${finalPath}`,
    ]);
    expect(supportEntries()).toEqual([SUPPORT, folder, finalPath]);
  });

  it('takes the folder name from 16 random bytes', async () => {
    const randomValues = jest.fn((array: Uint8Array) => {
      array.fill(0xab);
    });

    const written = await writeSupportData(options({ randomValues }));

    expect(randomValues).toHaveBeenCalledWith(expect.any(Uint8Array));
    expect(randomValues.mock.calls[0]?.[0]).toHaveLength(16);
    expect(written.path).toBe(`${SUPPORT}/${'ab'.repeat(16)}/${FILE_BASE_NAME}.zip`);
  });

  it('refuses a file name the start would not delete, and writes nothing', async () => {
    const error = await failureOf(writeSupportData(options({ fileBaseName: 'Supportdaten-neu' })));

    expect(error.detail).toEqual({ code: 'support-data-failed', reason: 'error' });
    expect(files.calls.some((call) => call.startsWith('create'))).toBe(false);
  });

  it('checks the space before writing: archive size plus the 200 MB reserve', async () => {
    const written = await writeSupportData(options());
    const archiveSize = written.size;
    files.freeBytes = archiveSize + STORAGE_RESERVE_BYTES - 1;
    files.calls.length = 0;

    const error = await failureOf(writeSupportData(options()));

    expect(error.detail).toEqual({
      code: 'insufficient-storage',
      bytesNeeded: archiveSize + STORAGE_RESERVE_BYTES,
      bytesAvailable: archiveSize + STORAGE_RESERVE_BYTES - 1,
    });
    expect(files.calls.some((call) => call.startsWith('create'))).toBe(false);
    expect(supportEntries()).toEqual([]);
  });

  it('writes when exactly the archive size plus the reserve is free', async () => {
    const { size } = await writeSupportData(options());
    files.freeBytes = size + STORAGE_RESERVE_BYTES;

    await expect(writeSupportData(options())).resolves.toMatchObject({ size });
  });

  it('fails with error when the free storage is unknown', async () => {
    files.freeBytes = null;

    const error = await failureOf(writeSupportData(options()));

    expect(error.detail).toEqual({ code: 'support-data-failed', reason: 'error' });
    expect(error.cause).toBeInstanceOf(FreeStorageUnknownError);
  });
});

describe('writeSupportData: changed files and failed writes', () => {
  it('fails with file-changed if a file has another size than lstat reported', async () => {
    const node = files.tree.get(`${DOCUMENTS}/data/home.db-wal`);
    if (node?.type !== 'file') throw new Error('setup');
    node.data = bytes('wal grew');

    const error = await failureOf(writeSupportData(options()));

    expect(error.detail).toEqual({ code: 'support-data-failed', reason: 'file-changed' });
    expect(supportEntries()).toEqual([]);
  });

  it('fails with file-changed if a file changed between the checksum and the write', async () => {
    const path = `${DOCUMENTS}/data/home.db`;
    files.onOpen = (opened, openedBefore) => {
      const node = files.tree.get(opened);
      if (opened === path && openedBefore === 1 && node?.type === 'file') {
        node.data = bytes('DATABASE');
      }
    };

    const error = await failureOf(writeSupportData(options()));

    expect(error.detail).toEqual({ code: 'support-data-failed', reason: 'file-changed' });
    expect(supportEntries()).toEqual([]);
  });

  it('fails with file-changed if a file grew between the checksum and the write', async () => {
    const path = `${DOCUMENTS}/data/home.db`;
    files.onOpen = (opened, openedBefore) => {
      const node = files.tree.get(opened);
      if (opened === path && openedBefore === 1 && node?.type === 'file') {
        node.data = bytes('database, longer');
      }
    };

    const error = await failureOf(writeSupportData(options()));

    expect(error.detail).toEqual({ code: 'support-data-failed', reason: 'file-changed' });
  });

  it('fails if a file resolves outside its data folder once it is opened', async () => {
    const path = `${DOCUMENTS}/data/home.db`;
    const { fileStat } = files;
    let realpathCalls = 0;
    const racing: FileStat = {
      lstat: (entry) => fileStat.lstat(entry),
      realpath: (entry) => {
        if (entry !== path) return fileStat.realpath(entry);
        realpathCalls += 1;
        return realpathCalls > 1 ? '/elsewhere/home.db' : fileStat.realpath(entry);
      },
    };
    Object.assign(files, { fileStat: racing });

    const error = await failureOf(writeSupportData(options()));

    expect(error.detail).toEqual({ code: 'support-data-failed', reason: 'error' });
    expect(error.cause).toBeInstanceOf(SupportDataSourceOutsideError);
    expect(supportEntries()).toEqual([]);
  });

  it('fails with error and deletes the partial file when a write fails', async () => {
    files.writeFailsAt = 3;

    const error = await failureOf(writeSupportData(options()));

    expect(error.detail).toEqual({ code: 'support-data-failed', reason: 'error' });
    expect(supportEntries()).toEqual([]);
  });

  it('keeps the first failure when closing the handles fails after it', async () => {
    files.writeFailsAt = 3;
    files.closeFails = true;

    const error = await failureOf(writeSupportData(options()));

    expect(error.detail).toEqual({ code: 'support-data-failed', reason: 'error' });
    expect(supportEntries()).toEqual([]);
  });

  it('keeps file-changed when closing the handles fails after it', async () => {
    const path = `${DOCUMENTS}/data/home.db`;
    files.onOpen = (opened, openedBefore) => {
      const node = files.tree.get(opened);
      if (opened === path && openedBefore === 1 && node?.type === 'file') {
        node.data = bytes('db');
        files.closeFails = true;
      }
    };

    const error = await failureOf(writeSupportData(options()));

    expect(error.detail).toEqual({ code: 'support-data-failed', reason: 'file-changed' });
    expect(supportEntries()).toEqual([]);
  });

  it('fails with error when a handle cannot be closed after a good read', async () => {
    files.closeFails = true;

    const error = await failureOf(writeSupportData(options()));

    expect(error.detail).toEqual({ code: 'support-data-failed', reason: 'error' });
    expect(supportEntries()).toEqual([]);
  });

  it('keeps the failure and its code when the clean-up fails too', async () => {
    files.writeFailsAt = 3;
    const removeFile = files.removeFile;
    files.removeFile = () => {
      throw new Error('fake: cannot delete');
    };

    const error = await failureOf(writeSupportData(options()));

    expect(error.detail).toEqual({ code: 'support-data-failed', reason: 'error' });
    files.removeFile = removeFile;
  });

  it('keeps insufficient-storage when the clean-up fails too', async () => {
    files.freeBytes = 0;
    const { fileStat } = files;
    let supportLstats = 0;
    Object.assign(files, {
      fileStat: {
        ...fileStat,
        lstat: (path: string) => {
          if (path === SUPPORT) supportLstats += 1;
          if (supportLstats > 1) throw new Error('fake: cannot read the cache');
          return fileStat.lstat(path);
        },
      },
    });

    const error = await failureOf(writeSupportData(options()));

    expect(error.detail).toMatchObject({ code: 'insufficient-storage', bytesAvailable: 0 });
    expect(error.cause).toBeInstanceOf(Error);
  });

  it('never changes a data folder: only the cache changes', async () => {
    const before = [...files.tree.entries()].filter(([key]) => key.startsWith(DOCUMENTS));

    await writeSupportData(options());
    files.writeFailsAt = 2;
    await failureOf(writeSupportData(options()));

    expect([...files.tree.entries()].filter(([key]) => key.startsWith(DOCUMENTS))).toEqual(before);
  });

  it('holds no path or file name in the error message', async () => {
    files.writeFailsAt = 3;

    const error = await failureOf(writeSupportData(options()));

    expect(error.message).toBe('support-data-failed');
    expect(JSON.stringify(error)).not.toContain('/');
  });
});

describe('writeSupportData: one at a time (AC 4)', () => {
  it('replaces the previous support data', async () => {
    const first = await writeSupportData(options());
    const second = await writeSupportData(
      options({
        randomValues: (array) => {
          array.fill(1);
        },
      }),
    );

    expect(supportEntries()).toEqual([SUPPORT, parentOf(second.path), second.path]);
    expect(files.tree.has(first.path)).toBe(false);
  });

  it('runs under the data lock, after the operation that holds it', async () => {
    const order: string[] = [];
    let release: () => void = () => undefined;
    const held = lock.runExclusive(
      () =>
        new Promise<void>((resolve) => {
          release = () => {
            order.push('lock released');
            resolve();
          };
        }),
      { blocksWrites: false },
    );

    const writing = writeSupportData(options()).then(() => order.push('written'));
    await Promise.resolve();
    expect(files.calls).toEqual([]);
    release();
    await Promise.all([held, writing]);

    expect(order).toEqual(['lock released', 'written']);
  });

  it('refuses every repository write while it writes, since it copies home.db as raw bytes (§6)', async () => {
    const repositories = repositoriesGuardedBy(lock);
    const refusedWhileWriting: boolean[] = [];
    const createNew = files.createNew;

    await writeSupportData(
      options({
        files: {
          ...files,
          createNew: (path) => {
            refusedWhileWriting.push(writeIsRefused(repositories));
            return createNew(path);
          },
        },
      }),
    );

    expect(refusedWhileWriting).toEqual([true]);
    expect(lock.writesBlocked()).toBe(false);
    expect(writeIsRefused(repositories)).toBe(false);
  });

  it('lets repository writes through again after a failed write', async () => {
    const repositories = repositoriesGuardedBy(lock);
    files.closeFails = true;

    await failureOf(writeSupportData(options()));

    expect(lock.writesBlocked()).toBe(false);
    expect(writeIsRefused(repositories)).toBe(false);
  });
});

describe('removeSupportData and discardSupportData (AC 4)', () => {
  it('deletes the support data and its folder', async () => {
    await writeSupportData(options());

    removeSupportData(files);

    expect(supportEntries()).toEqual([]);
  });

  it('does nothing when there is no support folder', () => {
    expect(() => removeSupportData(files)).not.toThrow();
    expect(files.calls).toEqual([]);
  });

  it('deletes a partial file left by an interrupted write', () => {
    files.addFile(`${SUPPORT}/${RANDOM_FOLDER}/${FILE_BASE_NAME}.zip.partial`, bytes('cut'));

    removeSupportData(files);

    expect(supportEntries()).toEqual([]);
  });

  it('leaves anything it never writes, deletes the rest and throws', () => {
    files.addFile(`${SUPPORT}/${RANDOM_FOLDER}/${FILE_BASE_NAME}.zip`, bytes('zip'));
    files.addFile(`${SUPPORT}/${RANDOM_FOLDER}/notes.txt`, bytes('notes'));
    files.addFile(`${SUPPORT}/${'f'.repeat(32)}/${FILE_BASE_NAME}.zip`, bytes('zip'));
    files.addDirectory(`${SUPPORT}/${'e'.repeat(32)}/folder.zip`);
    files.addDirectory(`${SUPPORT}/other`);
    files.addFile(`${SUPPORT}/${'d'.repeat(32)}`, bytes('a file'));

    expect(() => removeSupportData(files)).toThrow(SupportFolderUnexpectedError);

    expect(supportEntries()).toEqual([
      SUPPORT,
      `${SUPPORT}/${RANDOM_FOLDER}`,
      `${SUPPORT}/${RANDOM_FOLDER}/notes.txt`,
      `${SUPPORT}/${'d'.repeat(32)}`,
      `${SUPPORT}/${'e'.repeat(32)}`,
      `${SUPPORT}/${'e'.repeat(32)}/folder.zip`,
      `${SUPPORT}/other`,
    ]);
  });

  it('leaves a support entry that is no folder and throws', () => {
    files.addFile(SUPPORT, bytes('a file'));

    expect(() => removeSupportData(files)).toThrow(
      expect.objectContaining({ reason: 'not-a-folder' }),
    );
    expect(files.tree.has(SUPPORT)).toBe(true);
  });

  it('writes past an entry it never writes: it stays, the previous ZIP goes', async () => {
    const previous = await writeSupportData(options());
    files.addFile(`${SUPPORT}/other/notes.txt`, bytes('not ours'));
    files.calls.length = 0;

    const written = await writeSupportData(
      options({
        randomValues: (array) => {
          array.fill(1);
        },
      }),
    );

    expect(files.tree.has(previous.path)).toBe(false);
    expect(files.tree.has(written.path)).toBe(true);
    expect(files.tree.get(`${SUPPORT}/other/notes.txt`)).toEqual({
      type: 'file',
      data: bytes('not ours'),
    });
    expect(files.calls).not.toContain(`createDirectory ${SUPPORT}`);
  });

  it('keeps an entry it never writes when a write fails, and deletes its own', async () => {
    files.addDirectory(`${SUPPORT}/other`);
    files.writeFailsAt = 3;

    await failureOf(writeSupportData(options()));

    expect(supportEntries()).toEqual([SUPPORT, `${SUPPORT}/other`]);
  });

  it('blocks no repository write while it discards: it touches only <cache>/support/', async () => {
    await writeSupportData(options());
    const repositories = repositoriesGuardedBy(lock);
    const refusedWhileDiscarding: boolean[] = [];
    const removeFile = files.removeFile;

    await discardSupportData(
      {
        ...files,
        removeFile: (path) => {
          refusedWhileDiscarding.push(writeIsRefused(repositories));
          removeFile(path);
        },
      },
      lock,
    );

    expect(refusedWhileDiscarding).toEqual([false]);
  });

  it('discards under the data lock, so a write that started first is deleted too', async () => {
    const writing = writeSupportData(options());
    const discarding = discardSupportData(files, lock);

    await writing;
    await discarding;

    expect(supportEntries()).toEqual([]);
  });

  it('tries a failed delete once more, before a write queued behind it', async () => {
    await writeSupportData(options());
    let failures = 1;
    const discarding = discardSupportData(
      {
        ...files,
        removeFile: (path) => {
          if (failures > 0) {
            failures -= 1;
            throw new Error('fake: busy');
          }
          files.removeFile(path);
        },
      },
      lock,
    );
    // The user came back at once and shares again: this file has to stay.
    const next = writeSupportData(options());

    await discarding;
    const { path } = await next;

    expect(failures).toBe(0);
    expect(files.tree.has(path)).toBe(true);
  });

  it('gives up after the second failed delete', async () => {
    await writeSupportData(options());
    const removeFile = jest.fn(() => {
      throw new Error('fake: busy');
    });

    await expect(discardSupportData({ ...files, removeFile }, lock)).rejects.toThrow('fake: busy');

    expect(removeFile).toHaveBeenCalledTimes(2);
  });

  it('never deletes through a 32-hex folder that is a link, e.g. to a manual backup', async () => {
    const backupFolder = `${DOCUMENTS}/backups/manual/1798761600000`;
    files.addFile(`${backupFolder}/${FILE_BASE_NAME}.zip`, bytes('a backup with that name'));
    files.addFile(`${backupFolder}/Wallory-Backup-2026-11-29.zip`, bytes('backup'));
    files.addSymlink(`${SUPPORT}/${'c'.repeat(32)}`, backupFolder);
    files.addFile(`${SUPPORT}/${RANDOM_FOLDER}/${FILE_BASE_NAME}.zip`, bytes('ours'));

    expect(() => removeSupportData(files)).toThrow(
      expect.objectContaining({ reason: 'unknown-entry' }),
    );

    expect(files.tree.has(`${backupFolder}/${FILE_BASE_NAME}.zip`)).toBe(true);
    expect(files.tree.has(`${backupFolder}/Wallory-Backup-2026-11-29.zip`)).toBe(true);
    expect(files.tree.has(`${SUPPORT}/${'c'.repeat(32)}`)).toBe(true);
    expect(files.tree.has(`${SUPPORT}/${RANDOM_FOLDER}`)).toBe(false);
    await expect(writeSupportData(options())).resolves.toMatchObject({ size: expect.any(Number) });
    expect(files.tree.has(`${backupFolder}/${FILE_BASE_NAME}.zip`)).toBe(true);
  });

  it('never deletes through a file link of a support data name', () => {
    const backup = `${DOCUMENTS}/backups/manual/1/Backup.zip`;
    files.addFile(backup, bytes('backup'));
    files.addSymlink(`${SUPPORT}/${RANDOM_FOLDER}/${FILE_BASE_NAME}.zip`, backup);

    expect(() => removeSupportData(files)).toThrow(SupportFolderUnexpectedError);

    expect(files.tree.has(backup)).toBe(true);
    expect(files.calls.filter((call) => call.startsWith('remove'))).toEqual([]);
  });

  it('deletes nothing when <cache>/support is a link, and fails a write', async () => {
    const backupFolder = `${DOCUMENTS}/backups/manual/1798761600000`;
    files.addFile(`${backupFolder}/${RANDOM_FOLDER}/${FILE_BASE_NAME}.zip`, bytes('backup'));
    files.addSymlink(SUPPORT, backupFolder);

    expect(() => removeSupportData(files)).toThrow(
      expect.objectContaining({ reason: 'not-a-folder' }),
    );
    const error = await failureOf(writeSupportData(options()));

    expect(error.detail).toEqual({ code: 'support-data-failed', reason: 'error' });
    expect(files.tree.has(`${backupFolder}/${RANDOM_FOLDER}/${FILE_BASE_NAME}.zip`)).toBe(true);
    expect(files.calls.filter((call) => /^(remove|create)/.test(call))).toEqual([]);
  });

  it('deletes nothing when <cache>/support resolves elsewhere', () => {
    files.addFile(`${SUPPORT}/${RANDOM_FOLDER}/${FILE_BASE_NAME}.zip`, bytes('zip'));
    const { fileStat } = files;
    Object.assign(files, {
      fileStat: {
        lstat: (path: string) => fileStat.lstat(path),
        realpath: (path: string) => (path === SUPPORT ? '/elsewhere/support' : path),
      },
    });

    expect(() => removeSupportData(files)).toThrow(
      expect.objectContaining({ reason: 'not-a-folder' }),
    );
    expect(files.calls).toEqual([]);
  });

  it('passes a failure of the discard on', async () => {
    files.addFile(SUPPORT, bytes('a file'));

    await expect(discardSupportData(files, lock)).rejects.toThrow(SupportFolderUnexpectedError);
  });
});

describe('removeSupportData at app start: never through a link (#250, ADR-0025 §1)', () => {
  it('leaves a file elsewhere named like the support data ZIP that a link points at', () => {
    const elsewhere = `${DOCUMENTS}/data/files/document/${FILE_BASE_NAME}.zip`;
    files.addFile(elsewhere, bytes('user data with that name'));
    files.addSymlink(`${SUPPORT}/${RANDOM_FOLDER}/${FILE_BASE_NAME}.zip`, elsewhere);
    files.addFile(`${SUPPORT}/${'f'.repeat(32)}/${FILE_BASE_NAME}.zip`, bytes('ours'));

    expect(() => removeSupportData(files)).toThrow(
      expect.objectContaining({ reason: 'unknown-entry' }),
    );

    expect(files.tree.get(elsewhere)).toEqual({
      type: 'file',
      data: bytes('user data with that name'),
    });
    expect(files.tree.has(`${SUPPORT}/${RANDOM_FOLDER}/${FILE_BASE_NAME}.zip`)).toBe(true);
    expect(files.tree.has(`${SUPPORT}/${'f'.repeat(32)}`)).toBe(false);
  });

  it('leaves an empty folder elsewhere that a 32-hex link points at', () => {
    const emptyFolder = `${DOCUMENTS}/data/files/photo`;
    files.addDirectory(emptyFolder);
    files.addSymlink(`${SUPPORT}/${'c'.repeat(32)}`, emptyFolder);

    expect(() => removeSupportData(files)).toThrow(
      expect.objectContaining({ reason: 'unknown-entry' }),
    );

    expect(files.tree.get(emptyFolder)).toEqual({ type: 'directory' });
    expect(files.tree.has(`${SUPPORT}/${'c'.repeat(32)}`)).toBe(true);
    expect(files.calls.filter((call) => call.startsWith('remove'))).toEqual([]);
  });

  it('deletes support data under every name it was ever written under', () => {
    SUPPORT_FILE_BASE_NAMES.forEach((baseName, index) => {
      const folder = `${SUPPORT}/${index.toString(16).padStart(32, '0')}`;
      files.addFile(`${folder}/${baseName}.zip`, bytes('zip'));
      files.addFile(`${folder}/${baseName}.zip.partial`, bytes('cut'));
    });

    removeSupportData(files);

    expect(supportEntries()).toEqual([]);
  });

  it('deletes leftovers under the old Wallory name and the new Heimro name (ADR-0023 step 2)', () => {
    const oldNameFolder = `${SUPPORT}/${'1'.repeat(32)}`;
    const newNameFolder = `${SUPPORT}/${'2'.repeat(32)}`;
    files.addFile(`${oldNameFolder}/Wallory-Supportdaten-kein-Backup.zip`, bytes('old zip'));
    files.addFile(`${oldNameFolder}/Wallory-Supportdaten-kein-Backup.zip.partial`, bytes('cut'));
    files.addFile(`${newNameFolder}/Heimro-Supportdaten-kein-Backup.zip`, bytes('new zip'));
    files.addFile(`${newNameFolder}/Heimro-Supportdaten-kein-Backup.zip.partial`, bytes('cut'));

    removeSupportData(files);

    expect(supportEntries()).toEqual([]);
  });

  it('deletes no other ZIP it finds in a support folder', () => {
    files.addFile(`${SUPPORT}/${RANDOM_FOLDER}/Old-Name.zip`, bytes('earlier name'));

    expect(() => removeSupportData(files)).toThrow(
      expect.objectContaining({ reason: 'unknown-entry' }),
    );

    expect(files.tree.has(`${SUPPORT}/${RANDOM_FOLDER}/Old-Name.zip`)).toBe(true);
    expect(files.calls.filter((call) => call.startsWith('remove'))).toEqual([]);
  });

  it('deletes nothing and passes the error on when FileStat cannot be used', () => {
    files.addFile(`${SUPPORT}/${RANDOM_FOLDER}/${FILE_BASE_NAME}.zip`, bytes('zip'));
    const unavailable = new Error('FileStat unavailable');
    Object.defineProperty(files, 'fileStat', {
      get: () => {
        throw unavailable;
      },
    });

    expect(() => removeSupportData(files)).toThrow(unavailable);
    expect(files.calls).toEqual([]);
  });
});

describe('SUPPORT_FILE_BASE_NAMES', () => {
  it('holds the supportData.fileName of every locale, so the start deletes what it writes', () => {
    const languages = Object.keys(i18n.options.resources ?? {});
    expect(languages.length).toBeGreaterThan(0);
    for (const language of languages) {
      const fileName = i18n.getFixedT(language)('supportData.fileName');
      expect(SUPPORT_FILE_BASE_NAMES).toContain(fileName);
    }
  });

  it('keeps the old Wallory name after the rename, so its leftovers are still deleted', () => {
    expect(SUPPORT_FILE_BASE_NAMES).toEqual([
      'Wallory-Supportdaten-kein-Backup',
      'Heimro-Supportdaten-kein-Backup',
    ]);
  });

  it('holds only plain ASCII names that no backup has', () => {
    for (const baseName of SUPPORT_FILE_BASE_NAMES) {
      expect(baseName).toMatch(/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/);
      expect(baseName.toLowerCase()).toContain('kein-backup');
    }
  });
});
