// Sharing a document (ADR-0060 §6, §9 guard 4; ADR-0044 guards 4 and 6): only a `DocumentCopy` reaches
// the package, with the options of each platform, and no native error text leaves the adapter. The
// copies are real ones in a temp folder; only the platform modules are replaced. Synthetic data.
import { afterAll, beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { isAvailableAsync, shareAsync } from 'expo-sharing';
import { Platform } from 'react-native';

import { createDataLock } from '../../../services/backup/data-lock';
import {
  shareDocumentCopy,
  ShareFailedError,
  shareZip,
} from '../../../services/backup/expo-share-zip';
import { createNobleSha256 } from '../../../services/backup/sha256';
import type { ShareableZip } from '../../../services/backup/shareable-zip';
import {
  makeDocumentCopy,
  type DocumentCopy,
} from '../../../services/documents/make-document-copy';
import {
  makeFolder,
  writeBytes,
  type NodeContainer,
} from '../../../test-support/node-expo-platform';
import { ascii, icc, jfif, syntheticJpeg } from '../../../test-support/synthetic-jpeg';

type NodePlatform = typeof import('../../../test-support/node-expo-platform');

/** The container of the tests; the module mocks below read it on every call. */
const mockCurrent: { container: NodeContainer | null } = { container: null };

jest.mock('expo-sharing', () => ({ isAvailableAsync: jest.fn(), shareAsync: jest.fn() }));
jest.mock('expo', () => {
  const actual = jest.requireActual<typeof import('expo')>('expo');
  return {
    ...actual,
    requireNativeModule: (name: string) => {
      if (name !== 'StoredFileStat') return actual.requireNativeModule(name);
      const platform = jest.requireActual<NodePlatform>('../../../test-support/node-expo-platform');
      if (mockCurrent.container === null) throw new Error('test: no container');
      return platform.createNodeNativeModules(mockCurrent.container)(name);
    },
  };
});
jest.mock('expo-file-system', () => {
  const platform = jest.requireActual<NodePlatform>('../../../test-support/node-expo-platform');
  mockCurrent.container ??= platform.createNodeContainer();
  return platform.createNodeFileSystem(mockCurrent.container);
});
jest.mock('expo-sqlite', () =>
  jest.requireActual<NodePlatform>('../../../test-support/node-expo-platform').createNodeSqlite(),
);

const { createExpoSupportDataFiles } = jest.requireActual<
  typeof import('../../../services/backup/expo-support-data')
>('../../../services/backup/expo-support-data');

const ID = '01890a5d-ac96-774b-bcce-b302099a8057';
const TITLE = 'Dokument teilen';

function container(): NodeContainer {
  if (mockCurrent.container === null) throw new Error('test: no container');
  return mockCurrent.container;
}

/** Counts the calls for random bytes, so every folder name differs. */
let randomCalls = 0;

/** A real copy of one of the stored files. */
async function copyOf(fileType: 'pdf' | 'image' = 'pdf'): Promise<DocumentCopy> {
  const result = await makeDocumentCopy({
    document: { id: ID, kind: 'invoice', filePath: `document/${fileType}`, fileType },
    dataDirectory: `${container().documents}/data`,
    files: createExpoSupportDataFiles(),
    lock: createDataLock(),
    randomValues: (array) => {
      randomCalls += 1;
      array.fill(randomCalls);
    },
    createSha256: createNobleSha256,
    revokeGrants: () => undefined,
    reportError: () => undefined,
  });
  if (!result.ok) throw new Error(`test: no copy, ${result.failure.code}`);
  return result.copy;
}

beforeAll(() => {
  const data = `${container().documents}/data`;
  for (const folder of [data, `${data}/files`, `${data}/files/document`]) makeFolder(folder);
  writeBytes(`${data}/files/document/pdf`, Uint8Array.from(ascii('%PDF-1.7\nsynthetic\n%%EOF\n')));
  writeBytes(
    `${data}/files/document/image`,
    syntheticJpeg({ width: 40, height: 30, metadata: [jfif(), icc()] }),
  );
});

beforeEach(() => {
  jest.restoreAllMocks();
  jest.mocked(isAvailableAsync).mockReset().mockResolvedValue(true);
  jest.mocked(shareAsync).mockReset().mockResolvedValue(undefined);
});

afterAll(() => container().remove());

describe('shareDocumentCopy', () => {
  it.each([
    ['android', 'pdf', { mimeType: 'application/pdf', dialogTitle: TITLE }],
    ['android', 'image', { mimeType: 'image/jpeg', dialogTitle: TITLE }],
    // Never `mimeType` or `UTI` on iOS: the package could put a second copy into the cache.
    ['ios', 'pdf', { dialogTitle: TITLE }],
    ['ios', 'image', { dialogTitle: TITLE }],
  ] as const)('passes the file URL and the options of %s for a %s', async (os, type, options) => {
    jest.replaceProperty(Platform, 'OS', os);
    const copy = await copyOf(type);

    await shareDocumentCopy(copy, TITLE);

    expect(jest.mocked(shareAsync).mock.calls).toEqual([[`file://${copy.path}`, options]]);
  });

  it.each<[string, () => Promise<unknown>]>([
    ['the path of a copy', async () => (await copyOf()).path],
    ['a look-alike object', async () => ({ ...(await copyOf()) })],
    ['two documents in one call', async () => [await copyOf(), await copyOf('image')]],
    ['the stored file', async () => ({ path: `${container().documents}/data/files/document/pdf` })],
    ['a wall photo', async () => `${container().documents}/data/files/photo/${ID}.jpg`],
    ['the database', async () => `${container().documents}/data/home.db`],
    ['nothing', async () => null],
  ])('refuses %s', async (_case, make) => {
    const forced = (await make()) as DocumentCopy;

    await expect(shareDocumentCopy(forced, TITLE)).rejects.toBeInstanceOf(ShareFailedError);
    expect(shareAsync).not.toHaveBeenCalled();
  });

  it('is the only way for a document: the one for ZIPs refuses it', async () => {
    const forced = (await copyOf()) as unknown as ShareableZip;

    await expect(shareZip(forced, TITLE)).rejects.toBeInstanceOf(ShareFailedError);
    expect(shareAsync).not.toHaveBeenCalled();
  });

  it('opens nothing once the user left the page', async () => {
    const signal = { aborted: false };
    jest.mocked(isAvailableAsync).mockImplementation(() => {
      signal.aborted = true;
      return Promise.resolve(true);
    });

    await shareDocumentCopy(await copyOf(), TITLE, signal);

    expect(shareAsync).not.toHaveBeenCalled();
  });

  it('replaces a native error, whose text can name the file, by a fixed code', async () => {
    const copy = await copyOf();
    jest.mocked(shareAsync).mockRejectedValue(new Error(`Failed to share: ${copy.path}`));

    const error: unknown = await shareDocumentCopy(copy, TITLE).catch((reason: unknown) => reason);

    expect(error).toBeInstanceOf(ShareFailedError);
    expect(error).not.toHaveProperty('cause');
    expect(`${String(error)} ${JSON.stringify(error)}`).not.toContain(copy.path);
  });
});
