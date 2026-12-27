// The user's delete of a folder with links in it (#495) as it is wired for the device, over real files
// and real symbolic links of Node in a temp folder. Synthetic data.
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';

import { loadStoredFileStat } from '../../../modules/stored-file-stat';
import {
  DataFolderProtectedError,
  EntryTypeRefusedError,
  PathRedirectedError,
} from '../../../services/backup/entry-errors';
import { createExpoFolderWithLinksRemoval } from '../../../services/backup/expo-folder-with-links-removal';
import {
  makeFolder,
  makeLink,
  makePipe,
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
    get Directory() {
      return modules().Directory;
    },
    get Paths() {
      return modules().Paths;
    },
  };
});

const NAME = 'data.damaged-1';
/** What stands outside the folder to delete, and must never change. */
const OUTSIDE = [
  'backups',
  'backups/backup.zip',
  'data',
  'data/files',
  'data/files/photo.jpg',
  'data/home.db',
];

let container: NodeContainer;
const inDocuments = (path: string): string => `${container.documents}/${path}`;
const remove = (name: string = NAME) =>
  createExpoFolderWithLinksRemoval(loadStoredFileStat)(inDocuments(name));
const entriesOutside = (): string[] =>
  container.documentEntries().filter((entry) => !entry.startsWith(NAME));

function createContainer(): void {
  const platform = jest.requireActual<Platform>('../../../test-support/node-expo-platform');
  container = platform.createNodeContainer();
  mockCurrent.container = container;
  makeFolder(inDocuments('data'));
  writeBytes(inDocuments('data/home.db'), new Uint8Array([1, 2]));
  makeFolder(inDocuments('data/files'));
  writeBytes(inDocuments('data/files/photo.jpg'), new Uint8Array([3]));
  makeFolder(inDocuments('backups'));
  writeBytes(inDocuments('backups/backup.zip'), new Uint8Array([4]));
  makeFolder(inDocuments(NAME));
  writeBytes(inDocuments(`${NAME}/home.db`), new Uint8Array([5]));
  makeFolder(inDocuments(`${NAME}/files`));
  writeBytes(inDocuments(`${NAME}/files/photo 1#.jpg`), new Uint8Array([6]));
}

/** Links to everything the issue names, in the folder itself and in a subfolder. */
function addLinks(): void {
  for (const folder of [NAME, `${NAME}/files`]) {
    makeLink(inDocuments(`${folder}/to-data`), inDocuments('data'));
    makeLink(inDocuments(`${folder}/to-database`), inDocuments('data/home.db'));
    makeLink(inDocuments(`${folder}/to-backups`), inDocuments('backups'));
    makeLink(inDocuments(`${folder}/broken`), inDocuments('gone'));
    makeLink(inDocuments(`${folder}/to-itself`), '.');
  }
}

/** The error `action` throws. */
function thrownBy(action: () => unknown): Error {
  try {
    action();
  } catch (error: unknown) {
    return error as Error;
  }
  throw new Error('test: expected the call to throw');
}

describe('createExpoFolderWithLinksRemoval', () => {
  beforeEach(createContainer);
  afterEach(() => container.remove());

  it('loads the file facts on the first call, once', () => {
    const load = jest.fn(loadStoredFileStat);
    const removeFolder = createExpoFolderWithLinksRemoval(load);
    expect(load).not.toHaveBeenCalled();

    removeFolder(inDocuments(NAME));
    removeFolder(inDocuments('backups'));

    expect(load).toHaveBeenCalledTimes(1);
  });

  it('removes the folder and the links, and nothing they lead to', () => {
    addLinks();

    expect(remove()).toEqual({ status: 'removed' });

    expect(container.documentEntries()).toEqual(OUTSIDE);
    expect(readBytesOf(inDocuments('data/home.db'))).toEqual(new Uint8Array([1, 2]));
    expect(container.changes.every((path) => path.startsWith(inDocuments(NAME)))).toBe(true);
  });

  it('gives only empty folders to expo, whose delete follows links on Android', () => {
    addLinks();
    const deletedFolders: string[] = [];
    container.beforeCall = (call) => {
      if (!call.startsWith('delete ')) return;
      const name = call.slice('delete '.length);
      deletedFolders.push(name);
      const folder = name === NAME ? NAME : `${NAME}/${name}`;
      const inside = container.documentEntries().filter((path) => path.startsWith(`${folder}/`));
      expect(inside).toEqual([]);
    };

    remove();

    expect(deletedFolders).toEqual(['files', NAME]);
  });

  it('refuses a link, a way through a link, and data/', () => {
    makeLink(inDocuments('link'), inDocuments(NAME));
    makeLink(inDocuments('link-to-data'), inDocuments('data'));

    expect(() => remove('link')).toThrow(EntryTypeRefusedError);
    expect(() => remove('link/files')).toThrow(PathRedirectedError);
    expect(() => remove('link-to-data')).toThrow(EntryTypeRefusedError);
    expect(() => remove('link-to-data/files')).toThrow(DataFolderProtectedError);
    expect(() => remove('data')).toThrow(DataFolderProtectedError);
    expect(() => remove('data/files')).toThrow(DataFolderProtectedError);
    expect(container.changes).toEqual([]);
  });

  it('leaves a named pipe where it is, deletes the rest and says so', () => {
    addLinks();
    makePipe(inDocuments(`${NAME}/files/pipe`));

    expect(remove()).toEqual({ status: 'special-entries-left', count: 1 });

    expect(entriesOutside()).toEqual(OUTSIDE);
    expect(container.documentEntries().filter((path) => path.startsWith(NAME))).toEqual([
      NAME,
      `${NAME}/files`,
      `${NAME}/files/pipe`,
    ]);
  });

  // Expo puts the `file://` URI (Android) or the system's text (iOS) into its message; the messages of
  // our native module can hold a path too, and its wrapper drops them.
  it.each([
    ['delete', { name: 'FolderDeleteFailedError', code: 'folderDeleteFailed' }],
    ['unlink', { name: 'FileStatFailedError', operation: 'unlink' }],
    ['list', { name: 'FileStatFailedError', operation: 'list' }],
    ['lstat', { name: 'FileStatFailedError', operation: 'lstat' }],
    ['realpath', { name: 'FileStatFailedError', operation: 'realpath' }],
  ])('lets no path out when %s fails', (operation, expected) => {
    const secret = inDocuments(NAME);
    container.beforeCall = (call) => {
      if (call.startsWith(`${operation} `)) {
        throw new Error(`failed to ${operation} 'file://${secret}'`, { cause: secret });
      }
    };

    const error = thrownBy(remove);

    expect(error).toMatchObject(expected);
    expect(error).not.toHaveProperty('cause');
    expect(error.message).not.toContain('/');
    expect(error.stack ?? '').not.toContain(secret);
    expect(JSON.stringify(Object.entries(error))).not.toContain('/');
    expect(container.documentEntries()).toContain(NAME);
  });

  it('leaves the rest under its name when the app ends at any step, and the next try finishes', () => {
    let steps = 0;
    addLinks();
    container.beforeCall = () => {
      steps += 1;
    };
    remove();
    const total = steps;
    expect(total).toBeGreaterThan(20);

    for (let end = 1; end <= total; end += 1) {
      container.remove();
      createContainer();
      addLinks();
      let step = 0;
      container.beforeCall = () => {
        step += 1;
        if (step >= end) throw new Error('test: the app ended');
      };

      expect(() => remove()).toThrow();
      // The folder itself goes last, so what is left can be found and chosen again.
      expect(container.documentEntries()).toContain(NAME);
      expect(entriesOutside()).toEqual(OUTSIDE);

      container.beforeCall = () => undefined;
      expect(remove()).toEqual({ status: 'removed' });
      expect(container.documentEntries()).toEqual(OUTSIDE);
    }
  });
});
