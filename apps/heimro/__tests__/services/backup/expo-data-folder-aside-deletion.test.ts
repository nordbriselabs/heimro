// The list of the data folders set aside and the user's delete of one (#508, #515) as they are wired for the
// device: the app's data lock, the database slot, and real files and links of Node in a temp folder.
// Synthetic data.
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';

import {
  stayingCopiesOf,
  type DataFolderDeletionFacts,
} from '../../../services/backup/data-folder-deletion-facts';
import type { DataFolderAside } from '../../../services/backup/data-folders-aside';
import { appDataLock } from '../../../services/backup/data-lock';
import {
  deleteLiveDataFolderAside,
  type DataFolderDeleteRequest,
} from '../../../services/backup/expo-data-folder-aside-deletion';
import { liveDataFoldersAside } from '../../../services/backup/expo-data-folders-aside';
import {
  isLiveDataOpen,
  keptLiveManualBackups,
} from '../../../services/backup/expo-kept-manual-backups';
import { liveSafetyBackups } from '../../../services/backup/expo-safety-backup-list';
import { markCheckStuck } from '../../../services/backup/stuck-check';
import { holdRestoreRecoveryFailed } from '../../../services/database/hold-restore-recovery-failed';
import { holdDatabase } from '../../../services/database/live-database-slot';
import { failedStart } from '../../../test-support/failed-start';
import { keptBackupsOf } from '../../../test-support/kept-backups';
import {
  makeFolder,
  makeLink,
  readBytesOf,
  writeBytes,
  type NodeContainer,
} from '../../../test-support/node-expo-platform';
import { safetyBackupsOf } from '../../../test-support/safety-backups';

type Platform = typeof import('../../../test-support/node-expo-platform');

const mockCurrent: { container: NodeContainer | null } = { container: null };

jest.mock('expo', () => ({
  requireNativeModule: (name: string) => {
    const platform = jest.requireActual<Platform>('../../../test-support/node-expo-platform');
    if (mockCurrent.container === null) throw new Error('test: no container');
    return platform.createNodeNativeModules(mockCurrent.container)(name);
  },
}));
jest.mock('expo-file-system', () => {
  const platform = jest.requireActual<Platform>('../../../test-support/node-expo-platform');
  // Reads the container of the running test at each use.
  const modules = () => {
    if (mockCurrent.container === null) throw new Error('test: no container');
    return platform.createNodeFileSystem(mockCurrent.container);
  };
  return {
    get Paths() {
      return modules().Paths;
    },
  };
});
jest.mock('../../../services/backup/expo-kept-manual-backups', () => ({
  keptLiveManualBackups: jest.fn(),
  isLiveDataOpen: jest.fn(),
}));
jest.mock('../../../services/backup/expo-safety-backup-list', () => ({
  liveSafetyBackups: jest.fn(),
}));

const NAME = 'data.damaged-1700000000000';
/** What a leftover cleanup would delete or rename, or a link leads to: everything here must stay. */
const FILES = [
  'backups/manual/1000/Heimro-Backup.zip',
  'backups/manual/2000/Heimro-Backup.zip',
  'backups/manual/3000/cut.zip.partial',
  'backups/safety/pending.zip',
  'backups/safety/safety.zip',
  'snapshots/pre-migration-1-2-3.db',
  'snapshots/pre-migration-1-2-4.db.partial',
];
const SAFETY = safetyBackupsOf([{ backup: 'safety' }]);
const KEPT = keptBackupsOf([{ takenAt: 2000, shareablePath: '/backup.zip' }]);
const GONE = { status: 'done', remains: 'nothing' };

let container: NodeContainer;
let consoleWarn: jest.SpiedFunction<typeof console.warn>;
const inDocuments = (path: string): string => `${container.documents}/${path}`;

/** Writes a file and the folders on its way. */
function addFile(path: string, byte: number): void {
  const segments = path.split('/');
  segments.slice(0, -1).forEach((_name, index) => {
    const folder = segments.slice(0, index + 1).join('/');
    if (!container.documentEntries().includes(folder)) makeFolder(inDocuments(folder));
  });
  writeBytes(inDocuments(path), new Uint8Array([byte]));
}

function addFolderAside(name: string): void {
  addFile(`${name}/home.db`, 5);
  addFile(`${name}/files/photo 1#.jpg`, 6);
  makeLink(inDocuments(`${name}/to-backups`), inDocuments('backups'));
  makeLink(inDocuments(`${name}/files/to-snapshot`), inDocuments(FILES[5] ?? ''));
}

async function liveFolders(): Promise<readonly DataFolderAside[]> {
  const list = await liveDataFoldersAside();
  if (list.status !== 'read') throw new Error('test: no list');
  return list.folders;
}

/** What the question about the folder `name` says now. */
async function factsOf(name = NAME): Promise<DataFolderDeletionFacts> {
  const folders = await liveFolders();
  const folder = folders.find((one) => one.deletableName === name);
  const listed = {
    folders: { status: 'read', folders },
    safety: SAFETY,
    kept: KEPT,
    isDataOpen: true,
  } as const;
  const staying = stayingCopiesOf(listed, name);
  if (folder === undefined || staying === null) throw new Error('test: the folder is not listed');
  return { ...staying, folder };
}

const remove = (
  facts: DataFolderDeletionFacts,
  options: Partial<DataFolderDeleteRequest> = {},
): ReturnType<typeof deleteLiveDataFolderAside> =>
  deleteLiveDataFolderAside({ facts, signal: { aborted: false }, ...options });

/** Every entry, with the bytes of the files in `FILES`. */
const everything = (without = NAME) => ({
  entries: container
    .documentEntries()
    .filter((path) => path !== without && !path.startsWith(`${without}/`)),
  bytes: FILES.map((path) => readBytesOf(inDocuments(path))),
});

/** Holds the app's data lock until the returned function is called. */
function holdLock(): () => Promise<void> {
  let release: () => void = () => undefined;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  const held = appDataLock().runExclusive(() => released, { blocksWrites: true });
  return () => {
    release();
    return held;
  };
}

beforeEach(() => {
  const platform = jest.requireActual<Platform>('../../../test-support/node-expo-platform');
  container = platform.createNodeContainer();
  mockCurrent.container = container;
  FILES.forEach((path, index) => addFile(path, index));
  addFolderAside(NAME);
  jest.mocked(liveSafetyBackups).mockReset().mockResolvedValue(SAFETY);
  jest.mocked(keptLiveManualBackups).mockReset().mockResolvedValue(KEPT);
  jest.mocked(isLiveDataOpen).mockReset().mockReturnValue(true);
  consoleWarn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  delete globalThis.__nordbriseWalloryDataLock;
  delete globalThis.__nordbriseWalloryLiveDatabase;
  delete globalThis.__nordbriseHeimroStuckCheck;
  consoleWarn.mockRestore();
  container.remove();
});

describe('liveDataFoldersAside', () => {
  it('only reads, and gives no date the clock got wrong', async () => {
    const recent = Date.now() - 1000;
    addFile(`data.damaged-${recent}/home.db`, 1);
    addFile(`data.damaged-${Date.now() + 86_400_000}-unused/home.db`, 1);
    addFile('data.previous/home.db', 1);
    container.changes.length = 0;

    const folders = await liveFolders();

    // The one in the future first, then the recent one, the one from 2023 and the rest.
    expect(folders.map(({ setAsideAt }) => setAsideAt)).toEqual([null, recent, null, null]);
    expect(folders.map(({ deletableName }) => deletableName !== null)).toEqual([
      true,
      true,
      true,
      false,
    ]);
    expect(container.changes).toEqual([]);
  });

  it('is unreadable if the document directory cannot be listed', async () => {
    container.beforeCall = () => {
      throw new Error('test: /secret');
    };
    await expect(liveDataFoldersAside()).resolves.toEqual({ status: 'unreadable' });
    expect(JSON.stringify(consoleWarn.mock.calls)).not.toContain('/');
  });
});

describe('deleteLiveDataFolderAside', () => {
  // A leftover cleanup would touch the older backup, the `.partial` files or `pending.zip`.
  it.each(['', '-unused', '-unread'])(
    'deletes only the folder with snapshots/ but no data/, with "%s", and starts no cleanup',
    async (suffix) => {
      const name = `${NAME}${suffix}`;
      if (suffix !== '') addFolderAside(name);
      holdDatabase(failedStart('data-folder-unexpected'));
      const facts = await factsOf(name);
      const before = everything(name);
      container.changes.length = 0;

      await expect(remove(facts)).resolves.toEqual({ status: 'confirm-without-data' });
      expect(container.changes).toEqual([]);
      await expect(remove(facts, { confirmedWithoutData: true })).resolves.toEqual(GONE);

      expect(everything(name)).toEqual(before);
      expect(container.documentEntries()).not.toContain(name);
      const folder = inDocuments(name);
      expect(
        container.changes.every((path) => path === folder || path.startsWith(`${folder}/`)),
      ).toBe(true);
    },
  );

  it('needs no second confirmation next to a database', async () => {
    addFile('data/home.db', 1);
    holdDatabase(failedStart('unexpected'));

    await expect(remove(await factsOf())).resolves.toEqual(GONE);
    expect(readBytesOf(inDocuments('data/home.db'))).toEqual(new Uint8Array([1]));
    // The question says nothing of missing files, so nobody looks for them under the lock (#698).
    expect(jest.mocked(keptLiveManualBackups).mock.calls).toEqual([['no-search']]);
  });

  it('deletes nothing if the slot is locked while it waits for the app’s data lock', async () => {
    holdDatabase(failedStart('unexpected'));
    const facts = await factsOf();
    const before = container.documentEntries();
    const release = holdLock();

    const deletion = remove(facts, { confirmedWithoutData: true });
    await Promise.resolve();
    holdRestoreRecoveryFailed({ restartRequired: false });
    await release();

    await expect(deletion).resolves.toEqual({ status: 'restart-required' });
    expect(container.documentEntries()).toEqual(before);
  });

  it('reads the lists again only under the lock, and deletes nothing if less stays', async () => {
    addFile('data/home.db', 1);
    addFolderAside(`${NAME}-unread`);
    holdDatabase(failedStart('unexpected'));
    const facts = await factsOf();

    const release = holdLock();
    const deletion = remove(facts);
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(liveSafetyBackups).not.toHaveBeenCalled();
    jest.mocked(liveSafetyBackups).mockResolvedValue(safetyBackupsOf([]));
    await release();
    await expect(deletion).resolves.toEqual({ status: 'reload' });

    jest.mocked(liveSafetyBackups).mockResolvedValue(SAFETY);
    await expect(remove(await factsOf(`${NAME}-unread`))).resolves.toEqual(GONE);
    // The question about this one counted the other.
    await expect(remove(facts)).resolves.toEqual({ status: 'reload' });
    expect(container.documentEntries()).toContain(NAME);
  });

  it('deletes nothing once it was called off, or if a backup or restore hangs', async () => {
    addFile('data/home.db', 1);
    holdDatabase(failedStart('unexpected'));
    const facts = await factsOf();
    const before = container.documentEntries();
    const signal = { aborted: false };
    const release = holdLock();
    const calledOff = remove(facts, { signal });
    signal.aborted = true;
    await release();
    await expect(calledOff).resolves.toEqual({ status: 'cancelled' });

    const releaseStuck = holdLock();
    const waiting = remove(facts);
    markCheckStuck();
    await expect(waiting).resolves.toEqual({ status: 'check-stuck' });
    await releaseStuck();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(container.documentEntries()).toEqual(before);
  });

  it('logs an error without a path or a folder name', async () => {
    holdDatabase(failedStart('unexpected'));
    const facts = await factsOf();
    container.beforeCall = (call) => {
      if (call.startsWith('unlink ')) throw new Error(`failed at ${inDocuments(NAME)}`);
    };

    await expect(remove(facts, { confirmedWithoutData: true })).resolves.toEqual({
      status: 'done',
      remains: 'folder',
    });

    expect(consoleWarn).toHaveBeenCalledTimes(1);
    const logged = JSON.stringify(consoleWarn.mock.calls);
    expect(logged).not.toContain('/');
    expect(logged).not.toContain('damaged');
  });
});
