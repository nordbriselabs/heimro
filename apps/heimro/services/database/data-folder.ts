/**
 * The checks of the document directory before the database is opened (ADR-0012, section 5): the
 * start opens `data/home.db` only in the two states the table allows without recovery, and
 * creates `data/` only on a first start. Every other state is left untouched for the start-up
 * recovery (#59).
 */
import type { SnapshotFiles } from '@nordbrise/home-core';

import {
  DATA_FAILED_FOLDER,
  DATA_PREVIOUS_FOLDER,
  RESTORE_MARKER_FILE,
  RESTORE_ROLLBACK_MARKER_FILE,
  RESTORE_STAGING_FOLDER,
} from '../backup/backup-layout';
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
  /** Creates the directory `path`, whose parent exists; throws if anything sits at `path`. */
  createDirectory(path: string): void;
}

/** The file operations that only read. */
type DataFolderReads = Pick<DatabaseFiles, 'kind' | 'list'>;

/** Whether the start may open the database, and why not. */
export type DataFolderCheck =
  /** `data/` exists and `home.db` may be opened (or created in an empty `data/`). */
  | 'ready'
  /** A state the start must not touch: a restore marker, a leftover of a swap, a lost database. */
  | 'unexpected';

/** The restore markers in the document directory (ADR-0012, section 4). */
export const RESTORE_MARKERS: readonly string[] = [
  RESTORE_MARKER_FILE,
  RESTORE_ROLLBACK_MARKER_FILE,
];

/**
 * Folders that, without a marker, only an interrupted swap leaves next to `data/` (ADR-0012 §5:
 * the normal start needs `data.previous/` absent, and "anything else" includes `data.failed/`
 * without a marker). `data.discard/` and `data.damaged-<ms>/` are not listed: the normal start's
 * leftover cleanup handles them.
 */
export const SWAP_FOLDERS: readonly string[] = [DATA_PREVIOUS_FOLDER, DATA_FAILED_FOLDER];

/** `data.previous/`, `data.failed/`, `data.discard/`, `data.damaged-<ms>/`. */
const DATA_FOLDER_VARIANT_PREFIX = `${DATA_FOLDER}.`;

/**
 * Checks the document directory and creates `data/` on a first start. Follows the two rows of
 * ADR-0012 section 5 without a marker:
 *
 * - `data/` exists and neither `data.previous/` nor `data.failed/` does: a normal start.
 *   `restore-staging/`, `data.discard/` and `data.damaged-<ms>/` may exist: the leftover cleanup
 *   (`services/backup/leftover-cleanup.ts`) removes the first two, and only the user deletes
 *   `data.damaged-<ms>/`. Inside `data/`, `home.db` must be a file, or `data/` must be empty (a first start that ended before the database was created). A `data/` with other
 *   entries but no `home.db` lost its database: opening would create an empty one over the
 *   user's files, so it is `unexpected`.
 * - Neither `data/`, `restore-staging/`, `snapshots/` nor any `data.*` entry exists: a first start,
 *   the only case where `data/` is created. `snapshots/` counts because it is created only after
 *   `data/` (`prepareSnapshotsFolder`) and never deleted: alone, it shows that `data/` was lost
 *   (ADR-0049). Whoever creates it earlier, or deletes `data/` before it, breaks this rule.
 *
 * Every other state is `unexpected`, and nothing is renamed, deleted or created. Checked before
 * the open, since expo-sqlite creates a missing parent folder itself.
 */
export function prepareDataFolder(files: DatabaseFiles, layout: DatabaseLayout): DataFolderCheck {
  const state = lookAtDataFolder(files, layout);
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

/** The checks of `prepareDataFolder`; changes nothing. */
function lookAtDataFolder(
  files: DataFolderReads,
  layout: DatabaseLayout,
): DataFolderCheck | 'first-start' {
  const names = files.list(layout.documentDirectory);
  if (names.some((name) => RESTORE_MARKERS.includes(name))) return 'unexpected';
  const dataKind = files.kind(layout.dataDirectory);
  if (dataKind === 'directory') {
    if (names.some((name) => SWAP_FOLDERS.includes(name))) return 'unexpected';
    return checkDatabaseFile(files, layout);
  }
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

function checkDatabaseFile(files: DataFolderReads, layout: DatabaseLayout): DataFolderCheck {
  const databaseKind = files.kind(joinPath(layout.dataDirectory, DATABASE_FILE));
  if (databaseKind === 'file') return 'ready';
  if (databaseKind === 'missing' && files.list(layout.dataDirectory).length === 0) return 'ready';
  return 'unexpected';
}

function isFirstStart(names: readonly string[]): boolean {
  return !names.some(
    (name) => name === RESTORE_STAGING_FOLDER || name.startsWith(DATA_FOLDER_VARIANT_PREFIX),
  );
}
