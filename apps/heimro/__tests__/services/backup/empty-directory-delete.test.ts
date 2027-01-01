// Every delete of an empty folder (#572) as it is wired for the device, over real files, folders and
// links of Node in a temp folder: the moment between the last check of a folder and its delete.
// Synthetic data.
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';

import { loadStoredFileStat } from '../../../modules/stored-file-stat';
import { createExpoFolderWithLinksRemoval } from '../../../services/backup/expo-folder-with-links-removal';
import { createExpoLeftoverFiles } from '../../../services/backup/expo-leftover-files';
import { createExpoSupportDataFiles } from '../../../services/backup/expo-support-data';
import {
  makeFolder,
  makeLink,
  readBytesOf,
  removeTree,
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
jest.mock('expo-sqlite', () => ({}));
jest.mock('expo-file-system', () => {
  const platform = jest.requireActual<Platform>('../../../test-support/node-expo-platform');
  // Reads the container of the running test at each use.
  const modules = () => {
    if (mockCurrent.container === null) throw new Error('test: no container');
    return platform.createNodeFileSystem(mockCurrent.container);
  };
  return {
    get File() {
      return modules().File;
    },
    get Directory() {
      return modules().Directory;
    },
    get Paths() {
      return modules().Paths;
    },
    FileMode: { ReadOnly: 'r', WriteOnly: 'w' },
  };
});
jest.mock('expo-crypto', () => ({ getRandomValues: (array: Uint8Array) => array }));

let container: NodeContainer;

/** A caller of the delete, with the folder it deletes first. */
interface Caller {
  /** Creates the folders and returns the path of the one whose delete the test steps into. */
  readonly setUp: () => string;
  readonly run: () => unknown;
}

const callers: [string, Caller][] = [
  [
    "the user's delete of a folder with links",
    {
      setUp: () => {
        makeFolder(`${container.documents}/data.damaged-1`);
        makeFolder(`${container.documents}/data.damaged-1/files`);
        return `${container.documents}/data.damaged-1/files`;
      },
      run: () =>
        createExpoFolderWithLinksRemoval(loadStoredFileStat)(
          `${container.documents}/data.damaged-1`,
        ),
    },
  ],
  [
    'removeDirectory',
    {
      setUp: () => {
        makeFolder(`${container.documents}/backup-work`);
        makeFolder(`${container.documents}/backup-work/files`);
        return `${container.documents}/backup-work/files`;
      },
      run: () =>
        createExpoLeftoverFiles(loadStoredFileStat).removeDirectory(
          `${container.documents}/backup-work`,
        ),
    },
  ],
  [
    'the support data',
    {
      setUp: () => {
        makeFolder(`${container.caches}/support`);
        return `${container.caches}/support`;
      },
      run: () => createExpoSupportDataFiles().removeEmptyDirectory(`${container.caches}/support`),
    },
  ],
];

/** Runs `change` right before the folder at `path` is deleted, after every check of it. */
function beforeDeleteOf(path: string, change: () => void): void {
  const name = path.slice(path.lastIndexOf('/') + 1);
  container.beforeCall = (call) => {
    if (call === `delete ${name}`) change();
  };
}

describe.each(callers)('%s', (_name, { setUp, run }) => {
  beforeEach(() => {
    const platform = jest.requireActual<Platform>('../../../test-support/node-expo-platform');
    container = platform.createNodeContainer();
    mockCurrent.container = container;
    makeFolder(`${container.documents}/data`);
    writeBytes(`${container.documents}/data/home.db`, new Uint8Array([1, 2]));
  });
  afterEach(() => container.remove());

  it('deletes the empty folder', () => {
    const folder = setUp();

    run();

    expect(container.changes).toContain(folder);
    expect([...container.documentEntries(), ...container.cacheEntries()]).toEqual([
      'data',
      'data/home.db',
    ]);
  });

  it('keeps everything in a folder that is filled right before its delete, and fails', () => {
    const folder = setUp();
    beforeDeleteOf(folder, () => {
      makeFolder(`${folder}/sub`);
      writeBytes(`${folder}/sub/new.jpg`, new Uint8Array([7]));
    });

    expect(run).toThrow('file stat removeEmptyDirectory failed');

    expect(readBytesOf(`${folder}/sub/new.jpg`)).toEqual(new Uint8Array([7]));
    expect(container.changes).toEqual([]);
  });

  it('never touches the target of a link that takes the place of the folder', () => {
    const folder = setUp();
    beforeDeleteOf(folder, () => {
      removeTree(folder);
      makeLink(folder, `${container.documents}/data`);
    });

    expect(run).toThrow('file stat removeEmptyDirectory failed');

    // Still readable through the link, so neither the link nor its target is gone.
    expect(readBytesOf(`${folder}/home.db`)).toEqual(new Uint8Array([1, 2]));
    expect(container.changes).toEqual([]);
  });
});
