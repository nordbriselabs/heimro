/**
 * The backup screen's delete of one data folder set aside (ADR-0029 §5, ADR-0055 §4): a
 * `data.damaged-<ms>/`, also with `-unused` or `-unread`. It never deletes `data/` or a rest of a restore
 * under its first name (`data.previous/`, `data.failed/`, `data.discard/`, `restore-staging/`), starts no
 * leftover cleanup (ADR-0051 §4) and touches no other entry. The screen itself is
 * `features/backup/data-folders-section.tsx` (#515).
 *
 * What it deletes can be the only copy of the data, so in doubt it deletes nothing. The list the screen
 * shows is a snapshot taken without the data lock. So under the lock it first asks whether what the
 * confirmation said is still true (`DeletionConfirmation`). Then, in one synchronous step with the delete:
 * 1. The user may have called it off, or a restore may be unfinished (`isUserDeletionLocked`): nothing goes.
 * 2. `lstat` and `realpath` must show a folder at its own path (`confirmNamedEntry`).
 * 3. It must be the folder the screen showed: same name, same size, and its newest file written at the same
 *    time (`measureDataFolder`). The name proves nothing: it can be given again once the folder was deleted
 *    and the clock was set back, or when a start repair takes `-unread` away. A folder
 *    with content stays if its size or that time cannot be told (`not-recognisable`).
 * 4. Without a `data/` with a database, the folder may be all that is left. Then nothing goes until the
 *    user confirmed exactly that (`confirm-without-data`), whatever the screen knew when it asked.
 *
 * The delete is `removeFolderWithLinks` (#495): it also deletes a folder with links in it and never
 * touches what they lead to. The folder itself goes last. So after an error or the end of the app the rest
 * is still under its name: the next list shows it, with its new size, and it can be deleted again.
 *
 * Logs: only `name`, `code` and `step` of each error, through `report`; never a path or a folder name.
 */
import { DATA_FOLDER, DATABASE_FILE, joinPath } from '../database/paths';
import type { FileTree } from '../files/file-stat';
import { isDataDamagedFolder } from './backup-layout';
import { codeOfError, nameOfError, type ReportBackup } from './backup-service';
import {
  measureDataFolder,
  type DataFolderAside,
  type DataFolderMeasure,
} from './data-folders-aside';
import type { DataLock } from './data-lock';
import { EntryMissingError, EntryTypeRefusedError, PathRedirectedError } from './entry-errors';
import type { FolderWithLinksRemoval } from './folder-with-links-removal';
import { confirmNamedEntry } from './named-entry';
import {
  eraseIfConfirmed,
  type DeletionConfirmation,
  type NotErased,
} from './shown-backup-deletion';
import type { UserDeletionLockOptions } from './user-deletion-lock';

/** The folder the user chose, as the screen showed it. */
export type ShownDataFolder = Pick<DataFolderAside, 'deletableName' | keyof DataFolderMeasure>;

/**
 * What stayed of the chosen folder.
 * - `nothing`: the folder is gone.
 * - `refused-entries`: only entries that are no file, folder or link, which the app never deletes, and the
 *   folders that hold them. Another try leaves them again.
 * - `folder`: the delete failed, or the folder could not be looked at, so it is there in full or in part,
 *   or may be. The screen reads the list again and offers "Erneut versuchen" with the new entry: what was
 *   shown before no longer matches if a part is gone.
 */
export type DataFolderRemains = 'nothing' | 'refused-entries' | 'folder';

/** How the delete ended. */
export type DataFolderAsideDeletion =
  /** The delete was tried; `remains` says what stayed. */
  | { readonly status: 'done'; readonly remains: DataFolderRemains }
  /**
   * Nothing was deleted: no `data/` with a database could be seen, so the folder may be the only copy. The
   * screen says so, asks the user separately and then passes `confirmedWithoutData`.
   */
  | { readonly status: 'confirm-without-data' }
  /**
   * Nothing was deleted: the size or the time of the newest file cannot be told, so nothing shows that it
   * is the folder the user chose. Another try helps only if they can be read then.
   */
  | { readonly status: 'not-recognisable' }
  /**
   * `reload`: nothing was deleted. The folder is gone, what is there now is not what was shown, or what the
   * confirmation said is no longer true. The screen reads the list again.
   * `cancelled`: the delete was called off before it began.
   * `restart-required`: a restore may be unfinished; the user has to restart the app.
   */
  | NotErased;

/** What `deleteDataFolderAside` needs. */
export interface DeleteDataFolderAsideOptions {
  readonly lock: Pick<DataLock, 'runExclusive'>;
  readonly tree: Pick<FileTree, 'list' | 'lstat' | 'realpath'>;
  /** The app's document directory, a plain absolute path without trailing `/`. */
  readonly documentDirectory: string;
  /** Deletes a folder, links in it included (`removeFolderWithLinks`). */
  readonly removeFolder: (path: string) => FolderWithLinksRemoval;
  /** What the database slot holds (`heldDatabase`). Read only once the lock is held. */
  readonly heldStart: UserDeletionLockOptions['heldStart'];
  readonly shown: ShownDataFolder;
  /** True only after `confirm-without-data`, once the user confirmed that delete separately. */
  readonly confirmedWithoutData?: boolean | undefined;
  readonly confirmation: DeletionConfirmation;
  /** Receives every error the delete goes on after, for dev logs. */
  readonly report: ReportBackup;
}

/**
 * The folder passed to the delete has no name of a data folder set aside. A wiring error: nothing was
 * deleted, and the lock was not taken. No `message` holds a name.
 */
export class InvalidDataFolderDeleteRequestError extends Error {
  override readonly name = 'InvalidDataFolderDeleteRequestError';
  readonly code = 'invalidDataFolderDeleteRequest';

  constructor() {
    super('the folder to delete is no data folder set aside');
  }
}

type ReportError = (error: unknown) => void;

/** The `step` of the reports. */
const STEP = 'delete-data-folder-aside';

/**
 * Deletes the folder `shown` under the data lock if it is still the one the screen showed.
 *
 * @throws {InvalidDataFolderDeleteRequestError} before the lock is taken, if `shown` has no name of a
 *   data folder set aside.
 * @throws whatever listing the document directory or `confirmation` throws, before anything is deleted.
 */
export function deleteDataFolderAside(
  options: DeleteDataFolderAsideOptions,
): Promise<DataFolderAsideDeletion> {
  const name = options.shown.deletableName;
  if (name === null || !isDataDamagedFolder(name)) {
    return Promise.reject(new InvalidDataFolderDeleteRequestError());
  }
  const { lock, tree, documentDirectory, heldStart, confirmation } = options;
  const files = {
    documentDirectory,
    list: (path: string) => tree.list(path).map((entry) => entry.name),
  };
  return eraseIfConfirmed({ lock, heldStart, files, confirmation }, () =>
    deleteShownFolder(options, joinPath(documentDirectory, name)),
  );
}

/** Steps 2 to 4 of the module comment, then the delete. Synchronous on purpose. */
function deleteShownFolder(
  options: DeleteDataFolderAsideOptions,
  path: string,
): DataFolderAsideDeletion {
  const { tree, documentDirectory, shown, report } = options;
  const reportError: ReportError = (error) =>
    report({ name: nameOfError(error), code: codeOfError(error), step: STEP });

  try {
    const entry = confirmNamedEntry({ fileStat: tree, documentDirectory, path });
    if (entry.type !== 'directory') return { status: 'reload' };
  } catch (error) {
    reportError(error);
    // Any other error says nothing about the entry: the folder may well be there.
    return isNoFolderInPlace(error) ? { status: 'reload' } : { status: 'done', remains: 'folder' };
  }

  const now = measureDataFolder(tree, path, reportError);
  if (!isSameMeasure(now, shown)) return { status: 'reload' };
  if (!canBeRecognised(now)) return { status: 'not-recognisable' };
  if (options.confirmedWithoutData !== true && !hasDatabase(options, reportError)) {
    return { status: 'confirm-without-data' };
  }

  try {
    if (options.removeFolder(path).status === 'special-entries-left') {
      return { status: 'done', remains: 'refused-entries' };
    }
  } catch (error) {
    reportError(error);
  }
  // Asked in both cases: a delete that threw can have landed, and "gone" is said only if it was seen.
  return { status: 'done', remains: isGone(tree, path, reportError) ? 'nothing' : 'folder' };
}

/** Whether `error` shows that no folder sits at the path itself. */
function isNoFolderInPlace(error: unknown): boolean {
  return (
    error instanceof EntryMissingError ||
    error instanceof EntryTypeRefusedError ||
    error instanceof PathRedirectedError
  );
}

function isSameMeasure(now: DataFolderMeasure, shown: DataFolderMeasure): boolean {
  return (
    now.sizeInBytes === shown.sizeInBytes &&
    now.sizeIsMinimum === shown.sizeIsMinimum &&
    now.newestFileAt === shown.newestFileAt
  );
}

/**
 * Whether the measure tells this folder from another one. Without a size or a time it does not, unless the
 * folder could be read in full and holds no bytes that could be lost (size 0).
 */
function canBeRecognised({ newestFileAt, sizeInBytes }: DataFolderMeasure): boolean {
  return sizeInBytes === 0 || (sizeInBytes !== null && newestFileAt !== null);
}

/** Whether `data/` is a folder with a database that is not empty; false (reported) if in doubt. */
function hasDatabase(
  { tree, documentDirectory }: DeleteDataFolderAsideOptions,
  reportError: ReportError,
): boolean {
  const path = joinPath(joinPath(documentDirectory, DATA_FOLDER), DATABASE_FILE);
  try {
    const entry = confirmNamedEntry({ fileStat: tree, documentDirectory, path });
    return entry.type === 'file' && entry.size > 0;
  } catch (error) {
    // A missing database is an answer, not a fault.
    if (!(error instanceof EntryMissingError)) reportError(error);
    return false;
  }
}

/** Whether nothing sits at `path`; false (reported) if that cannot be checked. */
function isGone(tree: Pick<FileTree, 'lstat'>, path: string, reportError: ReportError): boolean {
  try {
    return tree.lstat(path) === null;
  } catch (error) {
    reportError(error);
    return false;
  }
}
