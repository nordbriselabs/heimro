import { beforeEach, describe, expect, it, jest } from '@jest/globals';

import { FileStatUnavailableError } from '../../../modules/stored-file-stat';
import { createExpoBackupSnapshotFiles } from '../../../services/backup/expo-backup-snapshot-files';

/** What the fakes of `expo` and `expo-file-system` record and return. */
interface FakePlatform {
  readonly calls: string[];
  /** If set, `requireNativeModule` throws it instead of returning the module. */
  loadError: Error | null;
  /** What the native `lstat` returns for every path. */
  lstatResult: unknown;
  availableDiskSpace: number | null;
}

// No native modules in Jest: `expo` hands out a recording stand-in for `StoredFileStat`, and
// expo-file-system a stand-in for what the wiring and `expo-database-files.ts` use.
jest.mock('expo', () => {
  const fake: FakePlatform = {
    calls: [],
    loadError: null,
    lstatResult: null,
    availableDiskSpace: null,
  };
  return {
    requireNativeModule: (name: string) => {
      fake.calls.push(`requireNativeModule ${name}`);
      if (fake.loadError !== null) throw fake.loadError;
      return {
        lstat: (path: string) => {
          fake.calls.push(`lstat ${path}`);
          return fake.lstatResult;
        },
        realpath: (path: string) => path,
        unlink: (path: string) => {
          fake.calls.push(`unlink ${path}`);
        },
      };
    },
    __fake: fake,
  };
});

jest.mock('expo-file-system', () => {
  const { __fake: fake } = jest.requireMock<{ __fake: FakePlatform }>('expo');
  class File {
    readonly uri: string;
    constructor(uri: string) {
      this.uri = uri;
    }
    rename(name: string): void {
      fake.calls.push(`File.rename ${this.uri} ${name}`);
    }
  }
  const Paths = {
    get availableDiskSpace(): number | null {
      return fake.availableDiskSpace;
    },
    info: (uri: string) => {
      fake.calls.push(`Paths.info ${uri}`);
      const exists = uri.endsWith('.partial');
      return { exists, isDirectory: exists ? false : null };
    },
  };
  return { File, Directory: File, Paths };
});

const fake = jest.requireMock<{ __fake: FakePlatform }>('expo').__fake;

const DOCUMENTS = '/var/mobile/App/Documents';
const WORK = `${DOCUMENTS}/backup-work`;

beforeEach(() => {
  fake.calls.length = 0;
  fake.loadError = null;
  fake.lstatResult = null;
  fake.availableDiskSpace = 7_000_000;
});

describe('createExpoBackupSnapshotFiles', () => {
  it('does not load the native module until a backup asks for a file fact', () => {
    const files = createExpoBackupSnapshotFiles(DOCUMENTS);

    expect(files.availableBytes()).toBe(7_000_000);
    expect(fake.calls).toEqual([]);

    expect(files.exists(`${WORK}/database.sqlite-wal`)).toBe(false);
    expect(fake.calls).toEqual([
      'requireNativeModule StoredFileStat',
      `lstat ${WORK}/database.sqlite-wal`,
    ]);
  });

  it('passes a load failure of the module on to the backup', () => {
    fake.loadError = new Error('no native module in this build');

    expect(() => createExpoBackupSnapshotFiles(DOCUMENTS).exists(`${WORK}/x`)).toThrow(
      FileStatUnavailableError,
    );
  });

  it('renames through expo-file-system and removes with the native unlink (#577)', () => {
    fake.lstatResult = { type: 'file', size: 1 };
    const files = createExpoBackupSnapshotFiles(DOCUMENTS);

    files.rename(`${WORK}/database.sqlite.partial`, `${WORK}/database.sqlite`);
    files.remove(`${WORK}/database.sqlite.partial`);

    expect(fake.calls).toContain(
      `File.rename file://${encodeURI(WORK)}/database.sqlite.partial database.sqlite`,
    );
    expect(fake.calls.at(-1)).toBe(`unlink ${WORK}/database.sqlite.partial`);
  });
});
