/**
 * Notes a failed look at or read of a file in `data/files/` during a backup, at the call that failed
 * (ADR-0052, addendum point 3). The error codes do not tell: `snapshot-failed` and `archive-failed`
 * with reason `error` also stand for the working copy, the archive or unknown free storage.
 *
 * What counts: `lstat` and `realpath` in B2 and B4, opening and reading in B6 and B7, and a stored
 * file that leads outside `data/files/` or a `data/files/` that is no folder. What does not: writing,
 * closing, anything outside `data/files/`, a cancel, a file that changed, and a native module that
 * does not load.
 *
 * It only reads, and passes every error on unchanged.
 */
import type { BackupSnapshotFiles } from '@nordbrise/home-core';

import { FileStatFailedError } from '../../modules/stored-file-stat';
import { DATA_FOLDER, joinPath } from '../database/paths';
import { readingFile, type BackupArchiveFiles, type ReadableFile } from './backup-archive';
import type { CancelSignal } from './backup-service';
import { cancellableReads } from './cancellable-reads';
import { readFileChunks } from './file-digest';
import { checkedFreeStorage, STORED_FILES_FOLDER, StoredFilesUnsafeError } from './snapshot-files';

/** A failed look at or read of one file in `data/files/`. Names no path. */
export interface StoredFileFailure {
  /**
   * The free storage right after the failure, before the backup deletes its partial files; null if
   * unknown.
   */
  readonly bytesAvailable: number | null;
  /**
   * Looks the file up again and, if there is one, reads it from start to end. True only if a look or
   * read fails again; false if it works, the file is gone, or the backup was cancelled. Never rejects.
   */
  readonly stillFails: () => Promise<boolean>;
}

/** What `notingStoredFileFailures` needs. */
export interface StoredFileFailuresOptions {
  /** The app's document directory, a plain absolute path without trailing `/`. */
  readonly documentDirectory: string;
  readonly snapshotFiles: BackupSnapshotFiles;
  readonly archiveFiles: BackupArchiveFiles;
  /** The signal of the backup; once aborted, `stillFails` stops at its next read. */
  readonly signal: CancelSignal;
  readonly onFailure: (failure: StoredFileFailure) => void;
}

/** The file access of one backup. */
export type StoredFileAccess = Pick<StoredFileFailuresOptions, 'snapshotFiles' | 'archiveFiles'>;

/** Decorator: the file access of one backup, which tells `onFailure` about each failure that counts. */
export function notingStoredFileFailures(options: StoredFileFailuresOptions): StoredFileAccess {
  const { archiveFiles, onFailure } = options;
  return tellingFailures(options, (storedPath) =>
    onFailure({
      bytesAvailable: freeStorageOrNull(archiveFiles),
      stillFails: () => failsAgain(options, storedPath),
    }),
  );
}

type Tell = (storedPath: string) => void;

function tellingFailures(
  { documentDirectory, snapshotFiles, archiveFiles }: StoredFileFailuresOptions,
  tell: Tell,
): StoredFileAccess {
  const prefix = `${storedFilesDirectoryOf(documentDirectory)}/`;
  return {
    snapshotFiles: {
      ...snapshotFiles,
      storedFileSize: (storedPath) => {
        try {
          return snapshotFiles.storedFileSize(storedPath);
        } catch (error) {
          if (isLookupFailure(error)) tell(storedPath);
          throw error;
        }
      },
    },
    archiveFiles: {
      ...archiveFiles,
      openForReading: (path) => {
        if (!path.startsWith(prefix)) return archiveFiles.openForReading(path);
        const tellPath = (): void => tell(path.slice(prefix.length));
        return tellingFile(
          telling(() => archiveFiles.openForReading(path), tellPath),
          tellPath,
        );
      },
    },
  };
}

function storedFilesDirectoryOf(documentDirectory: string): string {
  return joinPath(joinPath(documentDirectory, DATA_FOLDER), STORED_FILES_FOLDER);
}

/** An allowlist: a module that does not load and a wiring error say nothing about the file. */
function isLookupFailure(error: unknown): boolean {
  return error instanceof FileStatFailedError || error instanceof StoredFilesUnsafeError;
}

/** Decorator: the opened `file`, which calls `tell` when its size or bytes cannot be read. */
function tellingFile(file: ReadableFile, tell: () => void): ReadableFile {
  return {
    get offset() {
      return file.offset;
    },
    set offset(offset) {
      telling(() => {
        file.offset = offset;
      }, tell);
    },
    get size() {
      const { size } = file;
      // expo-file-system answers null for every error while it determines the size.
      if (size === null) tell();
      return size;
    },
    readBytes: async (length) => {
      try {
        return await file.readBytes(length);
      } catch (error) {
        tell();
        throw error;
      }
    },
    close: () => file.close(),
  };
}

/** Runs `call`; if it throws, calls `tell` and passes the error on. */
function telling<T>(call: () => T, tell: () => void): T {
  try {
    return call();
  } catch (error) {
    tell();
    throw error;
  }
}

/** The same calls once more on one file, judged by the same rule. */
async function failsAgain(
  options: StoredFileFailuresOptions,
  storedPath: string,
): Promise<boolean> {
  let failed = false;
  const { snapshotFiles, archiveFiles } = tellingFailures(options, () => {
    failed = true;
  });
  try {
    if (snapshotFiles.storedFileSize(storedPath) === null) return false;
    const path = joinPath(storedFilesDirectoryOf(options.documentDirectory), storedPath);
    await readingFile(cancellableReads(archiveFiles, options.signal), path, (handle) =>
      readFileChunks(handle, () => undefined),
    );
  } catch {
    // Only a look or a read that failed counts, and `failed` knows. The rest, such as a cancel or a
    // file that would not close, says nothing about what is in the file.
  }
  return failed;
}

function freeStorageOrNull(files: Pick<BackupArchiveFiles, 'availableDiskSpace'>): number | null {
  try {
    return checkedFreeStorage(files.availableDiskSpace());
  } catch {
    return null;
  }
}
