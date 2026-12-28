// The one adapter of the module `document-viewer` (ADR-0060 §5, §9 guard 6), over the real wrapper of
// the module and real copies in a temp folder. Only the platform modules are replaced. Synthetic data.
import { afterAll, beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { Platform } from 'react-native';

import { createDataLock } from '../../../services/backup/data-lock';
import { createNobleSha256 } from '../../../services/backup/sha256';
import {
  confirmOpeningDocument,
  type DocumentOpenConfirmation,
} from '../../../services/documents/document-open-confirmation';
import { openPdfCopy, revokeGrants } from '../../../services/documents/expo-document-viewer';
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
/** What the fake native viewer was asked for, and what it fails with. */
const mockViewer: { calls: string[]; failure: Error | null } = { calls: [], failure: null };

jest.mock('expo', () => {
  const actual = jest.requireActual<typeof import('expo')>('expo');
  const called = (call: string): void => {
    mockViewer.calls.push(call);
    if (mockViewer.failure !== null) throw mockViewer.failure;
  };
  return {
    ...actual,
    requireNativeModule: (name: string) => {
      if (name === 'DocumentViewer') {
        return {
          openPdf: async (path: string) => called(`openPdf ${path}`),
          revokeGrants: () => called('revokeGrants'),
        };
      }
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
const OTHER_ID = '01890a5d-ac96-774b-bcce-b302099a8058';
const CONTENT = {
  pdf: Uint8Array.from(ascii('%PDF-1.7\nsynthetic\n%%EOF\n')),
  image: syntheticJpeg({ width: 40, height: 30, metadata: [jfif(), icc()] }),
};
const FAILED = { ok: false, code: 'failed' };

function container(): NodeContainer {
  if (mockCurrent.container === null) throw new Error('test: no container');
  return mockCurrent.container;
}

/** Counts the calls for random bytes, so every folder name differs. */
let randomCalls = 0;

/** A real copy of one of the stored files. */
async function copyOf(fileType: 'pdf' | 'image' = 'pdf', id = ID): Promise<DocumentCopy> {
  const filePath = `document/${fileType}`;
  const result = await makeDocumentCopy({
    document: { id, kind: 'invoice', filePath, fileType },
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

/** What the confirmed notice for the document `id` creates. */
async function confirmed(id = ID): Promise<DocumentOpenConfirmation> {
  const texts = { title: 't', message: 'm', confirm: 'c', cancel: 'x' };
  const confirmation = await confirmOpeningDocument(id, texts, (dialog) => {
    const button = dialog.buttons.find(({ style }) => style === 'default');
    return Promise.resolve(button?.choice ?? dialog.dismissChoice);
  });
  if (confirmation === null) throw new Error('test: not confirmed');
  return confirmation;
}

/** A native error as Expo hands it to JS, whose texts name the path and the URI. */
function nativeError(code: string, path: string): Error {
  const message = `rejected: ${path} content://app.documentviewer${path}`;
  return Object.assign(new Error(message, { cause: new Error(path) }), { code });
}

beforeAll(() => {
  const data = `${container().documents}/data`;
  for (const folder of [data, `${data}/files`, `${data}/files/document`]) makeFolder(folder);
  writeBytes(`${data}/files/document/pdf`, CONTENT.pdf);
  writeBytes(`${data}/files/document/image`, CONTENT.image);
});

beforeEach(() => {
  jest.restoreAllMocks();
  mockViewer.calls.length = 0;
  mockViewer.failure = null;
});

afterAll(() => container().remove());

describe('openPdfCopy on Android', () => {
  beforeEach(() => {
    jest.replaceProperty(Platform, 'OS', 'android');
  });

  it('opens the copy of a PDF after the confirmation', async () => {
    const copy = await copyOf();

    expect(await openPdfCopy(copy, await confirmed())).toEqual({ ok: true });
    expect(mockViewer.calls).toEqual([`openPdf ${copy.path}`]);
  });

  it.each([
    ['no confirmation', null],
    ['a forged one', { documentId: ID }],
  ])('opens nothing with %s', async (_case, forged) => {
    const confirmation = forged as unknown as DocumentOpenConfirmation | null;

    expect(await openPdfCopy(await copyOf(), confirmation)).toEqual(FAILED);
    expect(mockViewer.calls).toEqual([]);
  });

  it('opens nothing a second time with the same confirmation, not even a new copy', async () => {
    const confirmation = await confirmed();
    await openPdfCopy(await copyOf(), confirmation);

    expect(await openPdfCopy(await copyOf(), confirmation)).toEqual(FAILED);
    expect(mockViewer.calls).toHaveLength(1);
  });

  it('opens only one of two calls at the same time', async () => {
    const copy = await copyOf();
    const confirmation = await confirmed();

    const results = await Promise.all([
      openPdfCopy(copy, confirmation),
      openPdfCopy(copy, confirmation),
    ]);

    expect(results).toEqual([{ ok: true }, FAILED]);
    expect(mockViewer.calls).toHaveLength(1);
  });

  it('opens nothing with the confirmation of another document, and uses that one up', async () => {
    const confirmation = await confirmed(OTHER_ID);

    expect(await openPdfCopy(await copyOf(), confirmation)).toEqual(FAILED);
    expect(await openPdfCopy(await copyOf('pdf', OTHER_ID), confirmation)).toEqual(FAILED);
    expect(mockViewer.calls).toEqual([]);
  });

  it('uses the confirmation up when the module refuses', async () => {
    const copy = await copyOf();
    const confirmation = await confirmed();
    mockViewer.failure = nativeError('ERR_DOCUMENT_VIEWER_NO_VIEWER', copy.path);
    await openPdfCopy(copy, confirmation);
    mockViewer.failure = null;

    expect(await openPdfCopy(copy, confirmation)).toEqual(FAILED);
    expect(mockViewer.calls).toHaveLength(1);
  });
});

describe('openPdfCopy on iOS', () => {
  it('needs no confirmation, since the copy goes to no other app', async () => {
    jest.replaceProperty(Platform, 'OS', 'ios');
    const copy = await copyOf();

    expect(await openPdfCopy(copy, null)).toEqual({ ok: true });
    expect(mockViewer.calls).toEqual([`openPdf ${copy.path}`]);
  });
});

describe.each(['android', 'ios'] as const)('openPdfCopy on %s', (os) => {
  beforeEach(() => {
    jest.replaceProperty(Platform, 'OS', os);
  });

  it.each<[string, () => Promise<unknown>]>([
    ['a path', async () => (await copyOf()).path],
    ['a look-alike object', async () => ({ ...(await copyOf()) })],
    ['the copy of a photo', () => copyOf('image')],
    ['nothing', () => Promise.resolve(null)],
  ])('refuses %s without calling the module', async (_case, make) => {
    const value = (await make()) as DocumentCopy;

    expect(await openPdfCopy(value, await confirmed())).toEqual({
      ok: false,
      code: 'refused-path',
    });
    expect(mockViewer.calls).toEqual([]);
  });

  it.each([
    ['ERR_DOCUMENT_VIEWER_NO_VIEWER', 'no-viewer'],
    ['ERR_DOCUMENT_VIEWER_CANNOT_PREVIEW', 'cannot-preview'],
    ['ERR_DOCUMENT_VIEWER_REFUSED_PATH', 'refused-path'],
    ['ERR_DOCUMENT_VIEWER_FAILED', 'failed'],
    ['ERR_UNEXPECTED', 'failed'],
  ])('gives the native %s, whose text names the path, as %s only', async (native, code) => {
    const copy = await copyOf();
    mockViewer.failure = nativeError(native, copy.path);

    // `toStrictEqual`: nothing but the code, no message and no cause.
    expect(await openPdfCopy(copy, await confirmed())).toStrictEqual({ ok: false, code });
  });
});

describe('revokeGrants', () => {
  it('takes the read access back on Android', () => {
    jest.replaceProperty(Platform, 'OS', 'android');

    revokeGrants();

    expect(mockViewer.calls).toEqual(['revokeGrants']);
  });

  it('does nothing on iOS', () => {
    jest.replaceProperty(Platform, 'OS', 'ios');

    revokeGrants();

    expect(mockViewer.calls).toEqual([]);
  });

  it('throws a fixed code only', () => {
    jest.replaceProperty(Platform, 'OS', 'android');
    mockViewer.failure = nativeError('ERR_UNEXPECTED', '/cache/document-out');
    let thrown: unknown;
    try {
      revokeGrants();
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toMatchObject({ code: 'failed', message: 'document viewer: failed' });
    expect(thrown).not.toHaveProperty('cause');
  });
});
