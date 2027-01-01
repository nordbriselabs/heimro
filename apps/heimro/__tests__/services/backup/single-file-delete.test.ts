// Every delete of a single file (#577) as it is wired for the device, over real files, folders and links of
// Node in a temp folder: the moment between the last check of a file and its delete. Synthetic data.
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';

import { FileStatUnavailableError, loadStoredFileStat } from '../../../modules/stored-file-stat';
import { createExpoBackupSnapshotFiles } from '../../../services/backup/expo-backup-snapshot-files';
import { createExpoLeftoverFiles } from '../../../services/backup/expo-leftover-files';
import { createExpoSupportDataFiles } from '../../../services/backup/expo-support-data';
import {
  createExpoDatabaseFiles,
  NotARegularFileError,
} from '../../../services/database/expo-database-files';
import {
  makeFolder,
  makeLink,
  readBytesOf,
  removeTree,
  writeBytes,
  type NodeContainer,
} from '../../../test-support/node-expo-platform';

type Platform = typeof import('../../../test-support/node-expo-platform');

const mockCurrent: { container: NodeContainer | null; isModuleMissing: boolean } = {
  container: null,
  isModuleMissing: false,
};

jest.mock('expo', () => ({
  requireNativeModule: (name: string) => {
    const platform = jest.requireActual<Platform>('../../../test-support/node-expo-platform');
    if (mockCurrent.container === null) throw new Error('test: no container');
    if (mockCurrent.isModuleMissing) throw new Error('test: no native module');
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

const NAME = 'old.zip.partial';

let container: NodeContainer;

/** A caller of the delete, with the file it deletes. */
interface Caller {
  /** The folder the file is in; the test creates both. */
  readonly folder: () => string;
  readonly run: (path: string) => unknown;
}

const callers: [string, Caller][] = [
  [
    'removeFile of the leftover cleanup',
    {
      folder: () => `${container.documents}/backup-work`,
      run: (path) => createExpoLeftoverFiles(loadStoredFileStat).removeFile(path),
    },
  ],
  [
    'removeDirectory of the leftover cleanup',
    {
      folder: () => `${container.documents}/backup-work`,
      run: () =>
        createExpoLeftoverFiles(loadStoredFileStat).removeDirectory(
          `${container.documents}/backup-work`,
        ),
    },
  ],
  [
    'the working copy of a backup',
    {
      folder: () => `${container.documents}/backup-work`,
      run: (path) => createExpoBackupSnapshotFiles(container.documents).remove(path),
    },
  ],
  [
    'the support data',
    {
      folder: () => `${container.caches}/support`,
      run: (path) => createExpoSupportDataFiles().removeFile(path),
    },
  ],
];

/** Runs `change` right before the file at `path` is deleted, after every check of it. */
function beforeDeleteOf(path: string, change: () => void): void {
  const name = path.slice(path.lastIndexOf('/') + 1);
  container.beforeCall = (call) => {
    // `delete` is what expo-file-system's `File.delete()` would report.
    if (call === `unlink ${name}` || call === `delete ${name}`) change();
  };
}

/** What `run` throws. */
function errorOf(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error('test: nothing thrown');
}

beforeEach(() => {
  const platform = jest.requireActual<Platform>('../../../test-support/node-expo-platform');
  container = platform.createNodeContainer();
  mockCurrent.container = container;
  mockCurrent.isModuleMissing = false;
  makeFolder(`${container.documents}/data`);
  writeBytes(`${container.documents}/data/home.db`, new Uint8Array([1, 2]));
});
afterEach(() => container.remove());

describe.each(callers)('%s', (_name, { folder, run }) => {
  let path: string;

  beforeEach(() => {
    makeFolder(folder());
    path = `${folder()}/${NAME}`;
    writeBytes(path, new Uint8Array([3]));
  });

  it('deletes the file', () => {
    run(path);

    expect(container.changes[0]).toBe(path);
    expect([...container.documentEntries(), ...container.cacheEntries()].join()).not.toContain(
      NAME,
    );
  });

  it('keeps a folder that takes the place of the file, and fails without a path', () => {
    beforeDeleteOf(path, () => {
      removeTree(path);
      makeFolder(path);
      writeBytes(`${path}/new.jpg`, new Uint8Array([7]));
    });

    const error = errorOf(() => run(path));

    expect(error).toMatchObject({ code: 'fileStatFailed', message: 'file stat unlink failed' });
    expect(error).not.toHaveProperty('cause');
    expect(readBytesOf(`${path}/new.jpg`)).toEqual(new Uint8Array([7]));
    expect(container.changes).toEqual([]);
  });

  it.each([
    ['a folder', 'data'],
    ['a file', 'data/home.db'],
  ])('never touches the target of a link to %s that takes the place of the file', (_to, target) => {
    beforeDeleteOf(path, () => {
      removeTree(path);
      makeLink(path, `${container.documents}/${target}`);
    });

    run(path);

    expect(readBytesOf(`${container.documents}/data/home.db`)).toEqual(new Uint8Array([1, 2]));
    // Only the link itself is gone.
    expect(container.changes[0]).toBe(path);
  });

  it('deletes nothing if the native module cannot be loaded', () => {
    mockCurrent.isModuleMissing = true;

    expect(() => run(path)).toThrow(FileStatUnavailableError);

    expect(readBytesOf(path)).toEqual(new Uint8Array([3]));
  });
});

describe('the database start', () => {
  const copy = () => `${container.documents}/snapshots/pre-migration-0-1-1.db`;

  beforeEach(() => {
    makeFolder(`${container.documents}/snapshots`);
    // It may load no native module of ours (ADR-0025 §2, ADR-0046 §1).
    mockCurrent.isModuleMissing = true;
  });

  it('deletes an old copy without the native module', () => {
    writeBytes(copy(), new Uint8Array([3]));

    createExpoDatabaseFiles().remove(copy());

    expect(container.documentEntries()).toEqual(['data', 'data/home.db', 'snapshots']);
  });

  it('refuses a folder in its place and keeps what is in it', () => {
    makeFolder(copy());
    writeBytes(`${copy()}/new.jpg`, new Uint8Array([7]));

    expect(() => createExpoDatabaseFiles().remove(copy())).toThrow(NotARegularFileError);

    expect(readBytesOf(`${copy()}/new.jpg`)).toEqual(new Uint8Array([7]));
  });
});
