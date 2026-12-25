/**
 * The checks of the document directory before the database is opened (ADR-0012, section 5): the
 * start opens `data/home.db` only in the two states the table allows without recovery, and
 * creates `data/` only on a first start. Every other state is left untouched for the start-up
 * recovery (#59).
 */
import type { SnapshotFiles } from '@nordbrise/home-core';

import {
  DATA_DISCARD_FOLDER,
  DATA_FAILED_FOLDER,
  DATA_PREVIOUS_FOLDER,
  isUnusedStagingFolder,
  RESTORE_MARKER_FILE,
  RESTORE_ROLLBACK_MARKER_FILE,
  RESTORE_STAGING_FOLDER,
} from '../backup/backup-layout';
import { STORED_FILES_FOLDER } from '../backup/snapshot-files';
import { DATA_FOLDER, DATABASE_FILE, joinPath, type DatabaseLayout } from './paths';

/** What sits at a path, without following a symbolic link where the platform allows it. */
export type EntryKind = 'file' | 'directory' | 'missing';

/**
 * Adapter: the file operations of the database start, over expo-file-system in the app and over
 * an in-memory fake in tests. Extends home-core's `SnapshotFiles` (for the copy before migrating)
 * with what the start needs on top. Paths are plain absolute paths, never `file://` URIs. Each
 * call throws if it fails.
 */
export interface DatabaseFiles extends SnapshotFiles {
  /** The app's document directory, as a plain absolute path. */
  readonly documentDirectory: string;
  /** What sits at `path`. */
  kind(path: string): EntryKind;
  /** The names of the entries directly inside the directory `path`. */
  list(path: string): readonly string[];
  /**
   * The size of the file `path` in bytes. Throws if it cannot be read or `path` is no file, and
   * never answers 0 for that: an empty `home.db` can count as a first start.
   */
  size(path: string): number;
  /** Creates the directory `path`, whose parent exists; throws if anything sits at `path`. */
  createDirectory(path: string): void;
}

/** The file operations that only read. */
type DataFolderReads = Pick<DatabaseFiles, 'kind' | 'list' | 'size'>;

/** Whether the start may open the database, and why not. */
export type DataFolderCheck =
  /** `data/` exists and `home.db` may be opened (or created, after a first start that ended early). */
  | 'ready'
  /** A state the start must not touch: a restore marker, a leftover of a swap, a lost database. */
  | 'unexpected';

/** The restore markers in the document directory (ADR-0012, section 4). */
export const RESTORE_MARKERS: readonly string[] = [
  RESTORE_MARKER_FILE,
  RESTORE_ROLLBACK_MARKER_FILE,
];

/**
 * Whether a restore marker or `data.previous/`, which counts as one here, stops the app from touching
 * anything. `names` are the names in the document directory. Each of them does, except one in
 * `tolerated`: the start repair of this start could not remove it and showed that `data/` is the data to
 * open all the same (`restore-recovery.ts`; ADR-0012, addenda on #430). Every other one is not in the
 * state the repair saw.
 */
export function isStoppedByRestoreMarker(
  names: readonly string[],
  tolerated: readonly string[] = [],
): boolean {
  return names.some(
    (name) =>
      (name === DATA_PREVIOUS_FOLDER || RESTORE_MARKERS.includes(name)) &&
      !tolerated.includes(name),
  );
}

/**
 * Folders that, without a marker, only an interrupted swap leaves next to `data/`: with one of them
 * the start repair runs first (`restore-recovery-need.ts`). `data.discard/` and `data.damaged-<ms>/` are
 * not listed: the normal start's leftover cleanup handles them.
 */
export const SWAP_FOLDERS: readonly string[] = [DATA_PREVIOUS_FOLDER, DATA_FAILED_FOLDER];

/** `data.previous/`, `data.failed/`, `data.discard/`, `data.damaged-<ms>/`, also with a suffix. */
const DATA_FOLDER_VARIANT_PREFIX = `${DATA_FOLDER}.`;

/** SQLite's write-ahead log next to `home.db`. */
const DATABASE_WAL_FILE = `${DATABASE_FILE}-wal`;

/**
 * Checks the document directory and creates `data/` on a first start. Follows the two rows of
 * ADR-0012 section 5 without a marker:
 *
 * - `data/` exists and `data.previous/` does not: a normal start. `data.failed/` is there only if the
 *   start repair, which runs before this check, could not rename it: `data/` is the data to open all
 *   the same (ADR-0012, addendum on #407).
 *   `restore-staging/`, `data.discard/` and `data.damaged-<ms>/` may exist: the leftover cleanup
 *   (`services/backup/leftover-cleanup.ts`) renames the first two to `data.damaged-<ms>/`, and only
 *   the user deletes such a folder. Inside `data/`, `home.db` must be a file, or `data/`
 *   must be empty (a first start that ended before the database was created). A `data/` with other
 *   entries but no `home.db` lost its database: opening would create an empty one over the user's
 *   files, so it is `unexpected`. An empty `data/`, or an empty `home.db` in it, is a first start
 *   that ended before SQLite wrote its first page, but only if nothing shows earlier data
 *   (`showsEarlierData`, ADR-0053); otherwise it is `unexpected` too.
 * - Neither `data/`, `restore-staging/`, `snapshots/` nor any `data.*` entry exists: a first start,
 *   the only case where `data/` is created. `snapshots/` counts because it is created only after
 *   `data/` (`prepareSnapshotsFolder`) and never deleted: alone, it shows that `data/` was lost
 *   (ADR-0049). Whoever creates it earlier, or deletes `data/` before it, breaks this rule.
 *
 * A marker or `data.previous/` in `toleratedMarkers` does not stop the start next to a `data/` with a
 * database (`isStoppedByRestoreMarker`). Without `data/`, or if `data/` or `home.db` is empty, it does:
 * next to either, nothing is a first start.
 *
 * Every other state is `unexpected`, and nothing is renamed, deleted or created. Checked before
 * the open, since expo-sqlite creates a missing parent folder itself.
 */
export function prepareDataFolder(
  files: DatabaseFiles,
  layout: DatabaseLayout,
  toleratedMarkers: readonly string[] = [],
): DataFolderCheck {
  const state = lookAtDataFolder(files, layout, toleratedMarkers);
  if (state !== 'first-start') return state;
  files.createDirectory(layout.dataDirectory);
  return 'ready';
}

/**
 * Whether `data/` and `snapshots/` are as a normal start needs them, by the rules of
 * `prepareDataFolder` and `prepareSnapshotsFolder`, but only read: for a restore after a start that
 * could not check them (`restore-start.ts`). A missing `snapshots/` is fine. A missing `data/` is
 * not, not even as on a first start: R11 could not rename it, with the marker already written.
 *
 * @throws whatever `files` throws; the state is unknown then.
 */
export function dataFolderIsInPlace(files: DataFolderReads, layout: DatabaseLayout): boolean {
  return (
    lookAtDataFolder(files, layout) === 'ready' && files.kind(layout.snapshotsDirectory) !== 'file'
  );
}

/**
 * Whether the start would open `data/` as it is now, by the rules of `prepareDataFolder`: with a
 * database, or empty and without a sign of earlier data. Only read, for the leftover cleanup.
 *
 * @throws whatever `files` throws; the state is unknown then.
 */
export function mayOpenDataFolder(
  files: DataFolderReads,
  layout: DatabaseLayout,
  toleratedMarkers: readonly string[] = [],
): boolean {
  return lookAtDataFolder(files, layout, toleratedMarkers) === 'ready';
}

/** The checks of `prepareDataFolder`; changes nothing. */
function lookAtDataFolder(
  files: DataFolderReads,
  layout: DatabaseLayout,
  toleratedMarkers: readonly string[] = [],
): DataFolderCheck | 'first-start' {
  const names = files.list(layout.documentDirectory);
  if (isStoppedByRestoreMarker(names, toleratedMarkers)) return 'unexpected';
  const dataKind = files.kind(layout.dataDirectory);
  if (dataKind === 'directory') return checkDatabaseFile(files, layout, names);
  if (dataKind === 'file' || !isFirstStart(names)) return 'unexpected';
  // Looked up, not taken from `names`: the list may be incomplete (`expo-database-files.ts`).
  if (files.kind(layout.snapshotsDirectory) !== 'missing') return 'unexpected';
  return 'first-start';
}

/**
 * Creates `snapshots/` if it is missing, so the copy before migrating has its folder. Only for use
 * while `data/` is in place (`prepareDataFolder`, ADR-0049).
 *
 * @returns `unexpected` if a file sits at its path; nothing is replaced then.
 */
export function prepareSnapshotsFolder(
  files: DatabaseFiles,
  layout: DatabaseLayout,
): DataFolderCheck {
  const kind = files.kind(layout.snapshotsDirectory);
  if (kind === 'file') return 'unexpected';
  if (kind === 'missing') files.createDirectory(layout.snapshotsDirectory);
  return 'ready';
}

/** `documentNames` are the names in the document directory. */
function checkDatabaseFile(
  files: DataFolderReads,
  layout: DatabaseLayout,
  documentNames: readonly string[],
): DataFolderCheck {
  const databaseKind = files.kind(layout.databasePath);
  if (databaseKind === 'directory') return 'unexpected';
  if (databaseKind === 'file') {
    if (files.size(layout.databasePath) > 0) return 'ready';
  } else if (files.list(layout.dataDirectory).length > 0) return 'unexpected';
  return showsEarlierData(files, layout, documentNames) ? 'unexpected' : 'ready';
}

/**
 * Whether anything next to an empty `home.db` or in and next to an empty `data/` shows that the app
 * had data before (ADR-0053). SQLite would create a new database there, so the app would hide the
 * loss, and delete a WAL, which can hold the last changes. A first start that ended early leaves none
 * of these:
 *
 * - an old data folder (`data.*`), as for a first start;
 * - a restore marker, also a tolerated one: a restore writes it only next to data that it keeps;
 * - `data/files/`, which is created with the first stored file, so after the database;
 * - a WAL with content: SQLite writes to it only once `home.db` has its first page;
 * - an entry in `snapshots/`: a copy, also an unfinished one, is taken only of a database with data.
 *
 * `home.db-journal` is no sign: SQLite uses it while it writes the first page. Neither is
 * `restore-staging/`, which a restore that ended early leaves next to any `data/`, nor
 * `data.damaged-<ms>-unused/`, the name the cleanup gives such a folder if the app surely never used
 * it. Every other `data.*` counts, since it may hold the user's data.
 *
 * Names in `data/`, `data.discard/` and `data.failed/` are both listed and looked up, since either can
 * miss an entry that is there (`expo-database-files.ts`). `data.damaged-<ms>/` can only be listed: its
 * name has a changing part.
 *
 * @throws whatever `files` throws; the state is unknown then.
 */
function showsEarlierData(
  files: DataFolderReads,
  layout: DatabaseLayout,
  documentNames: readonly string[],
): boolean {
  if (documentNames.some((name) => isDataFolderVariant(name) && !isUnusedStagingFolder(name))) {
    return true;
  }
  const isInDocuments = (name: string): boolean =>
    files.kind(joinPath(layout.documentDirectory, name)) !== 'missing';
  if (isInDocuments(DATA_DISCARD_FOLDER) || isInDocuments(DATA_FAILED_FOLDER)) return true;
  if (documentNames.some((name) => RESTORE_MARKERS.includes(name))) return true;
  const names = files.list(layout.dataDirectory);
  const isThere = (name: string): boolean =>
    names.includes(name) || files.kind(joinPath(layout.dataDirectory, name)) !== 'missing';
  if (isThere(STORED_FILES_FOLDER)) return true;
  if (isThere(DATABASE_WAL_FILE)) {
    if (files.size(joinPath(layout.dataDirectory, DATABASE_WAL_FILE)) > 0) return true;
  }
  // A file at `snapshots/` is refused by `prepareSnapshotsFolder` and `dataFolderIsInPlace`.
  return (
    files.kind(layout.snapshotsDirectory) === 'directory' &&
    files.list(layout.snapshotsDirectory).length > 0
  );
}

function isFirstStart(names: readonly string[]): boolean {
  return !names.some(
    (name) =>
      name === RESTORE_STAGING_FOLDER ||
      RESTORE_MARKERS.includes(name) ||
      isDataFolderVariant(name),
  );
}

function isDataFolderVariant(name: string): boolean {
  return name.startsWith(DATA_FOLDER_VARIANT_PREFIX);
}
