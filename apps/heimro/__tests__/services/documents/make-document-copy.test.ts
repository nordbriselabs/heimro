// The one-time copy of a document (ADR-0060 §6, "The copy"; guard 5 of §9, the part of the copy), over
// real files in a temp folder (`test-support/node-expo-platform.ts`). Only the platform modules are
// replaced. Every document is synthetic bytes.
import { afterAll, afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { DOCUMENT_KINDS, STORAGE_RESERVE_BYTES } from '@nordbrise/home-core';

import { MAX_JPEG_SEGMENTS } from '../../../domain/photos/jpeg-structure';
import { createDataLock, type DataLock } from '../../../services/backup/data-lock';
import { createNobleSha256 } from '../../../services/backup/sha256';
import {
  DOCUMENT_COPY_BASE_NAMES,
  documentCopyBaseName,
  isDocumentCopyPath,
} from '../../../services/documents/document-copies';
import {
  isDocumentCopy,
  makeDocumentCopy,
  type DocumentCopyFiles,
  type DocumentCopyResult,
  type DocumentToCopy,
  type MakeDocumentCopyOptions,
} from '../../../services/documents/make-document-copy';
import { MAX_PDF_BYTES } from '../../../services/documents/verified-pdf';
import {
  makeFolder,
  makeLink,
  readBytesOf,
  removeTree,
  writeBytes,
  type NodeContainer,
} from '../../../test-support/node-expo-platform';
import {
  ascii,
  exif,
  icc,
  jfif,
  M,
  segment,
  syntheticJpeg,
} from '../../../test-support/synthetic-jpeg';

type Platform = typeof import('../../../test-support/node-expo-platform');

/** The container of the tests; the module mocks below read it on every call. */
const mockCurrent: { container: NodeContainer | null } = { container: null };

jest.mock('expo', () => {
  const actual = jest.requireActual<typeof import('expo')>('expo');
  return {
    ...actual,
    requireNativeModule: (name: string) => {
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

const ID = '01890a5d-ac96-774b-bcce-b302099a8057';
const PDF: DocumentToCopy = {
  id: ID,
  kind: 'invoice',
  filePath: `document/${ID}.pdf`,
  fileType: 'pdf',
};
const IMAGE: DocumentToCopy = { ...PDF, filePath: `document/${ID}.jpg`, fileType: 'image' };

const bytesOf = (text: string): Uint8Array => Uint8Array.from(ascii(text));
/** Longer than the header and the end together, so both windows of the check are cut out of it. */
const PDF_BYTES = bytesOf(`%PDF-1.7\n${'synthetic '.repeat(300)}\n%%EOF\n`);
const JPEG_BYTES = syntheticJpeg({ width: 40, height: 30, metadata: [jfif(), icc()] });

function container(): NodeContainer {
  if (mockCurrent.container === null) throw new Error('test: no container');
  return mockCurrent.container;
}

const inDocuments = (path: string): string => `${container().documents}/${path}`;
const inCache = (path: string): string => `${container().caches}/${path}`;
const storedPath = ({ filePath }: DocumentToCopy): string => inDocuments(`data/files/${filePath}`);

/** Stores `bytes` as the file of `document`, like the file service. */
function store(document: DocumentToCopy, bytes: Uint8Array): void {
  writeBytes(storedPath(document), bytes);
}

const revokeGrants = jest.fn<() => void>();
const reportError = jest.fn<(error: unknown) => void>();
/** Counts the calls for random bytes, so every folder name differs. */
let randomCalls = 0;

function makeCopy(
  document: DocumentToCopy,
  files: Partial<DocumentCopyFiles> = {},
  overrides: Partial<MakeDocumentCopyOptions> = {},
): Promise<DocumentCopyResult> {
  // Spread, so a test can replace a part; the getter `fileStat` is read once here.
  const real = createExpoSupportDataFiles();
  return makeDocumentCopy({
    document,
    dataDirectory: inDocuments('data'),
    files: { ...real, ...files },
    lock: createDataLock(),
    randomValues: (array) => {
      randomCalls += 1;
      array.fill(randomCalls);
    },
    createSha256: createNobleSha256,
    revokeGrants,
    reportError,
    ...overrides,
  });
}

/** The copy of a result that must be one. */
function copyOf(result: DocumentCopyResult) {
  if (!result.ok) throw new Error(`test: no copy, ${result.failure.code}`);
  return result.copy;
}

/** The files, not the folders, in the cache. */
const cachedFiles = (): string[] =>
  container()
    .cacheEntries()
    .filter((path) => path.includes('.'));

/** `createNew` whose writes go through `change` first. */
function writingWith(
  change: (bytes: Uint8Array) => Uint8Array,
): Pick<DocumentCopyFiles, 'createNew'> {
  return {
    createNew: (path) => {
      const file = createExpoSupportDataFiles().createNew(path);
      return {
        writeBytes: (bytes) => file.writeBytes(change(bytes)),
        close: () => file.close(),
      };
    },
  };
}

let logs: jest.Mock[];

beforeEach(() => {
  logs = (['log', 'info', 'warn', 'error', 'debug'] as const).map((method) => {
    const spy = jest.fn();
    jest.spyOn(console, method).mockImplementation(spy);
    return spy;
  });
  revokeGrants.mockReset();
  reportError.mockReset();
  container().freeBytes = 10_000_000_000;
  for (const folder of ['data', 'data/files', 'data/files/document']) {
    makeFolder(inDocuments(folder));
  }
});

afterEach(() => {
  const lines = logs.flatMap((spy) => spy.mock.calls);
  for (const folder of [container().documents, container().caches]) {
    for (const name of createExpoSupportDataFiles().list(folder)) removeTree(`${folder}/${name}`);
  }
  jest.restoreAllMocks();
  expect(lines).toEqual([]);
});

afterAll(() => container().remove());

describe('makeDocumentCopy: a copy', () => {
  it.each<[string, DocumentToCopy, Uint8Array, RegExp]>([
    ['a PDF', PDF, PDF_BYTES, /^document-out\/[0-9a-f]{32}\/Heimro-Rechnung\.pdf$/],
    ['a photo', IMAGE, JPEG_BYTES, /^document-out\/[0-9a-f]{32}\/Heimro-Rechnung\.jpg$/],
  ])('copies %s byte for byte and leaves the stored file', async (_, document, bytes, name) => {
    store(document, bytes);

    const copy = copyOf(await makeCopy(document));

    expect(copy).toEqual({
      path: copy.path,
      fileType: document.fileType,
      documentId: document.id,
    });
    expect(copy.path.slice(container().caches.length + 1)).toMatch(name);
    expect(isDocumentCopyPath(container().caches, copy.path)).toBe(true);
    expect(readBytesOf(copy.path)).toEqual(bytes);
    expect(cachedFiles().map(inCache)).toEqual([copy.path]);
    expect(readBytesOf(storedPath(document))).toEqual(bytes);
    expect(reportError).not.toHaveBeenCalled();
  });

  it('gives two paths for two copies, none under data/, and keeps only the last', async () => {
    store(PDF, PDF_BYTES);

    const first = copyOf(await makeCopy(PDF));
    const second = copyOf(await makeCopy(PDF));

    expect(second.path).not.toBe(first.path);
    for (const { path } of [first, second]) expect(path.startsWith(inCache(''))).toBe(true);
    expect(cachedFiles().map(inCache)).toEqual([second.path]);
    // The read access of the earlier copy is taken back each time (ADR-0060 §8).
    expect(revokeGrants).toHaveBeenCalledTimes(2);
  });

  it.each(DOCUMENT_KINDS)('names a copy of the kind %s from the fixed list', async (kind) => {
    store(PDF, PDF_BYTES);

    const { path } = copyOf(await makeCopy({ ...PDF, kind }));

    const baseName = documentCopyBaseName(kind);
    expect(DOCUMENT_COPY_BASE_NAMES).toContain(baseName);
    expect(path.endsWith(`/${baseName}.pdf`)).toBe(true);
    expect(path).not.toContain(ID);
  });

  it('takes the extension from the check, not from the stored name', async () => {
    const document = { ...PDF, filePath: `document/${ID}.jpg` };
    store(document, PDF_BYTES);
    expect(copyOf(await makeCopy(document)).path.endsWith('.pdf')).toBe(true);
  });

  it('is known by its identity, unlike a look-alike, and cannot be changed', async () => {
    store(PDF, PDF_BYTES);

    const copy = copyOf(await makeCopy(PDF));

    expect(isDocumentCopy(copy)).toBe(true);
    expect(Object.isFrozen(copy)).toBe(true);
    for (const other of [{ ...copy }, copy.path, null, undefined]) {
      expect(isDocumentCopy(other)).toBe(false);
    }
  });

  it('gives a file its final name only after the check', async () => {
    store(PDF, PDF_BYTES);
    const rename = jest.fn<DocumentCopyFiles['rename']>((from, to) => {
      expect(from).toBe(`${to}.partial`);
      expect(cachedFiles().map(inCache)).toEqual([from]);
      expect(readBytesOf(from)).toEqual(PDF_BYTES);
      createExpoSupportDataFiles().rename(from, to);
    });

    copyOf(await makeCopy(PDF, { rename }));

    expect(rename).toHaveBeenCalledTimes(1);
  });

  it('checks the content across chunks of any size', async () => {
    const oneByteAtATime = {
      openForReading: (path: string) => {
        const handle = createExpoSupportDataFiles().openForReading(path);
        const { readBytes } = handle;
        return Object.assign(handle, {
          readBytes: (length: number) => readBytes.call(handle, Math.min(length, 7)),
        });
      },
    };
    store(PDF, PDF_BYTES);
    store(IMAGE, JPEG_BYTES);

    expect(readBytesOf(copyOf(await makeCopy(PDF, oneByteAtATime)).path)).toEqual(PDF_BYTES);
    expect(readBytesOf(copyOf(await makeCopy(IMAGE, oneByteAtATime)).path)).toEqual(JPEG_BYTES);
  });

  it('leaves an entry it does not know, reports it and copies all the same', async () => {
    store(PDF, PDF_BYTES);
    makeFolder(inCache('document-out'));
    writeBytes(inCache('document-out/other.txt'), bytesOf('x'));

    const { path } = copyOf(await makeCopy(PDF));

    expect(readBytesOf(path)).toEqual(PDF_BYTES);
    expect(container().cacheEntries()).toContain('document-out/other.txt');
    expect(reportError.mock.calls).toEqual([
      [expect.objectContaining({ code: 'documentCopiesCleanupFailed', step: 'document-out' })],
    ]);
  });
});

describe('makeDocumentCopy: the data lock', () => {
  it('waits for the operation before it, holds the lock and blocks no write', async () => {
    store(PDF, PDF_BYTES);
    const lock = createDataLock();
    let release = (): void => undefined;
    const other = lock.runExclusive(() => new Promise<void>((resolve) => (release = resolve)), {
      blocksWrites: false,
    });
    const seen: boolean[] = [];
    const copying = makeCopy(
      PDF,
      {
        rename: (from, to) => {
          seen.push(lock.isBusy(), lock.writesBlocked());
          createExpoSupportDataFiles().rename(from, to);
        },
      },
      { lock },
    );
    await new Promise<void>((resolve) => setTimeout(() => resolve(), 0));
    expect(revokeGrants).not.toHaveBeenCalled();
    expect(container().cacheEntries()).toEqual([]);

    release();
    await other;
    copyOf(await copying);

    expect(seen).toEqual([true, false]);
    expect(lock.isBusy()).toBe(false);
  });

  /** An operation that holds `lock` until the returned function is called. */
  function occupy(lock: DataLock): () => void {
    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    void lock.runExclusive(() => held, { blocksWrites: false });
    return release;
  }

  it('says that it waits only while another operation holds the lock', async () => {
    store(PDF, PDF_BYTES);
    const phases: string[] = [];
    const onPhase = (phase: string): void => void phases.push(phase);
    const lock = createDataLock();

    copyOf(await makeCopy(PDF, {}, { lock, onPhase }));
    expect(phases).toEqual(['working']);

    phases.length = 0;
    const release = occupy(lock);
    const copying = makeCopy(PDF, {}, { lock, onPhase });
    expect(phases).toEqual(['waiting']);
    release();
    copyOf(await copying);
    expect(phases).toEqual(['waiting', 'working']);
  });

  it('touches nothing if the user left while it waited', async () => {
    store(PDF, PDF_BYTES);
    const lock = createDataLock();
    const release = occupy(lock);
    const signal = { aborted: false };
    const onPhase = jest.fn();
    const copying = makeCopy(PDF, {}, { lock, signal, onPhase });
    signal.aborted = true;
    release();

    expect(await copying).toEqual({ ok: false, failure: { code: 'cancelled' } });
    expect(onPhase.mock.calls).toEqual([['waiting']]);
    expect(revokeGrants).not.toHaveBeenCalled();
    expect(container().cacheEntries()).toEqual([]);
    expect(lock.isBusy()).toBe(false);
  });
});

describe('makeDocumentCopy: no copy', () => {
  /** The outcome is `failure`, no copy is left, and `bytes` are still stored. */
  async function expectNoCopy(
    result: Promise<DocumentCopyResult>,
    failure: object,
    document = PDF,
    bytes = PDF_BYTES,
  ): Promise<void> {
    expect(await result).toEqual({ ok: false, failure });
    expect(container().cacheEntries()).toEqual([]);
    expect(readBytesOf(storedPath(document))).toEqual(bytes);
  }

  it.each<[string, () => void]>([
    ['a missing file', () => undefined],
    ['a folder in its place', () => makeFolder(storedPath(PDF))],
    [
      'a link in its place',
      () => {
        writeBytes(inDocuments('elsewhere.pdf'), PDF_BYTES);
        makeLink(storedPath(PDF), inDocuments('elsewhere.pdf'));
      },
    ],
  ])('refuses %s', async (_, place) => {
    place();
    expect(await makeCopy(PDF)).toEqual({ ok: false, failure: { code: 'file-missing' } });
    expect(container().cacheEntries()).toEqual([]);
  });

  it('refuses a path that leads out of data/files/', async () => {
    writeBytes(inDocuments('data/home.db'), PDF_BYTES);
    expect(await makeCopy({ ...PDF, filePath: '../home.db' })).toEqual({
      ok: false,
      failure: { code: 'file-missing' },
    });
    expect(container().cacheEntries()).toEqual([]);
  });

  // A row from a crafted backup: ADR-0060 §6 never lets a wall photo out.
  it.each<[string, DocumentToCopy, Uint8Array]>([
    ['a wall photo', { ...IMAGE, filePath: `photo/${ID}.jpg` }, JPEG_BYTES],
    ['a PDF among the wall photos', { ...PDF, filePath: `photo/${ID}.pdf` }, PDF_BYTES],
    ['a file in no folder', { ...PDF, filePath: 'document.pdf' }, PDF_BYTES],
    ['a folder with a longer name', { ...PDF, filePath: `document2/${ID}.pdf` }, PDF_BYTES],
  ])('refuses %s, which is no file of a document', async (_, document, bytes) => {
    for (const folder of ['photo', 'document2']) makeFolder(inDocuments(`data/files/${folder}`));
    store(document, bytes);
    await expectNoCopy(makeCopy(document), { code: 'file-missing' }, document, bytes);
  });

  it('refuses a stored file that cannot be looked at', async () => {
    store(PDF, PDF_BYTES);
    const { fileStat } = createExpoSupportDataFiles();
    const failing: DocumentCopyFiles['fileStat'] = {
      realpath: (path) => fileStat.realpath(path),
      lstat: (path) => {
        if (path === storedPath(PDF)) throw new Error(`test: EIO ${path}`);
        return fileStat.lstat(path);
      },
    };
    await expectNoCopy(makeCopy(PDF, { fileStat: failing }), { code: 'io-failed' });
  });

  it.each<[string, DocumentToCopy, Uint8Array]>([
    ['a PDF without a header', PDF, bytesOf('synthetic\n%%EOF')],
    ['a PDF without an end', PDF, bytesOf(`%PDF-1.7\n%%EOF${' '.repeat(2000)}`)],
    ['an empty PDF', PDF, new Uint8Array(0)],
    ['a JPEG as a PDF', PDF, JPEG_BYTES],
    ['a PDF as a photo', IMAGE, PDF_BYTES],
    ['an empty photo', IMAGE, new Uint8Array(0)],
    [
      'a JPEG with an EXIF segment',
      IMAGE,
      syntheticJpeg({ width: 40, height: 30, metadata: [jfif(), exif({ gps: true })] }),
    ],
    [
      'a JPEG with bytes after its end',
      IMAGE,
      syntheticJpeg({ width: 40, height: 30, trailing: [1, 2] }),
    ],
    [
      'a JPEG with more segments than a photo has',
      IMAGE,
      syntheticJpeg({
        width: 40,
        height: 30,
        metadata: new Array<number[]>(MAX_JPEG_SEGMENTS).fill(segment(M.DHT, [])),
      }),
    ],
    // A type of a later version, from a database this version still opens.
    ['a file type it does not know', { ...PDF, fileType: 'video' as 'pdf' }, PDF_BYTES],
    ['a file type named like a property', { ...PDF, fileType: 'toString' as 'pdf' }, PDF_BYTES],
  ])('refuses %s', async (_, document, bytes) => {
    store(document, bytes);
    await expectNoCopy(makeCopy(document), { code: 'content-mismatch' }, document, bytes);
  });

  it('needs the size of the file plus the reserve', async () => {
    store(PDF, PDF_BYTES);
    const bytesNeeded = PDF_BYTES.length + STORAGE_RESERVE_BYTES;
    container().freeBytes = bytesNeeded - 1;
    await expectNoCopy(makeCopy(PDF), {
      code: 'insufficient-storage',
      bytesNeeded,
      bytesAvailable: bytesNeeded - 1,
    });

    container().freeBytes = bytesNeeded;
    copyOf(await makeCopy(PDF));
  });

  it.each([PDF, IMAGE])('refuses a $fileType file over the limit unread', async (document) => {
    store(document, PDF_BYTES);
    const { fileStat } = createExpoSupportDataFiles();
    const sized = (size: number): Partial<DocumentCopyFiles> => ({
      openForReading,
      fileStat: {
        realpath: (path) => fileStat.realpath(path),
        lstat: (path) =>
          path === storedPath(document) ? { type: 'file', size } : fileStat.lstat(path),
      },
    });
    const openForReading = jest.fn(createExpoSupportDataFiles().openForReading);
    // Too large also decides over too little space: freeing some would not help.
    container().freeBytes = 0;

    await expectNoCopy(
      makeCopy(document, sized(MAX_PDF_BYTES + 1)),
      { code: 'too-large', maxBytes: MAX_PDF_BYTES },
      document,
    );
    expect(openForReading).not.toHaveBeenCalled();
    expect(await makeCopy(document, sized(MAX_PDF_BYTES))).toMatchObject({
      failure: { code: 'insufficient-storage' },
    });
  });

  // Changes that keep the header and the end, so only the comparison can find them.
  it.each<[string, Partial<DocumentCopyFiles>]>([
    ['another content', writingWith((bytes) => bytes.map((byte, at) => (at === 20 ? 0 : byte)))],
    [
      'another size',
      writingWith((bytes) => Uint8Array.from([...bytes.slice(0, 20), ...bytes.slice(21)])),
    ],
  ])('refuses a copy with %s', async (_, files) => {
    store(PDF, PDF_BYTES);
    await expectNoCopy(makeCopy(PDF, files), { code: 'copy-differs' });
  });

  it('refuses a stored file whose size changed since it was found', async () => {
    store(PDF, PDF_BYTES);
    const { fileStat } = createExpoSupportDataFiles();
    const stale: DocumentCopyFiles['fileStat'] = {
      realpath: (path) => fileStat.realpath(path),
      lstat: (path) =>
        path === storedPath(PDF)
          ? { type: 'file', size: PDF_BYTES.length + 1 }
          : fileStat.lstat(path),
    };
    await expectNoCopy(makeCopy(PDF, { fileStat: stale }), { code: 'copy-differs' });
  });

  const fail = (): never => {
    throw new Error('test: /secret/path');
  };

  it.each<[string, Partial<DocumentCopyFiles>]>([
    ['an unknown free storage', { availableDiskSpace: () => null }],
    ['a folder that cannot be created', { createDirectory: fail }],
    ['a stored file that cannot be opened', { openForReading: fail }],
    ['a copy that cannot be created', { createNew: fail }],
    ['a failed write', writingWith(fail)],
    ['a failed rename', { rename: fail }],
    [
      'a rename that failed after it moved the file',
      {
        rename: (from, to) => {
          createExpoSupportDataFiles().rename(from, to);
          fail();
        },
      },
    ],
  ])('leaves nothing after %s', async (_, files) => {
    store(PDF, PDF_BYTES);

    await expectNoCopy(makeCopy(PDF, files), { code: 'io-failed' });

    expect(reportError).toHaveBeenCalledTimes(1);
    const [[error]] = reportError.mock.calls as [[Error]];
    expect(error).toMatchObject({ code: 'documentCopyFailed' });
    expect(error).not.toHaveProperty('cause');
    expect(`${String(error)} ${JSON.stringify(error)}`).not.toContain('/');
  });

  it('makes no copy while an earlier one cannot be deleted', async () => {
    store(PDF, PDF_BYTES);
    const first = copyOf(await makeCopy(PDF));

    expect(await makeCopy(PDF, { removeFile: fail })).toEqual({
      ok: false,
      failure: { code: 'io-failed' },
    });

    expect(cachedFiles().map(inCache)).toEqual([first.path]);
    const codes = reportError.mock.calls.map(([error]) => (error as { code: string }).code);
    expect(codes).toEqual(['documentCopiesCleanupFailed']);
    expect(reportError.mock.calls[0]?.[0]).not.toHaveProperty('cause');
  });

  it('writes nothing through a link in place of the folder of the copies', async () => {
    store(PDF, PDF_BYTES);
    makeFolder(inDocuments('elsewhere'));
    makeLink(inCache('document-out'), inDocuments('elsewhere'));

    expect(await makeCopy(PDF)).toEqual({ ok: false, failure: { code: 'io-failed' } });

    expect(createExpoSupportDataFiles().list(inDocuments('elsewhere'))).toEqual([]);
  });

  it('keeps the first failure if the clean-up fails too, and leaves no final name', async () => {
    store(PDF, PDF_BYTES);

    expect(
      await makeCopy(PDF, { ...writingWith((bytes) => bytes.slice(1)), removeFile: fail }),
    ).toEqual({ ok: false, failure: { code: 'copy-differs' } });

    expect(cachedFiles()).toEqual([expect.stringMatching(/\.pdf\.partial$/)]);
    expect(reportError.mock.calls).toEqual([
      [expect.objectContaining({ code: 'documentCopiesCleanupFailed' })],
    ]);
    // The next copy deletes what stayed.
    const { path } = copyOf(await makeCopy(PDF));
    expect(cachedFiles().map(inCache)).toEqual([path]);
  });

  it('gives its outcome also if reporting fails', async () => {
    store(PDF, PDF_BYTES);
    reportError.mockImplementation(fail);
    await expectNoCopy(makeCopy(PDF, { createNew: fail }), { code: 'io-failed' });
  });
});
