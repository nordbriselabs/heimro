import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';

import { DocumentViewerError, openPdf, revokeGrants } from '../../modules/document-viewer';
import {
  documentViewerCheckItems,
  OPEN_PDF_MENU_ITEM,
  openSyntheticPdfAndLog,
  REVOKE_GRANTS_MENU_ITEM,
  revokeGrantsAndLog,
  syntheticPdf,
} from '../../modules/document-viewer/check-menu';

// The module needs native code; its wrapper is tested in document-viewer.test.ts.
jest.mock('../../modules/document-viewer', () => ({
  ...jest.requireActual<object>('../../modules/document-viewer'),
  openPdf: jest.fn(),
  revokeGrants: jest.fn(),
}));
jest.mock('expo', () => ({ requireNativeModule: jest.fn() }));
jest.mock('expo-crypto', () => {
  let calls = 0;
  return {
    getRandomValues: (array: Uint8Array) => {
      calls += 1;
      return array.fill(calls);
    },
  };
});

/** What the fake file system did, in order. */
const mockFiles: { operations: string[]; failure: Error | null } = {
  operations: [],
  failure: null,
};
jest.mock('expo-file-system', () => ({
  Paths: { cache: { uri: 'file:///data/user/0/app/cache/' } },
  Directory: class {
    private readonly uri: string;
    constructor(uri: string) {
      this.uri = uri;
    }
    create(options: unknown): void {
      if (mockFiles.failure !== null) throw mockFiles.failure;
      mockFiles.operations.push(`folder ${this.uri} ${JSON.stringify(options)}`);
    }
  },
  File: class {
    private readonly uri: string;
    constructor(uri: string) {
      this.uri = uri;
    }
    create(): void {
      mockFiles.operations.push(`create ${this.uri}`);
    }
    async write(content: string): Promise<void> {
      mockFiles.operations.push(`write ${content.slice(0, 8)}`);
    }
  },
}));

const mockedOpen = jest.mocked(openPdf);
const mockedRevoke = jest.mocked(revokeGrants);

const COPY_PATH = /^\/data\/user\/0\/app\/cache\/document-out\/[0-9a-f]{32}\/Heimro-Dokument\.pdf$/;

let info: jest.SpiedFunction<typeof console.info>;
let warn: jest.SpiedFunction<typeof console.warn>;

beforeEach(() => {
  mockFiles.operations.length = 0;
  mockFiles.failure = null;
  mockedOpen.mockReset();
  mockedOpen.mockResolvedValue(undefined);
  mockedRevoke.mockReset();
  info = jest.spyOn(console, 'info').mockImplementation(() => undefined);
  warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  info.mockRestore();
  warn.mockRestore();
});

describe('documentViewerCheckItems', () => {
  it('are two items, to open and to revoke, that do nothing by themselves', () => {
    expect(documentViewerCheckItems).toEqual([
      { name: OPEN_PDF_MENU_ITEM, callback: openSyntheticPdfAndLog, shouldCollapse: true },
      { name: REVOKE_GRANTS_MENU_ITEM, callback: revokeGrantsAndLog, shouldCollapse: true },
    ]);
    expect(mockedOpen).not.toHaveBeenCalled();
    expect(mockedRevoke).not.toHaveBeenCalled();
  });
});

describe('openSyntheticPdfAndLog', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  /** Taps the item and lets the dev menu close. */
  async function tapAndWait(): Promise<void> {
    const done = openSyntheticPdfAndLog();
    await jest.runAllTimersAsync();
    await done;
  }

  it('opens nothing while the dev menu is still closing', async () => {
    const done = openSyntheticPdfAndLog();
    await jest.advanceTimersByTimeAsync(900);
    expect(mockedOpen).not.toHaveBeenCalled();

    await jest.runAllTimersAsync();
    await done;
    expect(mockedOpen).toHaveBeenCalledTimes(1);
  });

  it('writes a synthetic PDF to a new folder in document-out/ and opens it', async () => {
    await tapAndWait();

    const path = mockedOpen.mock.calls[0]?.[0] ?? '';
    expect(path).toMatch(COPY_PATH);
    expect(mockFiles.operations).toEqual([
      `folder file://${path.slice(0, path.lastIndexOf('/'))} {"intermediates":true}`,
      `create file://${path}`,
      'write %PDF-1.4',
    ]);
    expect(info).toHaveBeenCalledWith('document-viewer check: handed over');
  });

  it('gives every copy a path of its own', async () => {
    await tapAndWait();
    await tapAndWait();

    const paths = mockedOpen.mock.calls.map(([path]) => path);
    expect(new Set(paths).size).toBe(2);
  });

  it('logs the fixed code when the module fails', async () => {
    mockedOpen.mockRejectedValue(new DocumentViewerError('no-viewer'));

    await tapAndWait();

    expect(warn).toHaveBeenCalledWith('document-viewer check: no-viewer');
    expect(info).not.toHaveBeenCalled();
  });

  it('logs no path when the file cannot be written', async () => {
    mockFiles.failure = new Error('cannot write /data/user/0/app/cache');

    await openSyntheticPdfAndLog();

    expect(warn).toHaveBeenCalledWith('document-viewer check: the PDF could not be written');
    expect(mockedOpen).not.toHaveBeenCalled();
  });
});

describe('revokeGrantsAndLog', () => {
  it('revokes and says so', () => {
    revokeGrantsAndLog();

    expect(mockedRevoke).toHaveBeenCalledTimes(1);
    expect(info).toHaveBeenCalledWith(expect.stringContaining('revoked'));
  });

  it('logs the fixed code when revoking fails', () => {
    mockedRevoke.mockImplementation(() => {
      throw new DocumentViewerError('failed');
    });

    revokeGrantsAndLog();

    expect(warn).toHaveBeenCalledWith('document-viewer check: failed');
  });
});

describe('syntheticPdf', () => {
  const pdf = syntheticPdf();

  it('is ASCII with the header and end a PDF needs', () => {
    expect([...pdf].every((character) => character.charCodeAt(0) < 128)).toBe(true);
    expect(pdf.startsWith('%PDF-1.4\n')).toBe(true);
    expect(pdf.endsWith('%%EOF\n')).toBe(true);
  });

  it('has a cross-reference table that points at its objects', () => {
    const start = Number(/startxref\n(\d+)\n/.exec(pdf)?.[1]);
    expect(pdf.slice(start, start + 5)).toBe('xref\n');

    const offsets = [...pdf.slice(start).matchAll(/^(\d{10}) 00000 n $/gm)].map(([, offset]) =>
      Number(offset),
    );
    expect(offsets).toHaveLength(5);
    offsets.forEach((offset, index) => {
      expect(pdf.slice(offset).startsWith(`${index + 1} 0 obj\n`)).toBe(true);
    });
  });

  it('names the true length of its content stream', () => {
    const [, length, content] = /\/Length (\d+) >>\nstream\n([\s\S]*?)\nendstream/.exec(pdf) ?? [];

    expect(content).toHaveLength(Number(length));
  });
});
