/**
 * The model of the data folders set aside, for the backup screen (ADR-0029 §5, ADR-0055 §4): every
 * `data.damaged-<ms>/`, also with `-unused` or `-unread`, and every rest of a restore that is still under
 * its first name because it could not be renamed. The app cannot open any of them.
 *
 * It only reads, never runs the leftover cleanup, takes no lock and needs no open database, so it works in
 * every state of the app. A running restore can therefore show its own folders for a moment: one under its
 * first name only as an entry that cannot be deleted, but one that already is `data.damaged-<created_at>/`
 * before the marker is deleted (P1 after the folder fallback and P2 (b), `restore-swap.ts`) like any other.
 * Without `data/`, a folder under its first name can be the data the next start repair opens, and every
 * other one can be the only copy of the data.
 *
 * So a `deletableName` never says that a folder can be spared. The delete
 * (`data-folder-aside-deletion.ts`) checks name and state again under the data lock.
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

/** What the files of a folder add up to. The delete recognises the shown folder by it. */
export interface DataFolderMeasure {
  /** The size of all its files, links not counted; null if nothing could be measured. */
  readonly sizeInBytes: number | null;
  /** Whether a part could not be read, so that `sizeInBytes` is only a minimum. */
  readonly sizeIsMinimum: boolean;
  /**
   * When the newest of the files that could be read was written, in ms since the epoch. Only to recognise
   * the folder, never to show as the age of the data. Null without such a file, or if one has no time.
   */
  readonly newestFileAt: number | null;
}

/** What the name of a data folder set aside says, without a look into it. */
export interface NamedDataFolder {
  /**
   * When it was set aside, or when the restore that did so began, in ms UTC. It is not the age of the
   * data. Null for a rest under its first name, and if the name holds no time.
   */
  readonly setAsideAt: number | null;
  readonly content: DataFolderContent;
  /**
   * The name of the folder, only to choose it for a delete, never to show or log it. Null for a rest
   * under its first name, which is only shown: a start repair may still need it.
   */
  readonly deletableName: string | null;
}

/** A data folder the screen shows. */
export interface DataFolderAside extends NamedDataFolder, DataFolderMeasure {}

/** The data folders set aside. */
export type DataFoldersAside<Folder = DataFolderAside> =
  /** The latest set aside first, then the rests under their first name. */
  | { readonly status: 'read'; readonly folders: readonly Folder[] }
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
export const RESTORE_FOLDER_FIRST_NAMES: readonly string[] = [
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
  const { tree, documentDirectory } = options;
  const reportError = reporterOf(options);
  return listFolders(options, (name, folder) => ({
    ...folder,
    ...measureDataFolder(tree, joinPath(documentDirectory, name), reportError),
  }));
}

/** `readDataFoldersAside` without a look into the folders, which can take long with many photos. */
export function nameDataFoldersAside(
  options: ReadDataFoldersAsideOptions,
): DataFoldersAside<NamedDataFolder> {
  return listFolders(options, (_name, folder) => folder);
}

function reporterOf({ report }: ReadDataFoldersAsideOptions): (error: unknown) => void {
  return (error) => report({ name: nameOfError(error), code: codeOfError(error), step: STEP });
}

function listFolders<Folder>(
  options: ReadDataFoldersAsideOptions,
  complete: (name: string, folder: NamedDataFolder) => Folder,
): DataFoldersAside<Folder> {
  const reportError = reporterOf(options);
  let names: string[];
  try {
    const found = options.tree
      .list(options.documentDirectory)
      .filter(({ type }) => type === 'directory')
      .map(({ name }) => name);
    // A damaged directory may name an entry twice. Counted twice, it would look like a second copy.
    names = [...new Set(found)];
  } catch (error) {
    reportError(error);
    return { status: 'unreadable' };
  }

  const setAside = names
    .filter(isDataDamagedFolder)
    .sort()
    .sort((a, b) => (dataDamagedTime(b) ?? -1) - (dataDamagedTime(a) ?? -1));
  const underFirstName = RESTORE_FOLDER_FIRST_NAMES.filter((name) => names.includes(name));
  const folderOf = (name: string, deletableName: string | null): Folder =>
    complete(name, {
      setAsideAt: dataDamagedTime(name),
      content: isUnusedStagingFolder(name) ? 'unused-backup' : 'may-hold-newer-entries',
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

/** Measures all regular files below `folder`. Never throws; reports only the first failure. */
export function measureDataFolder(
  tree: ReadDataFoldersAsideOptions['tree'],
  folder: string,
  reportError: (error: unknown) => void,
): DataFolderMeasure {
  let total = 0;
  let newest: number | null = null;
  let hasUnknownTime = false;
  const addFile = (path: string): void => {
    const file = tree.lstat(path);
    // Gone since the listing, or no file any more.
    if (file?.type !== 'file') return;
    const { size, mtimeMs } = file;
    if (!Number.isSafeInteger(size) || size < 0) throw new Error('impossible file size');
    total += size;
    if (mtimeMs === undefined) hasUnknownTime = true;
    else newest = Math.max(newest ?? mtimeMs, mtimeMs);
  };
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
        if (type === 'file') attempt(() => addFile(entryPath));
      }
    });
  }
  const newestFileAt = hasUnknownTime ? null : newest;
  if (isComplete) return { sizeInBytes: total, sizeIsMinimum: false, newestFileAt };
  return total === 0
    ? { sizeInBytes: null, sizeIsMinimum: false, newestFileAt }
    : { sizeInBytes: total, sizeIsMinimum: true, newestFileAt };
}
