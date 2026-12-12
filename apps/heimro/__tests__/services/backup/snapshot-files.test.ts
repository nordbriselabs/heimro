import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import {
  createBackupSnapshot,
  DatabaseError,
  type BackupSnapshotFiles,
  type CreateBackupSnapshotOptions,
  type SnapshotFiles,
  type SyncDatabase,
} from '@nordbrise/home-core';

import {
  FileStatFailedError,
  FileStatPathRefusedError,
  FileStatUnavailableError,
} from '../../../modules/stored-file-stat';
import {
  createBackupSnapshotFiles,
  FreeStorageUnknownError,
  OutsideBackupWorkError,
  RemoveNotAFileError,
  StoredFilesUnsafeError,
} from '../../../services/backup/snapshot-files';
import type { FileStat } from '../../../services/files/file-stat';
import {
  createFakeFileStat,
  FakeFileStatError,
  type FakeFileStat,
} from '../../../test-support/fake-file-stat';

// The document directory as iOS hands it out: `/var` is a link to `/private/var`, so every path
// below goes through a link above `data/files/`, which the adapter must accept.
const DOCUMENTS = '/var/mobile/App/Documents';
const REAL_DOCUMENTS = '/private/var/mobile/App/Documents';
const FILES = `${DOCUMENTS}/data/files`;
const REAL_FILES = `${REAL_DOCUMENTS}/data/files`;
const WORK = `${DOCUMENTS}/backup-work`;
const PHOTO = 'photo/0194f3a2-7c1e-7abc-8def-0123456789ab.jpg';

let fake: FakeFileStat;
let copyFiles: {
  rename: jest.Mock<SnapshotFiles['rename']>;
  remove: jest.Mock<SnapshotFiles['remove']>;
};
let freeBytes: number | null;

function adapter(loadFileStat: () => FileStat = () => fake): BackupSnapshotFiles {
  return createBackupSnapshotFiles({
    documentDirectory: DOCUMENTS,
    loadFileStat,
    availableDiskSpace: () => freeBytes,
    copyFiles,
  });
}

beforeEach(() => {
  fake = createFakeFileStat();
  fake.addDirectory(`${REAL_DOCUMENTS}/data/files/photo`);
  fake.addDirectory(`${REAL_DOCUMENTS}/backup-work`);
  fake.addSymlink('/var', '/private/var');
  copyFiles = { rename: jest.fn(), remove: jest.fn() };
  freeBytes = 5_000_000_000;
});

describe('storedFileSize', () => {
  it('gives the size of a regular file, through a link above data/files/', () => {
    fake.addFile(`${REAL_FILES}/${PHOTO}`, 1234);

    expect(adapter().storedFileSize(PHOTO)).toBe(1234);
    expect(fake.calls).toEqual([
      `lstat ${FILES}`,
      `realpath ${FILES}`,
      `lstat ${FILES}/photo`,
      `lstat ${FILES}/${PHOTO}`,
      `realpath ${FILES}/${PHOTO}`,
    ]);
  });

  it('gives the size of a file directly in data/files/ and of an empty file', () => {
    fake.addFile(`${REAL_FILES}/empty.txt`, 0);

    expect(adapter().storedFileSize('empty.txt')).toBe(0);
  });

  it('gives null for a missing data/files/, without any realpath call', () => {
    fake = createFakeFileStat();
    fake.addDirectory(`${DOCUMENTS}/data`);

    expect(adapter().storedFileSize(PHOTO)).toBeNull();
    expect(fake.calls).toEqual([`lstat ${FILES}`]);
  });

  it('gives null for a missing file, without a realpath call on it', () => {
    expect(adapter().storedFileSize(PHOTO)).toBeNull();
    expect(fake.calls).not.toContain(`realpath ${FILES}/${PHOTO}`);
  });

  it('gives null for a link as last component, dangling or not, and never follows it', () => {
    fake.addFile(`${REAL_DOCUMENTS}/elsewhere.jpg`, 10);
    fake.addSymlink(`${REAL_FILES}/photo/linked.jpg`, `${REAL_DOCUMENTS}/elsewhere.jpg`);
    fake.addSymlink(`${REAL_FILES}/photo/dangling.jpg`, `${REAL_DOCUMENTS}/none.jpg`);
    const files = adapter();

    expect(files.storedFileSize('photo/linked.jpg')).toBeNull();
    expect(files.storedFileSize('photo/dangling.jpg')).toBeNull();
    expect(fake.calls.filter((call) => call.startsWith('realpath'))).toEqual([
      `realpath ${FILES}`,
      `realpath ${FILES}`,
    ]);
  });

  it('gives null for a file below a linked folder, and does not check the file', () => {
    fake.addFile(`${REAL_DOCUMENTS}/outside/x.jpg`, 10);
    fake.addSymlink(`${REAL_FILES}/linked`, '../../outside');

    expect(adapter().storedFileSize('linked/x.jpg')).toBeNull();
    expect(fake.calls).not.toContain(`lstat ${FILES}/linked/x.jpg`);
  });

  it.each([
    ['missing', (): void => undefined],
    ['a file', (): void => fake.addFile(`${REAL_FILES}/a`, 5)],
    ['a link', (): void => fake.addSymlink(`${REAL_FILES}/a`, 'photo')],
    ['another type', (): void => fake.addOther(`${REAL_FILES}/a`)],
  ])('gives null when an ancestor is %s, and does not check the file', (_kind, arrange) => {
    arrange();

    expect(adapter().storedFileSize('a/b/c.jpg')).toBeNull();
    expect(fake.calls).toContain(`lstat ${FILES}/a`);
    expect(fake.calls).not.toContain(`lstat ${FILES}/a/b`);
    expect(fake.calls).not.toContain(`lstat ${FILES}/a/b/c.jpg`);
  });

  it('lists a file the database refers to that is also used as a folder (a and a/b.jpg)', () => {
    fake.addFile(`${REAL_FILES}/a`, 7);
    const files = adapter();

    expect(files.storedFileSize('a')).toBe(7);
    expect(files.storedFileSize('a/b.jpg')).toBeNull();
    expect(fake.calls).not.toContain(`lstat ${FILES}/a/b.jpg`);
  });

  it('gives null for a folder or another type at the file path', () => {
    fake.addOther(`${REAL_FILES}/photo/socket`);
    const files = adapter();

    expect(files.storedFileSize('photo')).toBeNull();
    expect(files.storedFileSize('photo/socket')).toBeNull();
  });

  it.each([
    ['a file', (): void => fake.addFile(`${REAL_DOCUMENTS}/data/files`, 1)],
    ['a link', (): void => fake.addSymlink(`${REAL_DOCUMENTS}/data/files`, 'files-real')],
    ['another type', (): void => fake.addOther(`${REAL_DOCUMENTS}/data/files`)],
  ])('throws when data/files/ is %s', (_kind, arrange) => {
    fake = createFakeFileStat();
    fake.addSymlink('/var', '/private/var');
    fake.addDirectory(`${REAL_DOCUMENTS}/data/files-real/photo`);
    fake.addFile(`${REAL_DOCUMENTS}/data/files-real/${PHOTO}`, 3);
    arrange();

    expect(() => adapter().storedFileSize(PHOTO)).toThrow(
      new StoredFilesUnsafeError('root-not-a-folder'),
    );
  });

  it('throws when realpath reports ENOENT after lstat found the root folder (a race)', () => {
    fake.failOn('realpath', FILES, new FakeFileStatError('ENOENT'));

    expect(() => adapter().storedFileSize(PHOTO)).toThrow(FakeFileStatError);
  });

  it('throws when realpath reports ENOENT after lstat found the file (a race)', () => {
    fake.addFile(`${REAL_FILES}/${PHOTO}`, 1);
    fake.failOn('realpath', `${FILES}/${PHOTO}`, new FakeFileStatError('ENOENT'));

    expect(() => adapter().storedFileSize(PHOTO)).toThrow(FakeFileStatError);
  });

  it.each(['EACCES', 'EIO'])('throws a %s instead of listing the file as missing', (errno) => {
    fake.addFile(`${REAL_FILES}/${PHOTO}`, 1);
    const error = new FileStatFailedError('lstat', errno);
    fake.failOn('lstat', `${FILES}/${PHOTO}`, error);

    expect(() => adapter().storedFileSize(PHOTO)).toThrow(error);
  });

  it('throws when the real path of the file lies in data/files-old/, not in data/files/', () => {
    fake.addFile(`${REAL_FILES}/${PHOTO}`, 1);
    const lying: FileStat = {
      lstat: (path) => fake.lstat(path),
      realpath: (path) =>
        path === `${FILES}/${PHOTO}` ? `${REAL_FILES}-old/${PHOTO}` : fake.realpath(path),
    };

    expect(() => adapter(() => lying).storedFileSize(PHOTO)).toThrow(
      new StoredFilesUnsafeError('outside-root'),
    );
  });

  it('refuses a path that breaks the path rule before any file call', () => {
    expect(() => adapter().storedFileSize('photo/../../home.db')).toThrow(RangeError);
    expect(fake.calls).toEqual([]);
  });
});

describe('exists', () => {
  it('is true for any entry in backup-work/, a dangling link included, and false otherwise', () => {
    fake.addFile(`${REAL_DOCUMENTS}/backup-work/database.sqlite-wal`, 0);
    fake.addSymlink(`${REAL_DOCUMENTS}/backup-work/database.sqlite-shm`, '/none');
    const files = adapter();

    expect(files.exists(`${WORK}/database.sqlite-wal`)).toBe(true);
    expect(files.exists(`${WORK}/database.sqlite-shm`)).toBe(true);
    expect(files.exists(`${WORK}/database.sqlite-journal`)).toBe(false);
  });

  it.each([
    `${DOCUMENTS}/data/home.db`,
    `${DOCUMENTS}/data/home.db-wal`,
    WORK,
    `${DOCUMENTS}/backup-work-old/database.sqlite`,
    `${WORK}/../data/home.db`,
    `${WORK}/./database.sqlite`,
    `${WORK}//database.sqlite`,
    `${WORK}/`,
    'backup-work/database.sqlite',
  ])('refuses %s, which is not inside backup-work/', (path) => {
    expect(() => adapter().exists(path)).toThrow(OutsideBackupWorkError);
    expect(fake.calls).toEqual([]);
  });
});

describe('rename', () => {
  it('passes a rename inside backup-work/ on', () => {
    adapter().rename(`${WORK}/database.sqlite.partial`, `${WORK}/database.sqlite`);

    expect(copyFiles.rename.mock.calls).toEqual([
      [`${WORK}/database.sqlite.partial`, `${WORK}/database.sqlite`],
    ]);
  });

  it.each([
    [`${DOCUMENTS}/data/home.db`, `${WORK}/database.sqlite`],
    [`${WORK}/database.sqlite.partial`, `${DOCUMENTS}/data/home.db`],
  ])('refuses a rename from %s to %s', (from, to) => {
    expect(() => adapter().rename(from, to)).toThrow(OutsideBackupWorkError);
    expect(copyFiles.rename).not.toHaveBeenCalled();
  });
});

describe('remove', () => {
  it('passes the removal of a regular file in backup-work/ on', () => {
    fake.addFile(`${REAL_DOCUMENTS}/backup-work/database.sqlite.partial`, 3);

    adapter().remove(`${WORK}/database.sqlite.partial`);

    expect(copyFiles.remove.mock.calls).toEqual([[`${WORK}/database.sqlite.partial`]]);
  });

  it.each([
    ['a link', (): void => fake.addSymlink(`${REAL_DOCUMENTS}/backup-work/x`, '../data/files')],
    ['a folder', (): void => fake.addDirectory(`${REAL_DOCUMENTS}/backup-work/x`)],
    ['nothing', (): void => undefined],
  ])('deletes nothing when %s is at the path', (_kind, arrange) => {
    arrange();

    expect(() => adapter().remove(`${WORK}/x`)).toThrow(RemoveNotAFileError);
    expect(copyFiles.remove).not.toHaveBeenCalled();
  });

  it('refuses a path in data/', () => {
    expect(() => adapter().remove(`${DOCUMENTS}/data/home.db`)).toThrow(OutsideBackupWorkError);
    expect(copyFiles.remove).not.toHaveBeenCalled();
  });
});

describe('availableBytes', () => {
  it('gives the free bytes as they are', () => {
    expect(adapter().availableBytes()).toBe(5_000_000_000);
  });

  it.each([null, Number.NaN, 1.5, -1, 2 ** 53])('throws for %p instead of a count', (value) => {
    freeBytes = value;

    expect(() => adapter().availableBytes()).toThrow(FreeStorageUnknownError);
  });
});

describe('loading the file stat', () => {
  it('loads nothing on creation, then once on the first call that needs it', () => {
    const load = jest.fn(() => fake);
    const files = adapter(load);
    files.availableBytes();

    expect(load).not.toHaveBeenCalled();

    files.exists(`${WORK}/database.sqlite`);
    files.storedFileSize(PHOTO);

    expect(load).toHaveBeenCalledTimes(1);
  });

  it('passes a load error on and tries again on the next call', () => {
    const load = jest
      .fn<() => FileStat>()
      .mockImplementationOnce(() => {
        throw new FileStatUnavailableError();
      })
      .mockImplementation(() => fake);
    const files = adapter(load);

    expect(() => files.exists(`${WORK}/database.sqlite`)).toThrow(FileStatUnavailableError);
    expect(files.exists(`${WORK}/database.sqlite`)).toBe(false);
  });
});

describe('a backup with this adapter', () => {
  /** A live database the backup must never reach: each case fails at its first port call. */
  const unreachableDatabase = new Proxy(
    {},
    {
      get: () => {
        throw new Error('the live database was read');
      },
    },
  ) as unknown as SyncDatabase;
  const unreachable = (): never => {
    throw new Error('unreachable');
  };

  function backupWith(files: BackupSnapshotFiles): Promise<unknown> {
    const options: CreateBackupSnapshotOptions = {
      snapshotPath: `${WORK}/database.sqlite`,
      clock: { now: unreachable },
      files,
      openCheckCopy: unreachable,
      openScratchDatabase: unreachable,
    };
    return createBackupSnapshot(unreachableDatabase, options);
  }

  it.each([
    [
      'the module cannot be loaded',
      (): BackupSnapshotFiles =>
        adapter(() => {
          throw new FileStatUnavailableError();
        }),
      FileStatUnavailableError,
    ],
    [
      'a native call fails',
      (): BackupSnapshotFiles => {
        fake.failOn(
          'lstat',
          `${WORK}/database.sqlite-wal`,
          new FileStatFailedError('lstat', 'EIO'),
        );
        return adapter();
      },
      FileStatFailedError,
    ],
    [
      'the module refuses a path',
      (): BackupSnapshotFiles => {
        fake.failOn('lstat', `${WORK}/database.sqlite-wal`, new FileStatPathRefusedError());
        return adapter();
      },
      FileStatPathRefusedError,
    ],
  ])('ends with snapshot-failed error when %s', async (_case, arrange, errorClass) => {
    const failure = await backupWith(arrange()).then(
      () => null,
      (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(DatabaseError);
    expect((failure as DatabaseError).detail).toEqual({
      code: 'snapshot-failed',
      step: 'B2',
      reason: 'error',
      resultCode: null,
    });
    expect((failure as DatabaseError).cause).toBeInstanceOf(errorClass);
  });
});
