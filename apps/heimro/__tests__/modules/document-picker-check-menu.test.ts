import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { Platform } from 'react-native';

import { DocumentPickerError, pickDocument } from '../../modules/document-picker';
import {
  documentPickerCheckItem,
  PICK_MENU_ITEM,
  pickAndLog,
} from '../../modules/document-picker/check-menu';

// The module needs native code; its wrapper is tested in document-picker.test.ts.
jest.mock('../../modules/document-picker', () => ({
  ...jest.requireActual<object>('../../modules/document-picker'),
  pickDocument: jest.fn(),
}));
jest.mock('expo', () => ({ requireNativeModule: jest.fn() }));

const CONTAINER = 'file:///var/mobile/Containers/Data/Application/ABC';
const CACHE_FOLDER = `${CONTAINER}/Library/Caches/DocumentPicker`;
const TMP_FOLDER = `${CONTAINER}/tmp`;
const COPY = '/0f8fad5b-d9cb-469f-a165-70867728950e.bin';

/** The URIs of the files that exist; a folder exists if one lies in it. */
const mockFiles: { uris: string[]; deleteError: Error | null; listError: Error | null } = {
  uris: [],
  deleteError: null,
  listError: null,
};
jest.mock('expo-file-system', () => {
  class File {
    private readonly uri: string;
    constructor(uri: string) {
      this.uri = uri;
    }
    delete(): void {
      if (mockFiles.deleteError !== null) throw mockFiles.deleteError;
      mockFiles.uris = mockFiles.uris.filter((uri) => uri !== this.uri);
    }
  }
  class Directory {
    private readonly uri: string;
    constructor(uri: string) {
      this.uri = uri;
    }
    get exists(): boolean {
      return mockFiles.uris.some((uri) => uri.startsWith(`${this.uri}/`));
    }
    list(): (File | Directory)[] {
      if (mockFiles.listError !== null) throw mockFiles.listError;
      const entries = new Map<string, File | Directory>();
      for (const uri of mockFiles.uris.filter((file) => file.startsWith(`${this.uri}/`))) {
        const [name, ...below] = uri.slice(this.uri.length + 1).split('/');
        const entry = `${this.uri}/${name}`;
        entries.set(entry, below.length === 0 ? new File(entry) : new Directory(entry));
      }
      return [...entries.values()];
    }
  }
  return {
    File,
    Directory,
    Paths: { cache: { uri: 'file:///var/mobile/Containers/Data/Application/ABC/Library/Caches/' } },
  };
});

const mockedPick = jest.mocked(pickDocument);
let info: jest.SpiedFunction<typeof console.info>;
let warn: jest.SpiedFunction<typeof console.warn>;

/** Taps the item, lets the dev menu close and returns every logged line. */
async function tapAndWait(): Promise<string[]> {
  const done = pickAndLog();
  await jest.runAllTimersAsync();
  await done;
  return [...info.mock.calls, ...warn.mock.calls].map(([line]) => String(line));
}

beforeEach(() => {
  jest.useFakeTimers();
  jest.replaceProperty(Platform, 'OS', 'ios');
  mockFiles.uris = [];
  mockFiles.deleteError = null;
  mockFiles.listError = null;
  mockedPick.mockReset();
  mockedPick.mockImplementation(async () => {
    mockFiles.uris.push(`${CACHE_FOLDER}${COPY}`);
    return { kind: 'picked', path: `${CACHE_FOLDER}${COPY}`.slice('file://'.length) };
  });
  info = jest.spyOn(console, 'info').mockImplementation(() => undefined);
  warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('documentPickerCheckItem', () => {
  it('is one item that does nothing by itself', () => {
    expect(documentPickerCheckItem).toEqual({
      name: PICK_MENU_ITEM,
      callback: pickAndLog,
      shouldCollapse: true,
    });
    expect(mockedPick).not.toHaveBeenCalled();
  });
});

describe('pickAndLog', () => {
  it('opens nothing while the dev menu is still closing', async () => {
    const done = pickAndLog();
    await jest.advanceTimersByTimeAsync(900);
    expect(mockedPick).not.toHaveBeenCalled();

    await jest.runAllTimersAsync();
    await done;
    expect(mockedPick).toHaveBeenCalledTimes(1);
  });

  it('deletes the copy again and logs no path, name or size', async () => {
    const lines = await tapAndWait();

    expect(mockFiles.uris).toEqual([]);
    expect(lines).toEqual([
      expect.stringMatching(/^document-picker check: picked and copied after \d+ ms$/),
      'document-picker check: files left in the cache folder: 0',
      'document-picker check: files in tmp/: 0 before, 0 after',
    ]);
  });

  it('shows a copy of the system that stayed behind in tmp/, at any depth', async () => {
    mockFiles.uris = [`${TMP_FOLDER}/other`];
    mockedPick.mockImplementation(async () => {
      mockFiles.uris.push(`${TMP_FOLDER}/app-Inbox/Rechnung.pdf`);
      return { kind: 'cancelled' };
    });

    const lines = await tapAndWait();

    expect(lines[0]).toMatch(/: cancelled after \d+ ms$/);
    expect(lines).toContain('document-picker check: files in tmp/: 1 before, 2 after');
  });

  it('looks at tmp/ on iOS only', async () => {
    jest.replaceProperty(Platform, 'OS', 'android');

    const lines = await tapAndWait();

    expect(lines).toHaveLength(2);
    expect(lines.join()).not.toContain('tmp/');
  });

  it('logs the fixed code when the pick fails, and still counts what is left', async () => {
    mockFiles.uris = [`${CACHE_FOLDER}${COPY}`];
    mockedPick.mockRejectedValue(new DocumentPickerError('unreadable'));

    const lines = await tapAndWait();

    expect(warn).toHaveBeenCalledWith('document-picker check: unreadable');
    expect(lines).toContain('document-picker check: files left in the cache folder: 1');
  });

  it('logs no error text when the copy cannot be deleted or a folder not listed', async () => {
    mockFiles.deleteError = new Error(`cannot delete ${CACHE_FOLDER}${COPY}`);
    mockFiles.listError = new Error(`cannot list ${CACHE_FOLDER}`);

    const lines = await tapAndWait();

    expect(warn).toHaveBeenCalledWith('document-picker check: the copy could not be deleted');
    expect(lines).toContain('document-picker check: files left in the cache folder: unknown');
    expect(lines.join()).not.toContain('Containers');
  });
});
