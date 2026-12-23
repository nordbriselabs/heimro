/**
 * Wiring: the steps of a backup on the device (`BackupSteps`): B2–B4 over home-core's
 * `createBackupSnapshot`, B5–B7 over `writeBackupArchive` and B8's read-back over
 * `readBackBackupArchive`, with expo-sqlite, expo-file-system and @noble/hashes. The manual backup
 * (`expo-manual-backup.ts`) uses it, and so can the safety backup of a restore (`runSafetyBackup`):
 * nothing here knows which of the two runs.
 *
 * The native `FileStat` module loads on the first call that needs it, so a load error ends the
 * backup with the code of that step instead of a throw nobody maps.
 */
import {
  createBackupSnapshot,
  DatabaseError,
  systemClock,
  type SyncDatabase,
} from '@nordbrise/home-core';
import { File, FileMode, Paths } from 'expo-file-system';

import { loadStoredFileStat } from '../../modules/stored-file-stat';
import { createExpoDatabaseFiles } from '../database/expo-database-files';
import { fileUriToPath, parentOf, pathToFileUri } from '../database/paths';
import { lazyFileStat } from '../files/lazy-file-stat';
import { writeBackupArchive } from './backup-archive';
import { readBackBackupArchive } from './backup-read-back';
import {
  FOLDER_FAILURE,
  type BackupStepFiles,
  type BackupSteps,
  type CancelSignal,
} from './backup-service';
import { cancellableReads } from './cancellable-reads';
import { createExpoBackupArchiveFiles } from './expo-backup-archive-files';
import { createExpoBackupSnapshotFiles } from './expo-backup-snapshot-files';
import { createExpoOpenCheckCopy, openExpoScratchDatabase } from './expo-check-copy';
import { createExpoLeftoverFiles } from './expo-leftover-files';
import { createNobleSha256 } from './sha256';
import {
  notingStoredFileFailures,
  type StoredFileAccess,
  type StoredFileFailure,
} from './stored-file-failures';

/** What `createExpoBackupSteps` needs. */
export interface ExpoBackupStepsOptions {
  /**
   * The live connection to back up, asked for when B2 starts, under the data lock; null if there is
   * none (any more). The steps only read it and never close it.
   */
  readonly liveDatabase: () => SyncDatabase | null;
  /**
   * Called when a look at or read of a file in `data/files/` fails in B2, B4, B6 or B7. The step then
   * ends with an error that does not say which call failed (ADR-0052, addendum point 3).
   */
  readonly onStoredFileFailure?: (failure: StoredFileFailure) => void;
  /** The check of the copy hangs for good: the app asks the user to close it (`check-copy.ts`). */
  readonly onStuck: () => void;
  /**
   * The signal of the backup these steps belong to, the same one `runBackupSteps` gets: once aborted,
   * B6 to B8 stop at their next read. B2–B4 always run to their end (ADR-0012 B2).
   */
  readonly signal: CancelSignal;
}

/**
 * The backup steps on the device. Without a live connection B2 fails like a folder it could not
 * create: `snapshot-failed` with `error`, a retry and the ways out (ADR-0013 §5).
 *
 * @throws {InvalidFileUriError} if the document directory is no `file://` URI.
 */
export function createExpoBackupSteps(options: ExpoBackupStepsOptions): BackupSteps {
  const documentDirectory = fileUriToPath(Paths.document.uri);
  const access = fileAccess(documentDirectory, options);
  // Outermost, so a read refused by a cancel is never noted as a failure of the file.
  const archiveFiles = cancellableReads(access.archiveFiles, options.signal);
  const createSha256 = createNobleSha256;
  return {
    createSnapshot: async (snapshotPath) => {
      const live = options.liveDatabase();
      if (live === null) throw new DatabaseError(FOLDER_FAILURE);
      return createBackupSnapshot(live, {
        snapshotPath,
        clock: systemClock,
        files: access.snapshotFiles,
        openCheckCopy: createExpoOpenCheckCopy({ onStuck: options.onStuck }),
        openScratchDatabase: openExpoScratchDatabase,
      });
    },
    writeArchive: (snapshot, partialPath) =>
      writeBackupArchive(snapshot, {
        documentDirectory,
        partialPath,
        files: archiveFiles,
        createSha256,
      }),
    readBack: (snapshot, archive) =>
      readBackBackupArchive(snapshot, archive, { files: archiveFiles, createSha256 }),
  };
}

/** The file access of one backup, which tells `onStoredFileFailure`, if given, what fails. */
function fileAccess(
  documentDirectory: string,
  { onStoredFileFailure, signal }: ExpoBackupStepsOptions,
): StoredFileAccess {
  const access = {
    snapshotFiles: createExpoBackupSnapshotFiles(documentDirectory),
    archiveFiles: createExpoBackupArchiveFiles(lazyFileStat(loadStoredFileStat)),
  };
  if (onStoredFileFailure === undefined) return access;
  return notingStoredFileFailures({
    ...access,
    documentDirectory,
    signal,
    onFailure: onStoredFileFailure,
  });
}

/** Something sits where a new entry must go, or its parent is no folder. Holds no path. */
export class NewEntryRefusedError extends Error {
  override readonly name = 'NewEntryRefusedError';
  readonly code = 'newEntryRefused';

  constructor() {
    super('a new entry needs a free path in an existing folder');
  }
}

/**
 * The file operations of a backup on the device: those of the leftover cleanup plus creating a
 * folder or a marker file and opening a file read-only. The two that create first check with
 * `lstat` that the path is free and its parent a folder, so neither ever writes over an entry or
 * through a link; `create` refuses an existing entry once more.
 *
 * @throws {InvalidFileUriError} if the document directory is no `file://` URI.
 */
export function createExpoManualBackupFiles(): BackupStepFiles {
  const files = createExpoLeftoverFiles(loadStoredFileStat);
  const databaseFiles = createExpoDatabaseFiles();
  const assertCanBeCreated = (path: string): void => {
    if (files.kind(parentOf(path)) !== 'directory' || files.kind(path) !== 'missing') {
      throw new NewEntryRefusedError();
    }
  };
  return {
    ...files,
    createDirectory: (path) => {
      assertCanBeCreated(path);
      databaseFiles.createDirectory(path);
    },
    createEmptyFile: (path) => {
      assertCanBeCreated(path);
      new File(pathToFileUri(path)).create();
    },
    openForReading: (path) => new File(pathToFileUri(path)).open(FileMode.ReadOnly),
  };
}
