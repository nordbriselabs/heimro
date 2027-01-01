/**
 * What support data packs (ADR-0012 §6, #162): per data folder found in the document directory
 * (`data/`, `data.previous/`, `data.failed/`, `data.discard/`, `data.damaged-<ms>/`,
 * `data.damaged-<ms>-unused/`, `data.damaged-<ms>-unread/`, `restore-staging/`) only its known
 * layout – `home.db`, `home.db-wal` and `files/` down to the path rule's eight levels, with names
 * that pass the path rule. No `-shm` (SQLite rebuilds it from the WAL), nothing else in the folder,
 * nothing outside it. If the data folder looked unexpected at the start, also the copies before
 * migrations in `snapshots/` (ADR-0051). To share the copies from before a restore, those and nothing
 * else (ADR-0061 §3, `findCopiesBeforeRestoreSources`).
 *
 * Every decision is made with the injected `FileStat` (ADR-0015): `lstat` never follows a link,
 * so a link, a socket or a device is skipped, and every file's `realpath` must lie inside the
 * real path of its data folder. Only reads: nothing is renamed, deleted or opened as a database.
 *
 * What cannot be packed is counted, never silently left out (ADR-0050, `support-data-gaps.ts`).
 */
import { isStoredFilePath } from '@nordbrise/home-core';

import {
  DATA_FOLDER,
  DATABASE_FILE,
  joinPath,
  nameOf,
  parentOf,
  parseSnapshotName,
  SNAPSHOTS_FOLDER,
} from '../database/paths';
import type { EntryStat, FileStat } from '../files/file-stat';
import { DATA_DISCARD_FOLDER, isDataDamagedFolder, RESTORE_STAGING_FOLDER } from './backup-layout';
import type { JudgedCopies } from './copies-before-restore';
import { namedRealPath } from './named-entry';
import { STORED_FILES_FOLDER } from './snapshot-files';
import {
  CountedGaps,
  type GapKind,
  type GapTolerantFiles,
  type MissingSupportData,
  type SourceGaps,
} from './support-data-gaps';

/**
 * The write-ahead log next to `home.db`; packed raw, since it may hold the latest writes. Also
 * counted by the safety backup's estimate (`safety-backup-estimate.ts`).
 */
export const WAL_FILE = `${DATABASE_FILE}-wal`;

/** The database files of a data folder in the order they are packed, with what each counts as. */
const DATABASE_FILES = [
  [DATABASE_FILE, 'databaseFiles'],
  [WAL_FILE, 'walFiles'],
] as const;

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
  /** What it counts as if it cannot be read after all. */
  readonly kind: Exclude<GapKind, 'folders'>;
  /**
   * Whether the app never changes the file once written. If its size is not the one `lstat`
   * reported, it is damaged then, and trying again does not help.
   */
  readonly neverChanges: boolean;
}

/** What `findSupportDataSources` found. */
export interface FoundSupportData {
  readonly sources: readonly SupportDataSource[];
  /** What is there but could not be found or examined. */
  readonly missing: MissingSupportData;
}

/** What `findSupportDataSources` looks for besides the data folders. */
export interface FindSupportDataOptions {
  /** Whether to pack the copies before migrations in `snapshots/` too (ADR-0051 §2). */
  readonly withSnapshots: boolean;
}

/** What `findSourcesIn` reads. */
export interface SupportDataSourceFiles {
  /** File facts without following links (ADR-0015). */
  readonly fileStat: FileStat;
  /** The names of the entries directly inside the folder `path`. */
  list(path: string): readonly string[];
}

/**
 * A file of a data folder resolves to a real path outside the real path of that folder: a link
 * or a race moved it. Support data throws it rather than skipping the file, so it never holds one
 * from elsewhere in the sandbox. `message` holds no path.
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
 * file (a link, another type), whose name breaks the path rule, that cannot be examined or whose
 * reported size no file can have is left out and counted in `missing`.
 *
 * The native `list` types every entry of a folder and throws at the first one it cannot type,
 * without saying which. The names then come from `listPossiblyIncomplete` and each one is examined
 * on its own, so one defective entry does not cost its whole folder. That list can lack names
 * without an error, so the folder counts as not fully known however good the list looks. If it is
 * the document directory, the fixed data folder names are looked up as well.
 *
 * With `withSnapshots`, the copies in `snapshots/` come last, by name.
 *
 * @param documentDirectory the app's document directory, a plain absolute path.
 * @throws {SupportDataSourceOutsideError} if a folder or file resolves elsewhere.
 */
export function findSupportDataSources(
  documentDirectory: string,
  files: GapTolerantFiles,
  { withSnapshots }: FindSupportDataOptions,
): FoundSupportData {
  const gaps = new CountedGaps(files);
  let names: readonly string[];
  try {
    names = files.list(documentDirectory);
  } catch {
    names = [...FIXED_DATA_FOLDERS, ...gaps.listFailed(documentDirectory)];
  }
  const dataSources = sortedNames(names)
    .filter(isDataFolderName)
    .flatMap((folderName) =>
      findDataFolderSources(joinPath(documentDirectory, folderName), folderName, files, gaps),
    );
  const snapshots = withSnapshots ? findSnapshotSources(documentDirectory, files, gaps) : [];
  return { sources: [...dataSources, ...snapshots], missing: gaps.read() };
}

/**
 * It is not known which copies are from before a restore: the number of the open data cannot be read, or
 * another start took its place meanwhile. Support data throws it: "nothing found" would be wrong.
 */
export class CopiesNotJudgedError extends Error {
  override readonly name = 'CopiesNotJudgedError';
  readonly code = 'copiesNotJudged';

  constructor() {
    super('it is not known which copies are from before a restore');
  }
}

/**
 * Only the copies in `snapshots/` from before a restore (ADR-0061 §3), by name: no data folder and no copy
 * of the app's own. An entry that is no regular file and a copy `judge` finds unclear count in `missing`; a
 * copy left out on purpose does not.
 *
 * If `snapshots/` cannot be listed, the names come from the second listing, as in
 * `findSupportDataSources`. That packs no wrong copy, since each one is judged by its own header.
 *
 * @param judge which of the entries with these names in `snapshots/` are from before a restore.
 * @throws {CopiesNotJudgedError} if `judge` does not know it.
 * @throws {SupportDataSourceOutsideError} if the folder or a copy resolves elsewhere.
 */
export async function findCopiesBeforeRestoreSources(
  documentDirectory: string,
  files: GapTolerantFiles,
  judge: (names: readonly string[]) => Promise<JudgedCopies>,
): Promise<FoundSupportData> {
  const gaps = new CountedGaps(files);
  const copies = findSnapshotSources(documentDirectory, files, gaps);
  const judged = await judge(copies.map(({ path }) => nameOf(path)));
  // Then a gap in the folder cannot be such a copy either.
  if (judged.status === 'none') return { sources: [], missing: new CountedGaps(files).read() };
  if (judged.status === 'unknown') throw new CopiesNotJudgedError();
  const names = new Set(judged.copies.map(({ name }) => name));
  const missing = gaps.read();
  return {
    sources: copies.filter(({ path }) => names.has(nameOf(path))),
    missing: { ...missing, databaseFiles: missing.databaseFiles + judged.unclear },
  };
}

/**
 * The finished copies before migrations in `snapshots/` (ADR-0051 §2), by name. Only names
 * `parseSnapshotName` accepts: a `.partial` or a side file of SQLite is no copy and no gap. A copy
 * counts as a database file. The folder is looked up by its name, not taken from a list.
 */
function findSnapshotSources(
  documentDirectory: string,
  files: GapTolerantFiles,
  gaps: CountedGaps,
): SupportDataSource[] {
  const folderPath = joinPath(documentDirectory, SNAPSHOTS_FOLDER);
  const folder = openFolder(folderPath, SNAPSHOTS_FOLDER, files, gaps);
  if (folder === null) return [];
  const walk: Walk = { folder, files, gaps, sources: [] };
  for (const name of namesIn(folderPath, files, gaps)) {
    if (parseSnapshotName(name) === null) continue;
    const entry = listedEntryAt(joinPath(folderPath, name), 'databaseFiles', files, gaps);
    if (entry !== null) addRegularFile(walk, name, 'databaseFiles', entry, true);
  }
  return walk.sources;
}

/** Each name once, sorted: a damaged folder may name an entry twice, a ZIP must not. */
function sortedNames(names: readonly string[]): string[] {
  return [...new Set(names)].sort();
}

/** Whether `name` is one of the data folders ADR-0012 §6 names. */
function isDataFolderName(name: string): boolean {
  return FIXED_DATA_FOLDERS.has(name) || isDataDamagedFolder(name);
}

/**
 * `findSourcesIn` for the folder at `folderPath`; none if it is no folder (a link is never followed)
 * or cannot be examined.
 *
 * @throws {SupportDataSourceOutsideError} if the folder resolves elsewhere or a file outside it.
 */
function findDataFolderSources(
  folderPath: string,
  folderName: string,
  files: GapTolerantFiles,
  gaps: CountedGaps,
): SupportDataSource[] {
  const folder = openFolder(folderPath, folderName, files, gaps);
  return folder === null ? [] : findSourcesIn(folder, files, gaps);
}

/**
 * The known layout of one data folder, in the order of `findSupportDataSources`: `home.db`,
 * `home.db-wal`, then the stored files. Every size is a safe integer ≥ 0. Also used for the size
 * estimate of the safety backup (`safety-backup-estimate.ts`).
 *
 * @param folder a folder the caller found at its path without following a link.
 * @param gaps what to do with an entry that cannot be packed.
 * @throws only what `gaps` throws.
 */
export function findSourcesIn(
  folder: DataFolder,
  files: SupportDataSourceFiles,
  gaps: SourceGaps,
): SupportDataSource[] {
  const walk: Walk = { folder, files, gaps, sources: [] };
  for (const [databaseFile, kind] of DATABASE_FILES) {
    const entry = entryAt(joinPath(folder.path, databaseFile), kind, files, gaps);
    if (entry !== null) addRegularFile(walk, databaseFile, kind, entry, false);
  }
  if (isDirectory(joinPath(folder.path, STORED_FILES_FOLDER), files, gaps)) {
    collectStoredFiles(walk, '');
  }
  return walk.sources;
}

/** A data folder found, with the real path its files must lie in. */
export interface DataFolder {
  /** Its name, the first segment of every source's `name`. */
  readonly name: string;
  readonly path: string;
  readonly canonicalPath: string;
}

/**
 * The folder at `path` directly in the document directory, or null if there is none or its real
 * path cannot be read (a gap). Its real path must be the one it names: a link that replaced the
 * folder right after `lstat` would otherwise make its target the folder the files may come from.
 *
 * @throws {SupportDataSourceOutsideError} if it resolves elsewhere.
 */
function openFolder(
  path: string,
  name: string,
  files: SupportDataSourceFiles,
  gaps: SourceGaps,
): DataFolder | null {
  if (!isDirectory(path, files, gaps)) return null;
  const { fileStat } = files;
  const realPaths = readOrGap('folders', gaps, () => ({
    actual: fileStat.realpath(path),
    named: namedRealPath({ fileStat, documentDirectory: parentOf(path), path }),
  }));
  if (realPaths === null) return null;
  if (realPaths.actual !== realPaths.named) throw new SupportDataSourceOutsideError();
  return { name, path, canonicalPath: realPaths.actual };
}

/** The names in the folder `path`, sorted; what `gaps` gives if it cannot be listed. */
function namesIn(path: string, files: SupportDataSourceFiles, gaps: SourceGaps): readonly string[] {
  let names: readonly string[];
  try {
    names = files.list(path);
  } catch (error) {
    names = gaps.listFailed(path, error);
  }
  return sortedNames(names);
}

/** The walk of one folder and the files it found so far. */
interface Walk {
  readonly folder: DataFolder;
  readonly files: SupportDataSourceFiles;
  readonly gaps: SourceGaps;
  readonly sources: SupportDataSource[];
}

/** What `read` returns, or null after telling `gaps` that it threw. */
function readOrGap<T>(kind: GapKind, gaps: SourceGaps, read: () => T): T | null {
  try {
    return read();
  } catch (error) {
    gaps.unreadable(kind, error);
    return null;
  }
}

/** The entry at `path`; null if there is none, or none that can be examined (a gap). */
function entryAt(
  path: string,
  kind: GapKind,
  files: SupportDataSourceFiles,
  gaps: SourceGaps,
): EntryStat | null {
  return readOrGap(kind, gaps, () => files.fileStat.lstat(path));
}

/** `entryAt` for an entry its folder listed: nothing there is a gap too. */
function listedEntryAt(
  path: string,
  kind: GapKind,
  files: SupportDataSourceFiles,
  gaps: SourceGaps,
): EntryStat | null {
  return readOrGap(kind, gaps, () => {
    const listed = files.fileStat.lstat(path);
    // Nothing deletes a file while support data holds the data lock.
    if (listed === null) gaps.leftOut(kind);
    return listed;
  });
}

/** Whether a folder is at `path`. Anything else there is a gap; nothing there is none. */
function isDirectory(path: string, files: SupportDataSourceFiles, gaps: SourceGaps): boolean {
  const entry = entryAt(path, 'folders', files, gaps);
  if (entry === null) return false;
  if (entry.type === 'directory') return true;
  gaps.leftOut('folders');
  return false;
}

/**
 * Adds the stored files below `files/<storedFolder>` (`''` for `files/` itself), depth-first by
 * name. A folder is entered only while a file below it can still pass the path rule.
 */
function collectStoredFiles(walk: Walk, storedFolder: string): void {
  const { folder, files, gaps } = walk;
  const storedFilesPath = joinPath(folder.path, STORED_FILES_FOLDER);
  const listedPath =
    storedFolder === '' ? storedFilesPath : joinPath(storedFilesPath, storedFolder);
  for (const name of namesIn(listedPath, files, gaps)) {
    const storedPath = storedFolder === '' ? name : `${storedFolder}${SEPARATOR}${name}`;
    // The app never writes such a name, so it is a damaged or foreign one and not looked at
    // further. One with U+FFFD (bytes that are no UTF-8) can only come from the second listing: the
    // native `list` refuses the whole folder for it.
    if (!isStoredFilePath(storedPath)) {
      gaps.leftOut('storedFiles');
      continue;
    }
    const relativePath = `${STORED_FILES_FOLDER}${SEPARATOR}${storedPath}`;
    const path = joinPath(folder.path, relativePath);
    const entry = listedEntryAt(path, 'storedFiles', files, gaps);
    if (entry === null) continue;
    if (entry.type !== 'directory') {
      addRegularFile(walk, relativePath, 'storedFiles', entry, true);
    } else if (segmentCount(storedPath) < MAX_STORED_PATH_SEGMENTS) {
      collectStoredFiles(walk, storedPath);
    } else {
      gaps.leftOut('folders');
    }
  }
}

/**
 * Adds `<folder>/<relativePath>`, whose `lstat` is `entry`, if it is a regular file inside the
 * folder's real path; a folder, a link, another type or a size no file can have is a gap.
 */
function addRegularFile(
  walk: Walk,
  relativePath: string,
  kind: SupportDataSource['kind'],
  entry: EntryStat,
  neverChanges: boolean,
): void {
  const { folder, files, gaps, sources } = walk;
  if (entry.type !== 'file') {
    gaps.leftOut(kind);
    return;
  }
  const path = joinPath(folder.path, relativePath);
  const realPath = readOrGap(kind, gaps, () => files.fileStat.realpath(path));
  if (realPath === null) return;
  if (!realPath.startsWith(`${folder.canonicalPath}${SEPARATOR}`)) {
    gaps.leadsOutside(kind, new SupportDataSourceOutsideError());
    return;
  }
  // `FileStat` does not check the size. For such a one the ZIP plan refuses the whole archive, and
  // the space check of a restore throws.
  if (!Number.isSafeInteger(entry.size) || entry.size < 0) {
    gaps.leftOut(kind);
    return;
  }
  sources.push({
    name: `${folder.name}${SEPARATOR}${relativePath}`,
    path,
    size: entry.size,
    folderRealPath: folder.canonicalPath,
    kind,
    neverChanges,
  });
}

function segmentCount(storedPath: string): number {
  return storedPath.split(SEPARATOR).length;
}
