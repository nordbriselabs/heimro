/**
 * What the running restore (`restore-swap.ts`) and the start repair (`restore-recovery.ts`) share:
 * the names a restore uses in the document directory, the file operations, and the check before each
 * of them.
 *
 * **Links.** Every decision comes from the injected `FileStat` (ADR-0015): an entry is renamed or
 * deleted only if `lstat` shows the expected type and `realpath` shows it at exactly the path it is
 * named by below `realpath(<document>)`, and a rename only if nothing sits at its target. A link or
 * another entry type fails the step; nothing is renamed, deleted or created through it. The
 * `RestoreSwapFiles` adapter confirms that again right before it acts.
 */
import { DATA_FOLDER, DATABASE_FILE, joinPath } from '../database/paths';
import {
  BACKUPS_FOLDER,
  DATA_DAMAGED_PREFIX,
  DATA_DISCARD_FOLDER,
  DATA_FAILED_FOLDER,
  DATA_PREVIOUS_FOLDER,
  KEPT_ZIP_PREFIX,
  PENDING_ZIP,
  RESTORE_CHECK_STARTED,
  RESTORE_MARKER_FILE,
  RESTORE_ROLLBACK_MARKER_FILE,
  RESTORE_STAGING_FOLDER,
  SAFETY_BACKUPS_FOLDER,
  SAFETY_ZIP,
} from './backup-layout';
import type { RestoreMarkerFile } from './restore-marker';
import { readRestoreNumber, type RestoreNumberFiles } from './restore-number';
import { STORED_FILES_FOLDER } from './snapshot-files';

/**
 * Adapter: the file operations of the swap. Paths are plain absolute paths in the document
 * directory. Unlike the leftover cleanup's `LeftoverFiles`, `rename` may name `data/`. Each call
 * throws if it fails, and none acts through a link. The callers decide with `fileStat`.
 */
export interface RestoreSwapFiles extends RestoreNumberFiles {
  /**
   * Renames a file or folder within its folder with a real rename, never a copy (iOS `moveItem`,
   * Android `Files.move`, ADR-0012 §5); throws if anything sits at `to`.
   */
  rename(from: string, to: string): void;
  /** Creates a new, empty regular file at `path`; throws if anything sits there. */
  createEmptyFile(path: string): void;
  /** Deletes the regular file `path`, never through a link. */
  removeFile(path: string): void;
  /**
   * Deletes the folder `path` with everything inside it, never through a link: a link or another
   * entry type anywhere inside makes it throw before anything is deleted.
   */
  removeDirectory(path: string): void;
}

/** Why a step refused an entry; a fixed identifier, never the path. */
export type RestoreSwapRefusal =
  /** The entry is missing, or of another type than the step expects (a link included). */
  | 'unexpected-entry'
  /** Something sits at a rename's target already. */
  | 'target-exists'
  /** The entry does not resolve to the path it is named by: a link on the way. */
  | 'redirected';

/** An entry was refused before anything was renamed, deleted or created through it. */
export class RestoreSwapPathRefusedError extends Error {
  override readonly name = 'RestoreSwapPathRefusedError';
  readonly code = 'restoreSwapPathRefused';
  readonly reason: RestoreSwapRefusal;

  constructor(reason: RestoreSwapRefusal) {
    super(`the restore swap refused a path: ${reason}`);
    this.reason = reason;
  }
}

/** The code reported for a step that failed. */
export const STEP_FAILED_CODE = 'restoreSwapStepFailed';

/** The paths of one run. */
export interface RestorePaths {
  readonly data: string;
  readonly previous: string;
  readonly staging: string;
  readonly failed: string;
  readonly discard: string;
  readonly damagedPrefix: string;
  readonly marker: string;
  readonly rollbackMarker: string;
  readonly checkStarted: string;
  readonly database: string;
  readonly storedFiles: string;
  readonly pendingZip: string;
  readonly safetyZip: string;
  readonly keptZipPrefix: string;
}

export function restorePaths(documentDirectory: string): RestorePaths {
  const inDocuments = (name: string): string => joinPath(documentDirectory, name);
  const data = inDocuments(DATA_FOLDER);
  const safety = joinPath(inDocuments(BACKUPS_FOLDER), SAFETY_BACKUPS_FOLDER);
  return {
    data,
    previous: inDocuments(DATA_PREVIOUS_FOLDER),
    staging: inDocuments(RESTORE_STAGING_FOLDER),
    failed: inDocuments(DATA_FAILED_FOLDER),
    discard: inDocuments(DATA_DISCARD_FOLDER),
    damagedPrefix: inDocuments(DATA_DAMAGED_PREFIX),
    marker: inDocuments(RESTORE_MARKER_FILE),
    rollbackMarker: inDocuments(RESTORE_ROLLBACK_MARKER_FILE),
    checkStarted: inDocuments(RESTORE_CHECK_STARTED),
    database: joinPath(data, DATABASE_FILE),
    storedFiles: joinPath(data, STORED_FILES_FOLDER),
    pendingZip: joinPath(safety, PENDING_ZIP),
    safetyZip: joinPath(safety, SAFETY_ZIP),
    keptZipPrefix: joinPath(safety, KEPT_ZIP_PREFIX),
  };
}

/** SQLite's write-ahead log of the `home.db` in `folder`. */
export function databaseLogIn(folder: string): string {
  return joinPath(folder, `${DATABASE_FILE}-wal`);
}

/** The entry types a restore renames and deletes. */
export type SwapEntryKind = 'file' | 'directory';

/** The link-safe checks and actions on entries in the document directory. */
export interface ConfirmingEntries {
  /**
   * Throws unless the entry at `path` is of `kind` by `lstat` and sits at exactly the path it is
   * named by after every link. Returns its size for a file, 0 for a folder.
   */
  confirm(path: string, kind: SwapEntryKind): number;
  /** False if nothing sits at `path`; true if an entry of `kind` does (confirmed); else throws. */
  isPresent(path: string, kind: SwapEntryKind): boolean;
  /** Whether nothing sits at `path`. */
  isFree(path: string): boolean;
  /** Throws unless nothing sits at `path`. */
  confirmAbsent(path: string): void;
  /** Renames the confirmed entry of `kind` at `from` to `to`, at which nothing may sit. */
  rename(from: string, to: string, kind: SwapEntryKind): void;
  /** Deletes the confirmed entry of `kind` at `path`, if anything sits there. */
  removeIfPresent(path: string, kind: SwapEntryKind): void;
  /**
   * The first of `nameFor(ms)`, `nameFor(ms + 1)` and so on at which nothing sits. A clock before 1970
   * counts from 0: the lists of what was set aside know no name with a negative number (#656).
   */
  freeName(ms: number, nameFor: (ms: number) => string): string;
}

/**
 * The checks of `ConfirmingEntries` over `files`. `realpath(<document>)` is resolved once per run,
 * on first use: R12 confirms every restored file, up to the 100,000 entries of a backup.
 */
export function confirmingEntries(files: RestoreSwapFiles): ConfirmingEntries {
  const { fileStat, documentDirectory } = files;
  let realDocument: string | null = null;
  const confirm = (path: string, kind: SwapEntryKind): number => {
    const entry = fileStat.lstat(path);
    if (entry?.type !== kind) throw new RestoreSwapPathRefusedError('unexpected-entry');
    realDocument ??= fileStat.realpath(documentDirectory);
    const expected = realDocument + path.slice(documentDirectory.length);
    if (fileStat.realpath(path) !== expected) throw new RestoreSwapPathRefusedError('redirected');
    return entry.type === 'file' ? entry.size : 0;
  };
  const isPresent = (path: string, kind: SwapEntryKind): boolean => {
    if (fileStat.lstat(path) === null) return false;
    confirm(path, kind);
    return true;
  };
  const isFree = (path: string): boolean => fileStat.lstat(path) === null;
  const confirmAbsent = (path: string): void => {
    if (!isFree(path)) throw new RestoreSwapPathRefusedError('target-exists');
  };
  return {
    confirm,
    isPresent,
    isFree,
    confirmAbsent,
    rename: (from, to, kind) => {
      confirm(from, kind);
      confirmAbsent(to);
      files.rename(from, to);
    },
    removeIfPresent: (path, kind) => {
      if (!isPresent(path, kind)) return;
      if (kind === 'file') files.removeFile(path);
      else files.removeDirectory(path);
    },
    freeName: (ms, nameFor) => {
      let free = Math.max(0, ms);
      while (!isFree(nameFor(free))) free += 1;
      return nameFor(free);
    },
  };
}

/**
 * Throws unless `file` is a regular file of its size at its own path in `folder`, the `files/` of a
 * data folder.
 */
export function confirmStoredFile(
  entries: ConfirmingEntries,
  folder: string,
  file: RestoreMarkerFile,
): void {
  const size = entries.confirm(joinPath(folder, file.path), 'file');
  if (size !== file.size) throw new RestoreSwapPathRefusedError('unexpected-entry');
}

/** Whether the `home.db-wal` in `folder` is missing or empty. Throws for another entry there. */
export function isDatabaseLogEmpty(entries: ConfirmingEntries, folder: string): boolean {
  const log = databaseLogIn(folder);
  return entries.isFree(log) || entries.confirm(log, 'file') === 0;
}

/**
 * True if `folder` surely holds no number of a restore: none in the header of `home.db`, and no log that
 * could still hold one. Ask only after the connection was closed.
 *
 * @throws whatever keeps it from being read; nothing is known then.
 */
export async function surelyHasNoNumber(
  files: RestoreNumberFiles,
  entries: ConfirmingEntries,
  folder: string,
): Promise<boolean> {
  const reading = await readRestoreNumber(files, folder);
  if (reading.status === 'failed') throw reading.error;
  return reading.status === 'none' && isDatabaseLogEmpty(entries, folder);
}

export { nameOfError as nameOf } from '../error-names';
