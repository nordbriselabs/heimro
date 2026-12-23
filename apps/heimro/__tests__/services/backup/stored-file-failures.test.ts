import { describe, expect, it, jest } from '@jest/globals';

import { FileStatFailedError, FileStatUnavailableError } from '../../../modules/stored-file-stat';
import type { BackupArchiveFiles, ReadableFile } from '../../../services/backup/backup-archive';
import { StoredFilesUnsafeError } from '../../../services/backup/snapshot-files';
import {
  notingStoredFileFailures,
  type StoredFileFailure,
} from '../../../services/backup/stored-file-failures';
import { createFakeFileStat } from '../../../test-support/fake-file-stat';

const PATH = '/doc/data/files/photo/a.jpg';

/** The file access of a backup over one readable file; `over` replaces parts of it. */
function access(over: {
  readonly storedFileSize?: () => number | null;
  readonly handle?: Partial<ReadableFile>;
  readonly openForReading?: () => ReadableFile;
  readonly availableDiskSpace?: () => number | null;
}) {
  const noted: StoredFileFailure[] = [];
  const signal = { aborted: false };
  const handle: ReadableFile = {
    offset: 0,
    size: 3,
    readBytes: (length) => Promise.resolve(new Uint8Array(length)),
    close: () => undefined,
  };
  Object.defineProperties(handle, Object.getOwnPropertyDescriptors(over.handle ?? {}));
  const archiveFiles: BackupArchiveFiles = {
    fileStat: createFakeFileStat(),
    availableDiskSpace: over.availableDiskSpace ?? (() => 7),
    openForReading: over.openForReading ?? (() => handle),
    createNew: () => {
      throw new Error('test: nothing is written');
    },
  };
  const files = notingStoredFileFailures({
    documentDirectory: '/doc',
    snapshotFiles: {
      availableBytes: () => 7,
      exists: () => false,
      rename: () => undefined,
      remove: () => undefined,
      storedFileSize: over.storedFileSize ?? (() => 3),
    },
    archiveFiles,
    signal,
    onFailure: (failure) => noted.push(failure),
  });
  return { ...files, noted, signal };
}

const throwing = (error: Error) => () => {
  throw error;
};

/** The one failure noted. */
function only(noted: readonly StoredFileFailure[]): StoredFileFailure {
  const [failure] = noted;
  if (failure === undefined || noted.length !== 1) throw new Error(`test: ${noted.length} noted`);
  return failure;
}

describe('notingStoredFileFailures', () => {
  it('passes on what works and notes nothing', async () => {
    const { snapshotFiles, archiveFiles, noted } = access({});

    expect(snapshotFiles.storedFileSize('photo/a.jpg')).toBe(3);
    const file = archiveFiles.openForReading(PATH);
    file.offset = 2;
    expect(file.offset).toBe(2);
    expect(file.size).toBe(3);
    expect(await file.readBytes(2)).toEqual(new Uint8Array(2));
    file.close();
    expect(noted).toEqual([]);
  });

  it.each([
    new FileStatFailedError('lstat', 'EIO'),
    new StoredFilesUnsafeError('root-not-a-folder'),
    new StoredFilesUnsafeError('outside-root'),
  ])('notes a failed lookup (%s) and passes it on', async (error) => {
    const { snapshotFiles, noted } = access({ storedFileSize: throwing(error) });

    expect(() => snapshotFiles.storedFileSize('photo/a.jpg')).toThrow(error);
    expect(only(noted).bytesAvailable).toBe(7);
    expect(await only(noted).stillFails()).toBe(true);
  });

  it.each([new FileStatUnavailableError(), new RangeError('test: a bug')])(
    'does not note %s',
    (error) => {
      const { snapshotFiles, noted } = access({ storedFileSize: throwing(error) });

      expect(() => snapshotFiles.storedFileSize('photo/a.jpg')).toThrow(error);
      expect(noted).toEqual([]);
    },
  );

  it('notes a size that cannot be read, which expo answers with null', async () => {
    const { archiveFiles, noted } = access({ handle: { size: null } });

    expect(archiveFiles.openForReading(PATH).size).toBeNull();
    expect(await only(noted).stillFails()).toBe(true);
  });

  it('notes an offset that cannot be set', async () => {
    const error = new Error('EIO');
    const { archiveFiles, noted } = access({
      handle: {
        get offset() {
          return 0;
        },
        set offset(_offset) {
          throw error;
        },
      },
    });
    const file = archiveFiles.openForReading(PATH);

    expect(() => {
      file.offset = 1;
    }).toThrow(error);
    expect(await only(noted).stillFails()).toBe(true);
  });

  it('notes nothing outside data/files/', () => {
    const error = new Error('EIO');
    const { archiveFiles, noted } = access({ openForReading: throwing(error) });

    for (const path of ['/doc/backup-work/database.sqlite', '/doc/data/files-old/a.jpg']) {
      expect(() => archiveFiles.openForReading(path)).toThrow(error);
    }
    expect(noted).toEqual([]);
  });

  it.each([
    ['unknown', () => null],
    ['not to be read', throwing(new Error('test'))],
  ])('takes free storage that is %s as null', (_label, availableDiskSpace) => {
    const { archiveFiles, noted } = access({
      availableDiskSpace,
      openForReading: throwing(new Error('EIO')),
    });

    expect(() => archiveFiles.openForReading(PATH)).toThrow('EIO');
    expect(only(noted).bytesAvailable).toBeNull();
  });

  describe('stillFails', () => {
    /** A failure at the first open; later calls go to `later`. */
    function failedOnce(later: Parameters<typeof access>[0] & { readonly file?: ReadableFile }) {
      const good: ReadableFile = later.file ?? {
        offset: 0,
        size: 3,
        readBytes: (length) => Promise.resolve(new Uint8Array(length)),
        close: () => undefined,
      };
      const openForReading = jest
        .fn<() => ReadableFile>(() => good)
        .mockImplementationOnce(throwing(new Error('EIO')));
      const files = access({ ...later, openForReading });
      expect(() => files.archiveFiles.openForReading(PATH)).toThrow('EIO');
      return { failure: only(files.noted), openForReading, signal: files.signal };
    }

    it('is false if the file is gone, and opens nothing', async () => {
      const { failure, openForReading } = failedOnce({ storedFileSize: () => null });

      expect(await failure.stillFails()).toBe(false);
      expect(openForReading).toHaveBeenCalledTimes(1);
    });

    it('reads the file to its end and closes it', async () => {
      const close = jest.fn();
      const readBytes = jest.fn((length: number) => Promise.resolve(new Uint8Array(length)));
      const size = 1_500_000;
      const { failure } = failedOnce({ file: { offset: 0, size, readBytes, close } });

      expect(await failure.stillFails()).toBe(false);
      expect(readBytes.mock.calls.reduce((sum, [length]) => sum + length, 0)).toBe(size);
      expect(close).toHaveBeenCalledTimes(1);
    });

    it('is false if only closing the file fails, or it got shorter', async () => {
      const close = throwing(new Error('EIO'));
      const readBytes = (length: number) => Promise.resolve(new Uint8Array(length));
      const closing = failedOnce({ file: { offset: 0, size: 3, readBytes, close } });
      const shorter = failedOnce({
        file: {
          offset: 0,
          size: 3,
          readBytes: () => Promise.resolve(new Uint8Array(0)),
          close: () => undefined,
        },
      });

      expect(await closing.failure.stillFails()).toBe(false);
      expect(await shorter.failure.stillFails()).toBe(false);
    });

    it('is false after a cancel, and reads nothing', async () => {
      const readBytes = jest.fn((length: number) => Promise.resolve(new Uint8Array(length)));
      const { failure, signal } = failedOnce({
        file: { offset: 0, size: 3, readBytes, close: () => undefined },
      });
      signal.aborted = true;

      expect(await failure.stillFails()).toBe(false);
      expect(readBytes).not.toHaveBeenCalled();
    });
  });
});
