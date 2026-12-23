/**
 * What support data packs (ADR-0012 §6, #162): per data folder found in the document directory
 * (`data/`, `data.previous/`, `data.failed/`, `data.discard/`, `data.damaged-<ms>/`,
 * `restore-staging/`) only its known layout – `home.db`, `home.db-wal` and `files/` down to the
 * path rule's eight levels, with names that pass the path rule. No `-shm` (SQLite rebuilds it
 * from the WAL), nothing else in the folder, nothing outside it.
 *
 * Every decision is made with the injected `FileStat` (ADR-0015): `lstat` never follows a link,
 * so a link, a socket or a device is skipped, and every file's `realpath` must lie inside the
 * real path of its data folder. Only reads: nothing is renamed, deleted or opened as a database.
 */
import { isStoredFilePath } from '@nordbrise/home-core';

import { DATA_FOLDER, DATABASE_FILE, joinPath } from '../database/paths';
import type { FileStat } from '../files/file-stat';
import { DATA_DAMAGED_PREFIX, DATA_DISCARD_FOLDER, RESTORE_STAGING_FOLDER } from './backup-layout';
import { STORED_FILES_FOLDER } from './snapshot-files';

/**
 * The write-ahead log next to `home.db`; packed raw, since it may hold the latest writes. Also
 * counted by the safety backup's estimate (`safety-backup-estimate.ts`).
 */
export const WAL_FILE = `${DATABASE_FILE}-wal`;

/** Most segments of a stored file path (ADR-0012 §1, path rule). */
const MAX_STORED_PATH_SEGMENTS = 8;

const SEPARATOR = '/';

/** The data folders with a fixed name, as ADR-0012 §6 lists them. */
const FIXED_DATA_FOLDERS: ReadonlySet<string> = new Set([
  DATA_FOLDER,
  'data.previous',
  'data.failed',
  DATA_DISCARD_FOLDER,
  RESTORE_STAGING_FOLDER,
]);

/** `data.damaged-<ms>`: the `<ms>` a decimal number without sign or leading zeros. */
const DAMAGED_FOLDER_SUFFIX = /^(0|[1-9][0-9]{0,15})$/;

/** One file support data packs. */
export interface SupportDataSource {
  /** The entry name in the ZIP: `<data folder>/home.db`, `<data folder>/files/<stored path>`. */
  readonly name: string;
  /** The plain absolute path of the file. */
  readonly path: string;
  /** Its size as `lstat` reported it, in bytes. */
  readonly size: number;
  /** The real path of its data folder, which the file's real path must stay inside. */
  readonly folderRealPath: string;
}

/** What `findSupportDataSources` reads. */
export interface SupportDataSourceFiles {
  /** File facts without following links (ADR-0015). */
  readonly fileStat: FileStat;
  /** The names of the entries directly inside the folder `path`. */
  list(path: string): readonly string[];
}

/**
 * A file of a data folder resolves to a real path outside the real path of that folder: a link
 * or a race moved it. Thrown rather than skipping it, so support data never holds a file from
 * elsewhere in the sandbox. `message` holds no path.
 */
export class SupportDataSourceOutsideError extends Error {
  override readonly name = 'SupportDataSourceOutsideError';
  readonly code = 'supportDataSourceOutside';

  constructor() {
    super('a support data file lies outside its data folder');
  }
}

/**
 * Every file support data packs, in a fixed order: data folders by name, and per folder
 * `home.db`, `home.db-wal`, then the stored files depth-first by name. An entry that is no regular
 * file (a folder, a link, another type) or whose name breaks the path rule is left out.
 *
 * @param documentDirectory the app's document directory, a plain absolute path.
 * @throws {SupportDataSourceOutsideError} if a file resolves outside its data folder.
 * @throws whatever `FileStat` or `list` throws: an unreadable entry ends the support data, it is
 *   never silently left out. The native `list` types every entry of the folder, so one defective
 *   entry in `data/files/` is enough, whatever its name. Kept that way (#335): `list` does not say
 *   which entry failed, so skipping it would take the expo-file-system listing, which may be
 *   incomplete without an error, and the ZIP has no field to say that a file is missing.
 */
export function findSupportDataSources(
  documentDirectory: string,
  files: SupportDataSourceFiles,
): SupportDataSource[] {
  const folderNames = [...files.list(documentDirectory)].filter(isDataFolderName).sort();
  return folderNames.flatMap((folderName) =>
    findDataFolderSources(joinPath(documentDirectory, folderName), folderName, files),
  );
}

/** Whether `name` is one of the data folders ADR-0012 §6 names. */
function isDataFolderName(name: string): boolean {
  if (FIXED_DATA_FOLDERS.has(name)) return true;
  return (
    name.startsWith(DATA_DAMAGED_PREFIX) &&
    DAMAGED_FOLDER_SUFFIX.test(name.slice(DATA_DAMAGED_PREFIX.length))
  );
}

/**
 * The known layout of one data folder, in the order of `findSupportDataSources`: `home.db`,
 * `home.db-wal`, then the stored files. None if `folderPath` is no folder (a link is never
 * followed). Also used for the size estimate of the safety backup (`safety-backup-estimate.ts`).
 *
 * @param folderName the folder's name, the first segment of every source's `name`.
 * @throws as `findSupportDataSources` does.
 */
export function findDataFolderSources(
  folderPath: string,
  folderName: string,
  files: SupportDataSourceFiles,
): SupportDataSource[] {
  const { fileStat } = files;
  if (fileStat.lstat(folderPath)?.type !== 'directory') return [];
  const folder: DataFolder = {
    name: folderName,
    path: folderPath,
    canonicalPath: fileStat.realpath(folderPath),
  };
  const sources: SupportDataSource[] = [];
  for (const databaseFile of [DATABASE_FILE, WAL_FILE]) {
    const source = regularFileSource(folder, databaseFile, files);
    if (source !== null) sources.push(source);
  }
  const storedFilesPath = joinPath(folderPath, STORED_FILES_FOLDER);
  if (fileStat.lstat(storedFilesPath)?.type === 'directory') {
    collectStoredFiles(folder, '', files, sources);
  }
  return sources;
}

/** A data folder found, with the real path its files must lie in. */
interface DataFolder {
  readonly name: string;
  readonly path: string;
  readonly canonicalPath: string;
}

/**
 * Adds the stored files below `files/<storedFolder>` (`''` for `files/` itself), depth-first by
 * name. A folder is entered only while a file below it can still pass the path rule.
 */
function collectStoredFiles(
  folder: DataFolder,
  storedFolder: string,
  files: SupportDataSourceFiles,
  sources: SupportDataSource[],
): void {
  const storedFilesPath = joinPath(folder.path, STORED_FILES_FOLDER);
  const listedPath =
    storedFolder === '' ? storedFilesPath : joinPath(storedFilesPath, storedFolder);
  for (const name of [...files.list(listedPath)].sort()) {
    const storedPath = storedFolder === '' ? name : `${storedFolder}${SEPARATOR}${name}`;
    // A name outside the rule is not looked at further. The native `list` has already typed it,
    // and would have thrown if that failed (`findSupportDataSources`).
    if (!isStoredFilePath(storedPath)) continue;
    const relativePath = `${STORED_FILES_FOLDER}${SEPARATOR}${storedPath}`;
    const entry = files.fileStat.lstat(joinPath(folder.path, relativePath));
    if (entry?.type === 'directory') {
      if (segmentCount(storedPath) < MAX_STORED_PATH_SEGMENTS) {
        collectStoredFiles(folder, storedPath, files, sources);
      }
      continue;
    }
    const source = regularFileSource(folder, relativePath, files);
    if (source !== null) sources.push(source);
  }
}

/**
 * The source for `<folder>/<relativePath>` if it is a regular file, checked to lie inside the
 * folder's real path; null for anything else (missing, a folder, a link, another type).
 */
function regularFileSource(
  folder: DataFolder,
  relativePath: string,
  files: SupportDataSourceFiles,
): SupportDataSource | null {
  const path = joinPath(folder.path, relativePath);
  const entry = files.fileStat.lstat(path);
  if (entry?.type !== 'file') return null;
  if (!files.fileStat.realpath(path).startsWith(`${folder.canonicalPath}${SEPARATOR}`)) {
    throw new SupportDataSourceOutsideError();
  }
  return {
    name: `${folder.name}${SEPARATOR}${relativePath}`,
    path,
    size: entry.size,
    folderRealPath: folder.canonicalPath,
  };
}

function segmentCount(storedPath: string): number {
  return storedPath.split(SEPARATOR).length;
}
