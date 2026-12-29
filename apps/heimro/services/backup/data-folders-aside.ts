/**
 * The model of the data folders set aside, for the backup screen (ADR-0029 §5, ADR-0055 §4): every
 * `data.damaged-<ms>/`, also with `-unused` or `-unread`, and every rest of a restore that is still under
 * its first name because it could not be renamed. The app cannot open any of them.
 *
 * It only reads, never runs the leftover cleanup, takes no lock and needs no open database, so it works in
 * every state of the app. A running restore can therefore show its own folders for a moment. Without
 * `data/`, a folder under its first name can be the data the next start repair opens. Both only as an
 * entry that cannot be deleted.
 *
 * It lists with the native `list`, which throws on every error and never follows a link:
 * expo-file-system reports an unreadable folder as empty on Android (#333).
 *
 * Logs: only `name`, `code` and `step` of an error, through `report`; never a path or a folder name.
 */
import { joinPath } from '../database/paths';
import type { FileTree } from '../files/file-stat';
import {
  DATA_DISCARD_FOLDER,
  DATA_FAILED_FOLDER,
  DATA_PREVIOUS_FOLDER,
  dataDamagedTime,
  isDataDamagedFolder,
  isUnusedStagingFolder,
  RESTORE_STAGING_FOLDER,
} from './backup-layout';
import { codeOfError, nameOfError, type ReportBackup } from './backup-service';

/**
 * What a folder can hold.
 * - `unused-backup`: an unpacked backup the app surely never used (`-unused`; ADR-0053, addendum on
 *   #419). Never "older data".
 * - `may-hold-newer-entries`: every other one. It is often the data from before a restore, but after a
 *   restore that was undone it can be the data from the backup, with entries made since (ADR-0055, cases
 *   C and E; ADR-0057, remaining risk 7). So it is not always older either.
 */
export type DataFolderContent = 'unused-backup' | 'may-hold-newer-entries';

/** A data folder the screen shows. */
export interface DataFolderAside {
  /**
   * When it was set aside, or when the restore that did so began, in ms UTC. It is not the age of the
   * data. Null for a rest under its first name, and if the name holds no time.
   */
  readonly setAsideAt: number | null;
  readonly content: DataFolderContent;
  /** The size of all its files, links not counted; null if nothing could be measured. */
  readonly sizeInBytes: number | null;
  /** Whether a part could not be read, so that `sizeInBytes` is only a minimum. */
  readonly sizeIsMinimum: boolean;
  /**
   * The name of the folder, only to choose it for a delete, never to show or log it. Null for a rest
   * under its first name, which is only shown: a start repair may still need it.
   */
  readonly deletableName: string | null;
}

/** The data folders set aside. */
export type DataFoldersAside =
  /** The latest set aside first, then the rests under their first name. */
  | { readonly status: 'read'; readonly folders: readonly DataFolderAside[] }
  /** The document directory could not be listed: nothing is known, and it may hold such folders. */
  | { readonly status: 'unreadable' };

/** What `readDataFoldersAside` needs. */
export interface ReadDataFoldersAsideOptions {
  readonly tree: Pick<FileTree, 'list' | 'lstat'>;
  /** The app's document directory, a plain absolute path without trailing `/`. */
  readonly documentDirectory: string;
  /** Receives the first read that failed in each folder, for dev logs. */
  readonly report: ReportBackup;
}

/** The `step` of the reports. */
const STEP = 'data-folders-aside';

/** The names a restore gives its folders; each stays only if it could not be renamed. */
const FIRST_NAMES: readonly string[] = [
  DATA_PREVIOUS_FOLDER,
  DATA_FAILED_FOLDER,
  DATA_DISCARD_FOLDER,
  RESTORE_STAGING_FOLDER,
];

/**
 * Every data folder set aside. Never throws for a failed read: a folder that cannot be read stays in the
 * list, and the document directory itself gives `unreadable`. A link or a file under a known name is left
 * out.
 */
export function readDataFoldersAside(options: ReadDataFoldersAsideOptions): DataFoldersAside {
  const { tree, documentDirectory, report } = options;
  const reportError = (error: unknown): void =>
    report({ name: nameOfError(error), code: codeOfError(error), step: STEP });
  let names: string[];
  try {
    names = tree
      .list(documentDirectory)
      .filter(({ type }) => type === 'directory')
      .map(({ name }) => name);
  } catch (error) {
    reportError(error);
    return { status: 'unreadable' };
  }

  const setAside = names
    .filter(isDataDamagedFolder)
    .sort()
    .sort((a, b) => (dataDamagedTime(b) ?? -1) - (dataDamagedTime(a) ?? -1));
  const underFirstName = FIRST_NAMES.filter((name) => names.includes(name));
  const folderOf = (name: string, deletableName: string | null): DataFolderAside => ({
    setAsideAt: dataDamagedTime(name),
    content: isUnusedStagingFolder(name) ? 'unused-backup' : 'may-hold-newer-entries',
    ...measure(tree, joinPath(documentDirectory, name), reportError),
    deletableName,
  });
  return {
    status: 'read',
    folders: [
      ...setAside.map((name) => folderOf(name, name)),
      ...underFirstName.map((name) => folderOf(name, null)),
    ],
  };
}

/** The size of all regular files below `folder`. Reports only the first failure. */
function measure(
  tree: ReadDataFoldersAsideOptions['tree'],
  folder: string,
  reportError: (error: unknown) => void,
): Pick<DataFolderAside, 'sizeInBytes' | 'sizeIsMinimum'> {
  let total = 0;
  let isComplete = true;
  const attempt = (read: () => void): void => {
    try {
      read();
    } catch (error) {
      if (isComplete) reportError(error);
      isComplete = false;
    }
  };
  // Not recursive: no depth of a damaged folder can overflow the stack.
  const toList = [folder];
  for (let path = toList.pop(); path !== undefined; path = toList.pop()) {
    const directory = path;
    attempt(() => {
      for (const { name, type } of tree.list(directory)) {
        const entryPath = joinPath(directory, name);
        if (type === 'directory') toList.push(entryPath);
        if (type === 'file') attempt(() => (total += fileSize(tree, entryPath)));
      }
    });
  }
  if (isComplete) return { sizeInBytes: total, sizeIsMinimum: false };
  return total === 0
    ? { sizeInBytes: null, sizeIsMinimum: false }
    : { sizeInBytes: total, sizeIsMinimum: true };
}

/**
 * The size of the file at `path`; 0 if it is gone or no file any more.
 *
 * @throws if it cannot be read, or its size is one no file can have.
 */
function fileSize(tree: ReadDataFoldersAsideOptions['tree'], path: string): number {
  const entry = tree.lstat(path);
  if (entry?.type !== 'file') return 0;
  if (!Number.isSafeInteger(entry.size) || entry.size < 0) throw new Error('impossible file size');
  return entry.size;
}
