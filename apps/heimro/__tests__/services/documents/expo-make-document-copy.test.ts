// The copy of a document and its deletion on leaving the page, wired for the device (#478, ADR-0060 §6
// and §8), over real files in a temp folder and the app's own data lock. Only the platform modules are
// replaced. Synthetic data.
import { afterAll, afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { Platform as ReactNativePlatform } from 'react-native';

import { appDataLock } from '../../../services/backup/data-lock';
import type { DocumentToCopy } from '../../../services/documents/make-document-copy';
import {
  makeFolder,
  readBytesOf,
  removeTree,
  writeBytes,
  type NodeContainer,
} from '../../../test-support/node-expo-platform';
import { ascii } from '../../../test-support/synthetic-jpeg';

type Platform = typeof import('../../../test-support/node-expo-platform');

/** The container of the tests; the module mocks below read it on every call. */
const mockCurrent: { container: NodeContainer | null } = { container: null };
/** The native `revokeGrants` of the viewer. */
const mockRevokeGrants = jest.fn<() => void>();

jest.mock('expo', () => {
  const actual = jest.requireActual<typeof import('expo')>('expo');
  return {
    ...actual,
    requireNativeModule: (name: string) => {
      if (name === 'DocumentViewer') return { revokeGrants: mockRevokeGrants };
      if (name !== 'StoredFileStat') return actual.requireNativeModule(name);
      const platform = jest.requireActual<Platform>('../../../test-support/node-expo-platform');
      if (mockCurrent.container === null) throw new Error('test: no container');
      return platform.createNodeNativeModules(mockCurrent.container)(name);
    },
  };
});
jest.mock('expo-file-system', () => {
  const platform = jest.requireActual<Platform>('../../../test-support/node-expo-platform');
  mockCurrent.container ??= platform.createNodeContainer();
  return platform.createNodeFileSystem(mockCurrent.container);
});
jest.mock('expo-sqlite', () =>
  jest.requireActual<Platform>('../../../test-support/node-expo-platform').createNodeSqlite(),
);
jest.mock('expo-crypto', () => {
  let calls = 0;
  return {
    getRandomValues: (array: Uint8Array) => {
      calls += 1;
      return array.fill(calls);
    },
  };
});

const { makeLiveDocumentCopy } = jest.requireActual<
  typeof import('../../../services/documents/expo-make-document-copy')
>('../../../services/documents/expo-make-document-copy');
const { discardLiveDocumentCopies } = jest.requireActual<
  typeof import('../../../services/documents/expo-document-copies')
>('../../../services/documents/expo-document-copies');

const ID = '01890a5d-ac96-774b-bcce-b302099a8057';
const PDF: DocumentToCopy = {
  id: ID,
  kind: 'contract',
  filePath: `document/${ID}.pdf`,
  fileType: 'pdf',
};
const BYTES = Uint8Array.from(ascii('%PDF-1.7\nsynthetic\n%%EOF\n'));

function container(): NodeContainer {
  if (mockCurrent.container === null) throw new Error('test: no container');
  return mockCurrent.container;
}

const dataFolder = (): string => `${container().documents}/data`;
let logged: jest.Mock;

beforeEach(() => {
  mockRevokeGrants.mockReset();
  jest.replaceProperty(ReactNativePlatform, 'OS', 'android');
  logged = jest.fn();
  jest.spyOn(console, 'error').mockImplementation(logged);
  container().freeBytes = 10_000_000_000;
  for (const folder of ['', '/files', '/files/document']) makeFolder(`${dataFolder()}${folder}`);
  writeBytes(`${dataFolder()}/files/${PDF.filePath}`, BYTES);
});

afterEach(() => {
  jest.restoreAllMocks();
  removeTree(dataFolder());
  if (container().cacheEntries().includes('document-out')) {
    removeTree(`${container().caches}/document-out`);
  }
});

afterAll(() => container().remove());

describe('makeLiveDocumentCopy', () => {
  it('copies the stored file and first takes back the read access to the copy before', async () => {
    const first = await makeLiveDocumentCopy(PDF);
    if (!first.ok) throw new Error(`test: no copy, ${first.failure.code}`);
    let atRevoke: string[] = [];
    mockRevokeGrants.mockImplementation(() => {
      atRevoke = container().cacheEntries();
    });

    const second = await makeLiveDocumentCopy(PDF);

    if (!second.ok) throw new Error(`test: no copy, ${second.failure.code}`);
    expect(second.copy.path).not.toBe(first.copy.path);
    expect(readBytesOf(second.copy.path)).toEqual(BYTES);
    // The native function, so no placeholder: once per copy, while the earlier one still exists.
    expect(mockRevokeGrants).toHaveBeenCalledTimes(2);
    expect(atRevoke.some((path) => first.copy.path.endsWith(path) && path.endsWith('.pdf'))).toBe(
      true,
    );
    expect(logged).not.toHaveBeenCalled();
  });

  it('copies all the same when that fails, and logs a name only', async () => {
    mockRevokeGrants.mockImplementation(() => {
      throw new Error('test: content://secret/path');
    });

    expect((await makeLiveDocumentCopy(PDF)).ok).toBe(true);
    expect(logged.mock.calls).toEqual([
      ['Document copy: an error', { name: 'DocumentGrantsRevokeFailedError' }],
    ]);
  });
});

describe('discardLiveDocumentCopies', () => {
  it('deletes a copy still being made once it is done, after taking back the access', async () => {
    const making = makeLiveDocumentCopy(PDF);
    const discarding = discardLiveDocumentCopies();

    expect((await making).ok).toBe(true);
    await discarding;

    expect(container().cacheEntries()).toEqual([]);
    expect(mockRevokeGrants).toHaveBeenCalledTimes(2);
    expect(readBytesOf(`${dataFolder()}/files/${PDF.filePath}`)).toEqual(BYTES);
  });

  it('waits for the data lock and blocks no write', async () => {
    let release = (): void => undefined;
    const other = appDataLock().runExclusive(
      () => new Promise<void>((resolve) => (release = resolve)),
      { blocksWrites: false },
    );
    const seen: boolean[] = [];
    mockRevokeGrants.mockImplementation(() => {
      seen.push(appDataLock().isBusy(), appDataLock().writesBlocked());
    });

    const discarding = discardLiveDocumentCopies();
    await new Promise<void>((resolve) => setTimeout(() => resolve(), 0));
    expect(mockRevokeGrants).not.toHaveBeenCalled();
    release();
    await other;
    await discarding;

    expect(seen).toEqual([true, false]);
  });

  it('never rejects, and logs a name only, in development builds only', async () => {
    makeFolder(`${container().caches}/document-out`);
    writeBytes(`${container().caches}/document-out/other.txt`, BYTES);

    await discardLiveDocumentCopies();
    jest.replaceProperty(globalThis as unknown as { __DEV__: boolean }, '__DEV__', false);
    await discardLiveDocumentCopies();

    expect(logged.mock.calls).toEqual([
      ['Document copy: an error', { name: 'DocumentCopiesCleanupFailedError' }],
    ]);
  });
});
