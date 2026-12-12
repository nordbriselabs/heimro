import { beforeEach, describe, expect, it, jest } from '@jest/globals';

import { createExpoRestoreMarkerFiles } from '../../../services/backup/expo-restore-marker-files';
import { InvalidFileUriError } from '../../../services/database/paths';
import { createFakeFileStat } from '../../../test-support/fake-file-stat';

/** What the fake of expo-file-system records and returns. */
interface FakePlatform {
  readonly calls: string[];
  documentUri: string;
  /** If set, `File.create` throws it, as expo does for an existing entry. */
  createError: Error | null;
}

// No native module in Jest: expo-file-system is replaced by a fake that records what the
// wiring asks for.
jest.mock('expo-file-system', () => {
  const fake: FakePlatform = { calls: [], documentUri: 'file:///doc', createError: null };
  class File {
    readonly uri: string;
    constructor(uri: string) {
      this.uri = uri;
    }
    create(options?: unknown): void {
      fake.calls.push(`File.create ${this.uri} ${JSON.stringify(options ?? null)}`);
      if (fake.createError !== null) throw fake.createError;
    }
    open(mode: string) {
      fake.calls.push(`File.open ${this.uri} ${mode}`);
      return { mode };
    }
  }
  const Paths = {
    get document() {
      return { uri: fake.documentUri };
    },
  };
  return { __fake: fake, File, FileMode: { ReadOnly: 'r', WriteOnly: 'w' }, Paths };
});

const fake = jest.requireMock<{ __fake: FakePlatform }>('expo-file-system').__fake;

/** Link-safe renames and deletes, recorded instead of done. */
function leftoverFiles() {
  const calls: string[] = [];
  return {
    calls,
    rename: (from: string, to: string) => {
      calls.push(`rename ${from} ${to}`);
    },
    removeFile: (path: string) => {
      calls.push(`remove ${path}`);
    },
  };
}

beforeEach(() => {
  fake.calls.length = 0;
  fake.documentUri = 'file:///doc';
  fake.createError = null;
});

describe('createExpoRestoreMarkerFiles', () => {
  it('names the document directory as a plain path and passes the file facts on', () => {
    const fileStat = createFakeFileStat();
    const files = createExpoRestoreMarkerFiles(fileStat, leftoverFiles());
    expect(files.documentDirectory).toBe('/doc');
    expect(files.fileStat).toBe(fileStat);
  });

  it('refuses a document directory that is no file URI', () => {
    fake.documentUri = 'content://doc';
    expect(() => createExpoRestoreMarkerFiles(createFakeFileStat(), leftoverFiles())).toThrow(
      InvalidFileUriError,
    );
  });

  it('creates the partial file without overwriting, then opens it write-only', () => {
    const files = createExpoRestoreMarkerFiles(createFakeFileStat(), leftoverFiles());
    expect(files.createNew('/doc/restore.json.partial')).toEqual({ mode: 'w' });
    expect(fake.calls).toEqual([
      'File.create file:///doc/restore.json.partial null',
      'File.open file:///doc/restore.json.partial w',
    ]);
  });

  it('opens nothing when the partial file cannot be created', () => {
    fake.createError = new Error('it exists');
    const files = createExpoRestoreMarkerFiles(createFakeFileStat(), leftoverFiles());
    expect(() => files.createNew('/doc/restore.json.partial')).toThrow('it exists');
    expect(fake.calls).toHaveLength(1);
  });

  it('opens the marker read-only', () => {
    const files = createExpoRestoreMarkerFiles(createFakeFileStat(), leftoverFiles());
    expect(files.openForReading('/doc/restore.json')).toEqual({ mode: 'r' });
    expect(fake.calls).toEqual(['File.open file:///doc/restore.json r']);
  });

  it('renames and removes only through the link-safe leftover files', () => {
    const leftover = leftoverFiles();
    const files = createExpoRestoreMarkerFiles(createFakeFileStat(), leftover);
    files.rename('/doc/restore.json.partial', '/doc/restore.json');
    files.removeFile('/doc/restore.json.partial');
    expect(leftover.calls).toEqual([
      'rename /doc/restore.json.partial /doc/restore.json',
      'remove /doc/restore.json.partial',
    ]);
    expect(fake.calls).toEqual([]);
  });
});
