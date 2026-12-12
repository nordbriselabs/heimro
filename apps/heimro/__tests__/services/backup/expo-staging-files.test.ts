import { beforeEach, describe, expect, it, jest } from '@jest/globals';

import { createExpoStagingFiles } from '../../../services/backup/expo-staging-files';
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
  class Directory {
    readonly uri: string;
    constructor(uri: string) {
      this.uri = uri;
    }
    create(options?: unknown): void {
      fake.calls.push(`Directory.create ${this.uri} ${JSON.stringify(options ?? null)}`);
    }
  }
  const Paths = {
    get document() {
      return { uri: fake.documentUri };
    },
  };
  return { __fake: fake, Directory, File, FileMode: { WriteOnly: 'w' }, Paths };
});

const fake = jest.requireMock<{ __fake: FakePlatform }>('expo-file-system').__fake;

beforeEach(() => {
  fake.calls.length = 0;
  fake.documentUri = 'file:///doc';
  fake.createError = null;
});

describe('createExpoStagingFiles', () => {
  it('names the document directory as a plain path and passes the file facts on', () => {
    const fileStat = createFakeFileStat();
    const files = createExpoStagingFiles(fileStat);
    expect(files.documentDirectory).toBe('/doc');
    expect(files.fileStat).toBe(fileStat);
  });

  it('refuses a document directory that is no file URI', () => {
    fake.documentUri = 'content://doc';
    expect(() => createExpoStagingFiles(createFakeFileStat())).toThrow(InvalidFileUriError);
  });

  it('creates a folder without intermediates and never idempotently', () => {
    createExpoStagingFiles(createFakeFileStat()).createDirectory('/doc/restore-staging');
    expect(fake.calls).toEqual([
      'Directory.create file:///doc/restore-staging {"intermediates":false,"idempotent":false}',
    ]);
  });

  it('creates a target without overwriting, then opens it write-only', () => {
    const files = createExpoStagingFiles(createFakeFileStat());
    expect(files.createNew('/doc/restore-staging/files/photo/a b.jpg')).toEqual({ mode: 'w' });
    expect(fake.calls).toEqual([
      'File.create file:///doc/restore-staging/files/photo/a%20b.jpg null',
      'File.open file:///doc/restore-staging/files/photo/a%20b.jpg w',
    ]);
  });

  it('opens nothing when the target cannot be created', () => {
    fake.createError = new Error('it exists');
    const files = createExpoStagingFiles(createFakeFileStat());
    expect(() => files.createNew('/doc/restore-staging/home.db')).toThrow('it exists');
    expect(fake.calls).toHaveLength(1);
  });
});
