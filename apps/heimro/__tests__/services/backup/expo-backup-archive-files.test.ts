import { beforeEach, describe, expect, it, jest } from '@jest/globals';

import { createExpoBackupArchiveFiles } from '../../../services/backup/expo-backup-archive-files';
import { createFakeFileStat } from '../../../test-support/fake-file-stat';

/** What the fake of expo-file-system records and returns. */
interface FakePlatform {
  readonly calls: string[];
  availableDiskSpace: number | null;
  /** If set, `File.create` throws it, as expo does for an existing entry. */
  createError: Error | null;
}

// No native module in Jest: expo-file-system is replaced by a fake that records what the
// wiring asks for.
jest.mock('expo-file-system', () => {
  const fake: FakePlatform = { calls: [], availableDiskSpace: null, createError: null };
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
    get availableDiskSpace(): number | null {
      return fake.availableDiskSpace;
    },
  };
  return { __fake: fake, File, FileMode: { ReadOnly: 'r', WriteOnly: 'w' }, Paths };
});

const fake = jest.requireMock<{ __fake: FakePlatform }>('expo-file-system').__fake;

beforeEach(() => {
  fake.calls.length = 0;
  fake.availableDiskSpace = null;
  fake.createError = null;
});

describe('createExpoBackupArchiveFiles', () => {
  it('passes the injected file facts on as they are', () => {
    const fileStat = createFakeFileStat();
    expect(createExpoBackupArchiveFiles(fileStat).fileStat).toBe(fileStat);
  });

  it('reads the free storage from Paths on every call', () => {
    const files = createExpoBackupArchiveFiles(createFakeFileStat());
    expect(files.availableDiskSpace()).toBeNull();
    fake.availableDiskSpace = 123;
    expect(files.availableDiskSpace()).toBe(123);
  });

  it('opens a file read-only through its file URI', () => {
    const files = createExpoBackupArchiveFiles(createFakeFileStat());
    expect(files.openForReading('/doc/data/files/photo/a b.jpg')).toEqual({ mode: 'r' });
    expect(fake.calls).toEqual(['File.open file:///doc/data/files/photo/a%20b.jpg r']);
  });

  it('creates the partial file without overwriting, then opens it write-only', () => {
    const files = createExpoBackupArchiveFiles(createFakeFileStat());
    expect(files.createNew('/doc/backups/manual/1/b.zip.partial')).toEqual({ mode: 'w' });
    expect(fake.calls).toEqual([
      'File.create file:///doc/backups/manual/1/b.zip.partial null',
      'File.open file:///doc/backups/manual/1/b.zip.partial w',
    ]);
  });

  it('opens nothing when the file cannot be created', () => {
    fake.createError = new Error('it exists');
    const files = createExpoBackupArchiveFiles(createFakeFileStat());
    expect(() => files.createNew('/doc/backups/manual/1/b.zip.partial')).toThrow('it exists');
    expect(fake.calls).toHaveLength(1);
  });
});
