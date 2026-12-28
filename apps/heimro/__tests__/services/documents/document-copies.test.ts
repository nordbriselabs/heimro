// The names of the one-time copies of documents and the emptying of `<cache>/document-out/` (ADR-0060
// §9, guard 8 "Names" and guard 9), over real files in a temp folder
// (`test-support/node-expo-platform.ts`). Only the platform modules are replaced. Synthetic data.
import { afterAll, afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { DOCUMENT_KINDS } from '@nordbrise/home-core';
import { Platform as ReactNativePlatform } from 'react-native';

import type { CacheCopyFiles } from '../../../services/backup/cache-copies';
import { removeSharedBackups } from '../../../services/backup/safety-backup-copy';
import { removeSupportData } from '../../../services/backup/support-data';
import { InvalidFileUriError } from '../../../services/database/paths';
import {
  DOCUMENT_COPY_BASE_NAMES,
  documentCopyBaseName,
  DocumentCopiesCleanupFailedError,
  DocumentGrantsRevokeFailedError,
  isDocumentCopyPath,
  removeDocumentCopies,
  removeDocumentCopiesSafely,
} from '../../../services/documents/document-copies';
import {
  makeFolder,
  makeLink,
  readBytesOf,
  removeTree,
  writeBytes,
  type NodeContainer,
} from '../../../test-support/node-expo-platform';

type Platform = typeof import('../../../test-support/node-expo-platform');

/** The container of the tests; the module mocks below read it on every call. */
const mockCurrent: { container: NodeContainer | null } = { container: null };
/** Loads the native `DocumentViewer`; set by the tests of the wiring for the device. */
const mockLoadViewer = jest.fn<() => { revokeGrants(): void }>();

jest.mock('expo', () => {
  const actual = jest.requireActual<typeof import('expo')>('expo');
  return {
    ...actual,
    requireNativeModule: (name: string) => {
      if (name === 'DocumentViewer') return mockLoadViewer();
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

const { createExpoSupportDataFiles } = jest.requireActual<
  typeof import('../../../services/backup/expo-support-data')
>('../../../services/backup/expo-support-data');
const { removeLiveDocumentCopies } = jest.requireActual<
  typeof import('../../../services/documents/expo-document-copies')
>('../../../services/documents/expo-document-copies');

const BYTES = Uint8Array.from([1, 2, 3]);
const COPY_SUFFIXES = ['.pdf', '.pdf.partial', '.jpg', '.jpg.partial'];
const FOLDER = '1'.repeat(32);

const EVERY_COPY_NAME = DOCUMENT_COPY_BASE_NAMES.flatMap((name) =>
  COPY_SUFFIXES.map((suffix) => `${name}${suffix}`),
);

function container(): NodeContainer {
  if (mockCurrent.container === null) throw new Error('test: no container');
  return mockCurrent.container;
}

const inCache = (path: string): string => `${container().caches}/${path}`;

/** Creates `<cache>/<folder>/<random name>/` with one file per name. */
function putCopies(folder: string, names: readonly string[], randomName = FOLDER): void {
  if (!container().cacheEntries().includes(folder)) makeFolder(inCache(folder));
  makeFolder(inCache(`${folder}/${randomName}`));
  for (const name of names) writeBytes(inCache(`${folder}/${randomName}/${name}`), BYTES);
}

const revokeGrants = jest.fn<() => void>();
const reportError = jest.fn<(error: unknown) => void>();

function empty(files: CacheCopyFiles = createExpoSupportDataFiles()): void {
  removeDocumentCopies({ files, revokeGrants, reportError });
}

beforeEach(() => {
  revokeGrants.mockReset();
  reportError.mockReset();
});

afterEach(() => {
  for (const folder of [container().documents, container().caches]) {
    for (const name of createExpoSupportDataFiles().list(folder)) removeTree(`${folder}/${name}`);
  }
});

afterAll(() => container().remove());

describe('DOCUMENT_COPY_BASE_NAMES (guard 9)', () => {
  it('still holds every name an app version ever wrote', () => {
    // Append-only: a name taken out of this list would leave its copies in the cache.
    expect(DOCUMENT_COPY_BASE_NAMES).toEqual([
      'Heimro-Angebot',
      'Heimro-Vertrag',
      'Heimro-Rechnung',
      'Heimro-Anleitung',
      'Heimro-Dokument',
    ]);
    expect(Object.isFrozen(DOCUMENT_COPY_BASE_NAMES)).toBe(true);
  });

  it('is what the kind of a document chooses from, and nothing but the kind', () => {
    expect(DOCUMENT_KINDS.map((kind) => [kind, documentCopyBaseName(kind)])).toEqual([
      ['quote', 'Heimro-Angebot'],
      ['contract', 'Heimro-Vertrag'],
      ['invoice', 'Heimro-Rechnung'],
      ['manual', 'Heimro-Anleitung'],
      ['other', 'Heimro-Dokument'],
    ]);
    // The kind is the only thing it gets, so no title, vendor, amount, date or ID can get in.
    expect(documentCopyBaseName).toHaveLength(1);
  });

  it.each(['', 'warranty', 'Invoice', 'constructor', '__proto__', '../Muster GmbH'])(
    'calls the unknown kind "%s" a document',
    (kind) => {
      expect(documentCopyBaseName(kind)).toBe('Heimro-Dokument');
    },
  );
});

describe('removeDocumentCopies (guard 8, names)', () => {
  it.each(EVERY_COPY_NAME)('deletes %s and the folders', (name) => {
    putCopies('document-out', [name]);

    empty();

    expect(container().cacheEntries()).toEqual([]);
    expect(reportError).not.toHaveBeenCalled();
  });

  it('deletes the copies of every random folder', () => {
    putCopies('document-out', EVERY_COPY_NAME);
    putCopies('document-out', EVERY_COPY_NAME, 'a'.repeat(32));

    empty();

    expect(container().cacheEntries()).toEqual([]);
  });

  it('does nothing without the folder', () => {
    empty();

    expect(container().cacheEntries()).toEqual([]);
  });

  it.each([
    ...DOCUMENT_COPY_BASE_NAMES.flatMap((name) => [
      `${name}.zip`,
      `${name}.zip.partial`,
      `${name}.PDF`,
      `${name}.jpeg`,
      `${name}.partial`,
      `${name}.pdf.partial.partial`,
      name,
    ]),
    'Dachrechnung.pdf',
    'Heimro-Sicherheits-Backup.zip',
  ])('leaves %s and deletes the copy next to it', (name) => {
    putCopies('document-out', [name, 'Heimro-Rechnung.pdf']);

    expect(() => empty()).toThrow(
      expect.objectContaining({ code: 'documentOutFolderUnexpected', reason: 'unknown-entry' }),
    );

    expect(container().cacheEntries()).toEqual([
      'document-out',
      `document-out/${FOLDER}`,
      `document-out/${FOLDER}/${name}`,
    ]);
  });

  it('enters only folders with a 32-hex name and nothing below them', () => {
    putCopies('document-out', ['Heimro-Rechnung.pdf'], 'notes');
    putCopies('document-out', ['Heimro-Rechnung.pdf'], 'A'.repeat(32));
    makeFolder(inCache(`document-out/${FOLDER}`));
    makeFolder(inCache(`document-out/${FOLDER}/Heimro-Rechnung.pdf`));
    writeBytes(inCache(`document-out/${FOLDER}/Heimro-Rechnung.pdf/Heimro-Rechnung.pdf`), BYTES);
    const before = container().cacheEntries();

    expect(() => empty()).toThrow(expect.objectContaining({ reason: 'unknown-entry' }));

    expect(container().cacheEntries()).toEqual(before);
  });

  it('never follows a link: not the folder, a random folder or a file', () => {
    const target = `${container().documents}/target`;
    const name = 'Heimro-Rechnung.pdf';
    makeFolder(target);
    makeFolder(`${target}/${FOLDER}`);
    writeBytes(`${target}/${name}`, BYTES);
    writeBytes(`${target}/${FOLDER}/${name}`, BYTES);
    makeLink(inCache('document-out'), target);
    expect(() => empty()).toThrow(expect.objectContaining({ reason: 'not-a-folder' }));

    removeTree(inCache('document-out'));
    putCopies('document-out', []);
    makeLink(inCache(`document-out/${FOLDER}/${name}`), `${target}/${name}`);
    makeLink(inCache(`document-out/${'2'.repeat(32)}`), target);
    expect(() => empty()).toThrow(expect.objectContaining({ reason: 'unknown-entry' }));

    expect(readBytesOf(`${target}/${name}`)).toEqual(BYTES);
    expect(readBytesOf(`${target}/${FOLDER}/${name}`)).toEqual(BYTES);
  });

  it('names no path in its error', () => {
    putCopies('document-out', ['Dachrechnung.pdf']);

    expect(() => empty()).toThrow(
      /^the folder of the document copies is unexpected: unknown-entry$/,
    );
  });
});

describe('the ZIP kinds', () => {
  it.each([
    ['shared-backup', 'Heimro-Sicherheits-Backup', removeSharedBackups],
    ['support', 'Heimro-Supportdaten-kein-Backup', removeSupportData],
  ] as const)('of %s still know only their two names', (folder, name, remove) => {
    putCopies(
      folder,
      ['.zip', '.zip.partial', ...COPY_SUFFIXES].map((suffix) => name + suffix),
    );

    expect(() => remove(createExpoSupportDataFiles())).toThrow();

    expect(container().cacheEntries()).toEqual(
      [folder, `${folder}/${FOLDER}`]
        .concat(COPY_SUFFIXES.map((suffix) => `${folder}/${FOLDER}/${name}${suffix}`))
        .sort(),
    );
  });
});

describe('revokeGrants', () => {
  it('runs once, before anything is deleted', () => {
    putCopies('document-out', ['Heimro-Vertrag.pdf']);
    const before = container().cacheEntries();
    let atRevoke: string[] = [];
    revokeGrants.mockImplementation(() => {
      atRevoke = container().cacheEntries();
    });

    empty();

    expect(revokeGrants).toHaveBeenCalledTimes(1);
    expect(atRevoke).toEqual(before);
    expect(container().cacheEntries()).toEqual([]);
  });

  it('also runs when the folder is gone, since a grant outlives its file', () => {
    empty();

    expect(revokeGrants).toHaveBeenCalledTimes(1);
  });

  it('does not stop the emptying when it fails, and is reported as a fixed code', () => {
    putCopies('document-out', ['Heimro-Vertrag.pdf']);
    revokeGrants.mockImplementation(() => {
      throw new Error('test: content://secret/path');
    });

    empty();

    expect(container().cacheEntries()).toEqual([]);
    expect(reportError).toHaveBeenCalledTimes(1);
    const [reported] = reportError.mock.calls[0] ?? [];
    expect(reported).toMatchObject({
      name: 'DocumentGrantsRevokeFailedError',
      code: 'documentGrantsRevokeFailed',
    });
    expect(reported).not.toHaveProperty('cause');
    expect(String(reported)).not.toContain('/');
  });

  it('does not stop the emptying when its failure cannot be reported either', () => {
    putCopies('document-out', ['Heimro-Vertrag.pdf']);
    const fail = (): never => {
      throw new Error('test: failed');
    };
    revokeGrants.mockImplementation(fail);
    reportError.mockImplementation(fail);

    empty();

    expect(container().cacheEntries()).toEqual([]);
  });
});

describe('removeLiveDocumentCopies, the wiring for the device', () => {
  it('empties the folder of the app, also inside a flow that must go on', () => {
    putCopies('document-out', EVERY_COPY_NAME);

    removeDocumentCopiesSafely(removeLiveDocumentCopies, reportError);

    expect(container().cacheEntries()).toEqual([]);
    expect(reportError).not.toHaveBeenCalled();
  });

  it('lets such a flow go on when it fails, without the native text', () => {
    putCopies('document-out', ['Dachrechnung.pdf']);

    removeDocumentCopiesSafely(removeLiveDocumentCopies, reportError);

    expect(reportError.mock.calls).toEqual([[new DocumentCopiesCleanupFailedError()]]);
    expect(reportError.mock.calls[0]?.[0]).not.toHaveProperty('cause');
  });

  describe('taking back the read access (ADR-0060 §5)', () => {
    const revokeNative = jest.fn<() => void>();

    beforeEach(() => {
      revokeNative.mockReset();
      mockLoadViewer.mockReset().mockReturnValue({ revokeGrants: revokeNative });
      putCopies('document-out', ['Heimro-Vertrag.pdf']);
    });

    afterEach(() => {
      jest.restoreAllMocks();
    });

    it('calls the module on Android before anything is deleted', () => {
      jest.replaceProperty(ReactNativePlatform, 'OS', 'android');
      const before = container().cacheEntries();
      let atRevoke: string[] = [];
      revokeNative.mockImplementation(() => {
        atRevoke = container().cacheEntries();
      });

      removeLiveDocumentCopies(reportError);

      expect(revokeNative).toHaveBeenCalledTimes(1);
      expect(atRevoke).toEqual(before);
      expect(container().cacheEntries()).toEqual([]);
      expect(reportError).not.toHaveBeenCalled();
    });

    it('does not even load the module on iOS', () => {
      jest.replaceProperty(ReactNativePlatform, 'OS', 'ios');

      removeLiveDocumentCopies(reportError);

      expect(mockLoadViewer).not.toHaveBeenCalled();
      expect(container().cacheEntries()).toEqual([]);
    });

    it.each([
      ['the native call fails', revokeNative],
      ['the module cannot be loaded', mockLoadViewer],
    ])('empties the folder all the same and reports a fixed code when %s', (_case, failing) => {
      jest.replaceProperty(ReactNativePlatform, 'OS', 'android');
      failing.mockImplementation(() => {
        throw new Error('test: content://secret/path');
      });

      removeLiveDocumentCopies(reportError);

      expect(container().cacheEntries()).toEqual([]);
      expect(reportError.mock.calls).toEqual([[new DocumentGrantsRevokeFailedError()]]);
      expect(reportError.mock.calls[0]?.[0]).not.toHaveProperty('cause');
    });
  });
});

describe('isDocumentCopyPath', () => {
  const CACHE = '/data/cache';
  const inFolder = (name: string): string => `${CACHE}/document-out/${FOLDER}/${name}`;

  it.each(EVERY_COPY_NAME)('knows %s if it is finished', (name) => {
    expect(isDocumentCopyPath(CACHE, inFolder(name))).toBe(!name.endsWith('.partial'));
  });

  it.each([
    inFolder('Heimro-Rechnung.zip'),
    inFolder('Dachrechnung.pdf'),
    inFolder('sub/Heimro-Rechnung.pdf'),
    `${CACHE}/document-out/Heimro-Rechnung.pdf`,
    `${CACHE}/document-out/${'A'.repeat(32)}/Heimro-Rechnung.pdf`,
    `${CACHE}/document-out/${'1'.repeat(31)}/Heimro-Rechnung.pdf`,
    `${CACHE}/document-out/../Heimro-Rechnung.pdf`,
    `${CACHE}/shared-backup/${FOLDER}/Heimro-Rechnung.pdf`,
    `/data/files/document-out/${FOLDER}/Heimro-Rechnung.pdf`,
  ])('refuses %s', (path) => {
    expect(isDocumentCopyPath(CACHE, path)).toBe(false);
  });

  it.each(['', inFolder('Heimro-Rechnung.pdf/'), `file://${inFolder('Heimro-Rechnung.pdf')}`])(
    'throws for "%s", which is no plain path to an entry',
    (path) => {
      expect(() => isDocumentCopyPath(CACHE, path)).toThrow(InvalidFileUriError);
    },
  );
});
