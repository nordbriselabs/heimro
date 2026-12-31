// The user's delete of a data folder set aside (#508) as it is wired for the device: the app's data lock,
// the database slot, and real files and links of Node in a temp folder. Synthetic data.
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';

import { loadStoredFileStat } from '../../../modules/stored-file-stat';
import type { ShownDataFolder } from '../../../services/backup/data-folder-aside-deletion';
import { readDataFoldersAside } from '../../../services/backup/data-folders-aside';
import { appDataLock } from '../../../services/backup/data-lock';
import { deleteLiveDataFolderAside } from '../../../services/backup/expo-data-folder-aside-deletion';
import { holdRestoreRecoveryFailed } from '../../../services/database/hold-restore-recovery-failed';
import { holdDatabase } from '../../../services/database/live-database-slot';
import { failedStart } from '../../../test-support/failed-start';
import {
  makeFolder,
  makeLink,
  readBytesOf,
  writeBytes,
  type NodeContainer,
} from '../../../test-support/node-expo-platform';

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

function shown(name: string): ShownDataFolder {
  const list = readDataFoldersAside({
    tree: loadStoredFileStat(),
    documentDirectory: container.documents,
    report: () => undefined,
  });
  const folder =
    list.status === 'read' ? list.folders.find((one) => one.deletableName === name) : undefined;
  if (folder === undefined) throw new Error('test: the folder is not in the list');
  return folder;
}

/** Every entry, with the bytes of the files in `FILES`. */
const everything = (without = NAME) => ({
  entries: container
    .documentEntries()
    .filter((path) => path !== without && !path.startsWith(`${without}/`)),
  bytes: FILES.map((path) => readBytesOf(inDocuments(path))),
});

beforeEach(() => {
  const platform = jest.requireActual<Platform>('../../../test-support/node-expo-platform');
  container = platform.createNodeContainer();
  mockCurrent.container = container;
  FILES.forEach((path, index) => addFile(path, index));
  addFolderAside(NAME);
  consoleWarn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  delete globalThis.__nordbriseWalloryDataLock;
  delete globalThis.__nordbriseWalloryLiveDatabase;
  consoleWarn.mockRestore();
  container.remove();
});

describe('deleteLiveDataFolderAside', () => {
  // A leftover cleanup would touch the older backup, the `.partial` files or `pending.zip`.
  it.each(['', '-unused', '-unread'])(
    'deletes only the folder with snapshots/ but no data/, with "%s", and starts no cleanup',
    async (suffix) => {
      const name = `${NAME}${suffix}`;
      if (suffix !== '') addFolderAside(name);
      holdDatabase(failedStart('data-folder-unexpected'));
      const chosen = shown(name);
      const before = everything(name);
      container.changes.length = 0;

      await expect(deleteLiveDataFolderAside(chosen)).resolves.toEqual({
        status: 'confirm-without-data',
      });
      expect(container.changes).toEqual([]);
      await expect(deleteLiveDataFolderAside(chosen, true)).resolves.toEqual({
        status: 'done',
        remains: 'nothing',
      });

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

    await expect(deleteLiveDataFolderAside(shown(NAME))).resolves.toEqual({
      status: 'done',
      remains: 'nothing',
    });
    expect(readBytesOf(inDocuments('data/home.db'))).toEqual(new Uint8Array([1]));
  });

  it('deletes nothing if the slot is locked while it waits for the app’s data lock', async () => {
    holdDatabase(failedStart('unexpected'));
    const before = container.documentEntries();
    let release: () => void = () => undefined;
    const restore = appDataLock().runExclusive(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
      { blocksWrites: true },
    );

    const deletion = deleteLiveDataFolderAside(shown(NAME), true);
    await Promise.resolve();
    holdRestoreRecoveryFailed({ restartRequired: false });
    release();
    await restore;

    await expect(deletion).resolves.toEqual({ status: 'restart-required' });
    expect(container.documentEntries()).toEqual(before);
  });

  it('logs an error without a path or a folder name', async () => {
    holdDatabase(failedStart('unexpected'));
    const chosen = shown(NAME);
    container.beforeCall = (call) => {
      if (call.startsWith('unlink ')) throw new Error(`failed at ${inDocuments(NAME)}`);
    };

    await expect(deleteLiveDataFolderAside(chosen, true)).resolves.toEqual({
      status: 'done',
      remains: 'folder',
    });

    expect(consoleWarn).toHaveBeenCalledTimes(1);
    const logged = JSON.stringify(consoleWarn.mock.calls);
    expect(logged).not.toContain('/');
    expect(logged).not.toContain('damaged');
  });
});
