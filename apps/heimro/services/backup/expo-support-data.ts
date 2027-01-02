/**
 * Wiring: support data on the device (ADR-0012 §6, #162), over expo-file-system, the `FileStat`
 * module, expo-crypto and the app's data lock. The backup screen calls `writeLiveSupportData`,
 * shares the path with `shareLiveSupportData` (`expo-share-support-data.ts`) and calls
 * `discardLiveSupportData` when the user leaves it; the start cleanup run
 * (`expo-start-cleanup.ts`) calls `discardSupportDataAtStart` on every start.
 *
 * Every delete decides with the native `FileStat` module, loaded on its first use, so nothing is
 * deleted through a link: at app start only inside the start cleanup run (ADR-0025 §2).
 */
import * as Crypto from 'expo-crypto';
import { Directory, File, FileMode, Paths } from 'expo-file-system';

import { i18n } from '../../i18n';
import { loadStoredFileStat } from '../../modules/stored-file-stat';
import { checkpointConnection } from '../database/checkpoint-connection';
import { createExpoDatabaseFiles } from '../database/expo-database-files';
import { heldDatabase } from '../database/live-database-slot';
import { fileUriToPath, pathToFileUri } from '../database/paths';
import { nameOfError } from '../error-names';
import type { FileTree } from '../files/file-stat';
import { sessionKeptPurgedFiles } from '../housekeeping/kept-purged-files';
import { sessionWalCheckpointMisses } from '../housekeeping/wal-checkpoint-misses';
import { BACKUP_APP } from './backup-app';
import { appDataLock, type DataLock } from './data-lock';
import { judgeLiveCopiesBeforeRestore } from './expo-copies-before-restore';
import { CheckStuckError, checkIsStuck, rejectIfStuck } from './stuck-check';
import {
  discardSupportData,
  removeSupportData,
  SupportFolderUnexpectedError,
  writeSupportData,
  type SupportDataFiles,
  type SupportDataState,
  type WrittenSupportData,
} from './support-data';

/**
 * The file access of support data on the device. `rename` and the check before the one-file delete are
 * those of the database start (`expo-database-files.ts`, with the limits documented there). `list` is
 * the native one, which throws on every error: expo-file-system reports an unreadable folder as empty
 * on Android (#333). The deletes of a file (#577) and of an empty folder (#572) are native too.
 * `fileStat`, `list` and both deletes load the native module on first use.
 *
 * `listPossiblyIncomplete` is that listing of expo-file-system all the same, for a folder the native
 * `list` failed for (ADR-0050). It gives the names without looking at the entries, so a defective
 * entry does not stop it, but on Android it cannot tell an unreadable folder from an empty one, nor
 * a listing that broke off from a whole one. An entry whose name cannot be decoded is left out: the
 * folder counts as not fully known anyway. Nothing may be deleted by it.
 *
 * @throws {InvalidFileUriError} if the document or cache directory is no `file://` URI.
 */
export function createExpoSupportDataFiles(
  loadFileStat: () => FileTree = loadStoredFileStat,
): SupportDataFiles {
  let loaded: FileTree | null = null;
  const fileStat = (): FileTree => {
    loaded ??= loadFileStat();
    return loaded;
  };
  const databaseFiles = createExpoDatabaseFiles((path) => fileStat().unlink(path));
  const list = (path: string): readonly string[] =>
    fileStat()
      .list(path)
      .map((entry) => entry.name);
  return {
    cacheDirectory: fileUriToPath(Paths.cache.uri),
    get fileStat() {
      return fileStat();
    },
    list,
    listPossiblyIncomplete: (path) =>
      new Directory(pathToFileUri(path)).list().flatMap((entry) => {
        try {
          return [entry.name];
        } catch {
          return [];
        }
      }),
    removeFile: (path) => databaseFiles.remove(path),
    removeEmptyDirectory: (path) => {
      if (list(path).length > 0) throw new DirectoryNotEmptyError();
      // Native, because `Directory.delete()` recurses and on Android follows links (#572).
      fileStat().removeEmptyDirectory(path);
    },
    createDirectory: (path) => databaseFiles.createDirectory(path),
    availableDiskSpace: () => Paths.availableDiskSpace,
    openForReading: (path) => new File(pathToFileUri(path)).open(FileMode.ReadOnly),
    createNew: (path) => {
      const file = new File(pathToFileUri(path));
      // Without `overwrite`, `create` throws if an entry is there.
      file.create();
      return file.open(FileMode.WriteOnly);
    },
    rename: (from, to) => databaseFiles.rename(from, to),
  };
}

/** `removeEmptyDirectory` found entries in the folder and deleted nothing. */
export class DirectoryNotEmptyError extends Error {
  override readonly name = 'DirectoryNotEmptyError';
  readonly code = 'directoryNotEmpty';

  constructor() {
    super('the folder is not empty');
  }
}

/**
 * Writes new support data for the dead end `state` (ADR-0012 §9), or for `copies-before-restore` with only
 * those copies (ADR-0061 §3), and returns the finished ZIP. The previous one is deleted first. The connection held in the slot is
 * checkpointed before packing, if it is open and its setup ran (ADR-0028 §2).
 *
 * @throws {SupportDataError} as `writeSupportData` does.
 * @throws {CheckStuckError} if a backup or restore hangs, also while this waits for its data lock (#709).
 *   Nothing is written or deleted then, not even if the lock gets free later (#712).
 */
export async function writeLiveSupportData(state: SupportDataState): Promise<WrittenSupportData> {
  return rejectIfStuck(async () =>
    writeSupportData({
      documentDirectory: fileUriToPath(Paths.document.uri),
      files: createExpoSupportDataFiles(),
      lock: unlessStuckUnderLock(appDataLock()),
      now: () => Date.now(),
      randomValues: (array) => {
        Crypto.getRandomValues(array);
      },
      app: BACKUP_APP,
      state,
      judgeCopies: judgeLiveCopiesBeforeRestore,
      fileBaseName: i18n.t('supportData.fileName'),
      liveDatabase: () => checkpointConnection(heldDatabase()),
      walCheckpointMisses: () => sessionWalCheckpointMisses.read(),
      purgeFilesKept: () => sessionKeptPurgedFiles.read(),
    }),
  );
}

/**
 * `lock`, but an operation that gets it after something hung for good does not start. It is around the whole
 * operation, so the clean-up after a failed write does not run either.
 */
function unlessStuckUnderLock(lock: DataLock): DataLock {
  return {
    ...lock,
    runExclusive: (operation, options) =>
      lock.runExclusive(async () => {
        if (checkIsStuck()) throw new CheckStuckError();
        return operation();
      }, options),
  };
}

/**
 * Deletes the support data when the user leaves the screen or it could not be written or shared, after a write
 * still running. Loads `FileStat`, so nothing is deleted through a link (`removeSupportData`). Never
 * rejects: a failure is logged in development builds, and the next start tries again.
 *
 * @returns whether every support data file is gone, finished or partial; if not, one may still be there. An
 *   entry support data never wrote stays and does not count: every known one is deleted then (#767).
 */
export async function discardLiveSupportData(): Promise<boolean> {
  try {
    await discardSupportData(createExpoSupportDataFiles(), appDataLock());
    return true;
  } catch (error) {
    reportInDevelopment(error);
    return error instanceof SupportFolderUnexpectedError && error.reason === 'unknown-entry';
  }
}

/**
 * Deletes support data left from an earlier run with `removeSupportData`, which loads `FileStat`
 * on its first use and never deletes through a link. Step 1 of the start cleanup run (ADR-0025
 * §1), on every start, a restore marker or not; the run already holds the data lock, so this
 * does not take it again.
 *
 * @throws {SupportFolderUnexpectedError} as `removeSupportData` does; the run reports it.
 * @throws whatever loading `FileStat` or the file operations throw.
 */
export function discardSupportDataAtStart(): void {
  removeSupportData(createExpoSupportDataFiles());
}

/** Logs only the error's name, never its message: it could name a path (ADR-0012 §11). */
function reportInDevelopment(error: unknown): void {
  if (__DEV__) {
    console.error('Support data could not be deleted', { name: nameOfError(error) });
  }
}
