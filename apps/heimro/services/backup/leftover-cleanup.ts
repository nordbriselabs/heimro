/**
 * The leftover cleanup of ADR-0012 section 5, run by the normal start, before a backup (B1) and
 * before a restore (R0). It removes what an interrupted backup or restore left behind, so no
 * leftover blocks the next run: renames and `VACUUM INTO` never overwrite.
 *
 * It never runs with a restore marker or `data.previous/`, except one that this start tolerates
 * (`toleratedMarkers`), and it never touches either. It never touches `data/`: every path it names is a
 * fixed name next to `data/` or below `backups/`.
 *
 * What a restore left of either data set is renamed, never deleted (ADR-0055 §4): `restore-staging/`
 * and `data.discard/` to `data.damaged-<ms>/`, and `pending.zip` to `kept-<ms>.zip`. No sign here
 * proves that another copy of that data exists, or that the app never used it: without `fsync` a power
 * loss can undo any rename. So an intact `safety.zip` can belong to an earlier restore, and
 * `restore-staging/` can be the restored data with entries added since. Only the user deletes them.
 * A staging that has neither a number nor a log gets the name `data.damaged-<ms>-unused/`, so that it
 * does not count as earlier data next to a database that never started (`stagingWasNeverUsed`).
 *
 * Without a `data/` that the start would open (`mayOpenDataFolder`), `restore-staging/`, `data.discard/`
 * or `data.failed/` may hold the only data. The cleanup then touches nothing at all, whoever calls it:
 * the backups it would delete or rename may be the only other copy (ADR-0012, addendum on #393).
 *
 * A manual backup counts as finished only if its ZIP's end record is intact (founder decision on
 * PR #172): a power loss right after B8's rename can cut it short. It can also undo that rename, so a
 * `*.zip.partial` that is not provably cut short gets its final name instead of being deleted
 * (ADR-0054, addendum point 5).
 *
 * It also removes the `snapshots/<copy name>.partial` a crash during the `VACUUM INTO` of a copy
 * before migrating leaves behind (#173): home-core removes such a file only when the same path is
 * tried again, which never happens, since the name holds the `<ms>`. That step only reports its
 * errors and never fails the cleanup: a leftover in `snapshots/` blocks no backup or restore.
 */
import {
  END_RECORDS_MAX_LENGTH,
  hasIntactEndRecord,
  isUnusedStagingHeader,
  SQLITE_HEADER_BYTES,
} from '@nordbrise/home-core';

import {
  isStoppedByRestoreMarker,
  mayOpenDataFolder,
  RESTORE_MARKERS,
  type EntryKind,
} from '../database/data-folder';
import {
  DATABASE_FILE,
  databaseLayout,
  joinPath,
  parseSnapshotName,
  SNAPSHOTS_FOLDER,
} from '../database/paths';
import {
  BACKUP_WORK_FOLDER,
  BACKUPS_FOLDER,
  DATA_DAMAGED_PREFIX,
  DATA_DISCARD_FOLDER,
  DATA_FAILED_FOLDER,
  DATA_PREVIOUS_FOLDER,
  KEPT_ZIP_PREFIX,
  MANUAL_BACKUPS_FOLDER,
  PARTIAL_SUFFIX,
  PENDING_ZIP,
  RESTORE_CHECK_STARTED,
  RESTORE_INTERRUPTED_NOTICED_FILE,
  RESTORE_RECOVERY_GUARD_FILE,
  RESTORE_STAGING_FOLDER,
  SAFETY_BACKUPS_FOLDER,
  UNUSED_STAGING_SUFFIX,
  ZIP_SUFFIX,
} from './backup-layout';
import { EntryNotAFileError } from './entry-errors';
import { removeOrClearFolder } from './manual-backup-folder-removal';
import {
  isProvablyCutShort,
  judgeManualBackupFolders,
  keptManualBackupFolders,
  listManualBackupFolders,
} from './manual-backup-folders';
import { STORED_FILES_FOLDER } from './snapshot-files';

/** Moved to `entry-errors.ts`; re-exported so existing imports keep working. */
export { EntryNotAFileError };

/** The size of a file and its last bytes. */
export interface FileEnd {
  /** Size of the file in bytes. */
  readonly size: number;
  /** The last `min(size, maxLength)` bytes. */
  readonly tail: Uint8Array;
}

/** The size of a file and its first bytes. */
export interface FileStart {
  /** Size of the file in bytes. */
  readonly size: number;
  /** The first `min(size, maxLength)` bytes. */
  readonly start: Uint8Array;
}

/**
 * What stayed in a folder after `LeftoverFiles.clearDirectory`; the folder itself always stays.
 * Holds no name or path, so a caller can report it as it is.
 */
export interface ClearedDirectory {
  /**
   * How many regular files and folders stayed because their name ends neither in `.zip` nor in
   * `.partial` (such as `normal-mode.mark`). Clearing never removes them; nothing went wrong.
   */
  readonly keptByName: number;
  /**
   * One error per entry that stayed although clearing looked at it: a link or another entry type
   * under any name (`EntryTypeRefusedError`), a folder named `*.zip` or `*.partial`
   * (`EntryNotAFileError`), or an `lstat`, a link check or a delete that threw. Report only its
   * name and code: an error of the platform may carry a path in its message.
   */
  readonly refused: readonly unknown[];
}

/**
 * Adapter: the file operations of the leftover cleanup, over expo-file-system in the app and an
 * in-memory fake in tests. Paths are plain absolute paths. Each call throws if it fails.
 */
export interface LeftoverFiles {
  /** The app's document directory, as a plain absolute path. */
  readonly documentDirectory: string;
  /**
   * What sits at `path` itself, never following a link. Throws for a symbolic link or another
   * entry type, so no step acts on one (#175).
   */
  kind(path: string): EntryKind;
  /** The names of the entries directly inside the directory `path`. */
  list(path: string): readonly string[];
  /**
   * The size in bytes of the file `path` itself; throws for anything else. For the looks at `data/`
   * (`dataFolderIsInPlace`, `mayOpenDataFolder`) and at the log of a staging.
   */
  size(path: string): number;
  /** Deletes the regular file `path`, never through a link. */
  removeFile(path: string): void;
  /**
   * Deletes the directory `path` with everything inside it, never through a link: a link or
   * another entry type anywhere inside makes it throw before anything is deleted.
   */
  removeDirectory(path: string): void;
  /**
   * Clears the directory `path` that `removeDirectory` refused (ADR-0034 §2): removes each entry
   * directly in it whose name ends in `.zip` or `.partial` and that is a regular file right before
   * its delete (`removeFile`), and leaves everything else, the folder included. Never follows an
   * entry and touches nothing outside the folder. Call it only for a folder the caller may
   * already delete: it never decides that itself.
   *
   * @throws if `path` is no directory reached without a link, or cannot be listed; nothing is
   *   removed then. A failure on one entry is returned instead (`ClearedDirectory.refused`).
   */
  clearDirectory(path: string): ClearedDirectory;
  /** Renames a file or directory within its folder; throws if anything sits at `to`. */
  rename(from: string, to: string): void;
  /** The size and last `maxLength` bytes (or all, if shorter) of the regular file `path`. */
  readEnd(path: string, maxLength: number): FileEnd;
  /** The size and first `maxLength` bytes (or all, if shorter) of the regular file `path`. */
  readStart(path: string, maxLength: number): FileStart;
}

/** What the cleanup needs. */
export interface LeftoverCleanupOptions {
  readonly files: LeftoverFiles;
  /** The clock, in ms UTC, for the `<ms>` of `data.damaged-<ms>/` and `kept-<ms>.zip`. */
  readonly now: () => number;
  /** Receives every error, for development logs. */
  readonly reportError: ReportCleanupError;
  /**
   * True once no copy before migrating can still be written in this runtime, so every
   * `snapshots/*.partial` is orphaned. The database start is the only writer of such a file. It
   * runs once per runtime (`startDatabaseOnce`) and again only in the retry of safe mode
   * (`retry-database-start.ts`), which empties the slot, starts and holds the new start in one
   * synchronous step under the data lock that the start cleanup holds too. So the app passes
   * `() => heldDatabase() !== undefined` (`live-database-slot.ts`). While it is false, the
   * cleanup leaves `snapshots/` alone.
   *
   * The start repair (`run-restore-recovery.ts`) fills the slot with a placeholder first, and its
   * database start can still write a copy after that. That is safe only because the repair holds the
   * data lock from before its first step until that start is done, so no cleanup runs in between.
   */
  readonly snapshotWritesSettled: () => boolean;
  /**
   * What this start opened next to (`StartedDatabase.toleratedMarkers`), read under the data lock. The
   * cleanup runs next to it and leaves it where it is. Missing or empty: every marker and
   * `data.previous/` stop it.
   */
  readonly toleratedMarkers?: readonly string[];
  /**
   * True if the database slot names a connection that could not be closed (`namesStrayConnection`), read
   * under the data lock: `restore-check.started` can then be the only name that makes a start after a
   * JavaScript reload ask the restart latch (ADR-0046 §5). The cleanup then keeps that file.
   * `runDataOperation` sets it from the slot itself. Missing: the file is deleted.
   */
  readonly connectionMayBeOpen?: boolean;
}

/** Receives an error of the cleanup; the cleanup reports nothing else. */
export type ReportCleanupError = (error: LeftoverCleanupFailedError) => void;

/**
 * How the cleanup ended.
 * - `done`: every leftover is gone (or kept under another name). A `snapshots/*.partial`
 *   that could not be removed was reported but does not count as failed. Neither does a
 *   `restore-recovery.started` that could not be removed (ADR-0046 §3), a manual-backup folder the
 *   cleanup could not delete or clear, nor a `*.partial` in one that it could neither delete nor give
 *   its final name (ADR-0034 §3, ADR-0054 addendum point 5), nor manual backups it could not list
 *   (addendum point 4): they are reported, and none of them blocks a backup or a restore. A
 *   `pending.zip` or
 *   `pending.zip.partial` that stays is only reported as well (ADR-0055 §4): a backup runs all the
 *   same, and a restore ends in R8 before it changes anything.
 * - `restore-blocked`: a rest of an earlier restore stays under a name the next restore needs:
 *   `restore-staging/`, `data.failed/`, `data.discard/`, `restore-check.started` or
 *   `restore-interrupted.noticed`, or a tolerated restore marker or `data.previous/`. Everything else is
 *   done. A backup uses none of these names and runs; a restore must not start (ADR-0012, addenda on
 *   #407 and #430).
 * - `restart-required`: a restore marker or `data.previous/` exists that is not tolerated, so nothing was
 *   touched; start-up recovery must finish that restore first, and the app asks the user to restart.
 * - `failed`: at least one step failed. Every other step still ran, unless the documents could not
 *   be listed or a rest of a restore may hold the only data: then nothing was touched. Nothing under
 *   `data/` was touched in any case. A backup or restore must not start (R0).
 */
export type LeftoverCleanupResult = 'done' | 'restore-blocked' | 'restart-required' | 'failed';

/** The step of the cleanup that failed, for development logs. */
export type LeftoverCleanupStep =
  | 'list-documents'
  | 'restore-staging'
  /** Looking whether the app used `restore-staging/`. Reported only: it then counts as used. */
  | 'restore-staging-check'
  | 'backup-work'
  | 'restore-check-started'
  /** Deleting the start repair's guard file (ADR-0046 §3). Reported only: never fails the cleanup. */
  | 'restore-recovery-guard'
  | 'partial'
  | 'snapshot-partial'
  /** Keeping `pending.zip` under another name, or listing its folder. Reported only. */
  | 'pending-zip'
  /** Keeping `pending.zip.partial`, reading its end, or deleting one cut short. Reported only. */
  | 'pending-zip-partial'
  | 'manual-backups'
  | 'manual-backup-check'
  | 'data-discard'
  /**
   * `data.failed/` is there. The cleanup never touches it: the start repair renames it. Without a
   * `data/` that the start would open, this fails the whole cleanup.
   */
  | 'data-failed'
  /** A tolerated `data.previous/` is there. The cleanup never touches it: the start repair renames it. */
  | 'data-previous'
  /** A tolerated restore marker is there. The cleanup never touches it: the start repair deletes it. */
  | 'restore-marker'
  /**
   * Deleting the start cleanup's guard file after a cleanup that ended `done` (`runDataOperation`,
   * ADR-0025 §5). Reported only: it never fails the cleanup or stops the operation.
   */
  | 'start-cleanup-guard'
  /**
   * Looking at the data folder before the cleanup of a restore, after a start that could not
   * (`restore-start.ts`, #390). Never a step of the cleanup itself: the restore is refused.
   */
  | 'data-folder-check';

/**
 * `restore-staging/` is there without a `data/` that the start would open, so it may hold the only data,
 * and the start-up recovery looks for it under this name (ADR-0055 §3). Nothing was deleted or renamed.
 * `message` holds no path.
 */
export class StagingWithoutDataError extends Error {
  override readonly name = 'StagingWithoutDataError';
  readonly code = 'stagingWithoutData';

  constructor() {
    super('a staged restore was found without usable data; nothing was deleted or renamed');
  }
}

/**
 * `data.discard/` is there without a `data/` that the start would open, so it may hold the only data, and
 * the start-up recovery needs it under this name (ADR-0055 §3). Nothing was deleted or renamed.
 * `message` holds no path.
 */
export class DiscardWithoutDataError extends Error {
  override readonly name = 'DiscardWithoutDataError';
  readonly code = 'discardWithoutData';

  constructor() {
    super('old data was found without usable data; nothing was deleted or renamed');
  }
}

/**
 * A `*.partial` in a manual-backup folder may be a finished backup, but its name does not end in
 * `.zip.partial`, so there is no final name to give it. It was not touched. `message` holds no path.
 */
export class PartialKeptError extends Error {
  override readonly name = 'PartialKeptError';
  readonly code = 'partialKept';

  constructor() {
    super('a partial file that may be a finished backup kept its name');
  }
}

/**
 * `data.failed/` is there: the start repair could not rename it (ADR-0012, addendum on #407), and tries
 * again at every start. Nothing was touched. `message` holds no path.
 */
export class FailedDataLeftError extends Error {
  override readonly name = 'FailedDataLeftError';
  readonly code = 'failedDataLeft';

  constructor() {
    super('the data of an undone restore is still under its first name; it was not touched');
  }
}

/**
 * `data.previous/` is there: the start repair could not set it aside next to a `data/` with a number
 * (ADR-0012, second addendum on #430), and tries again at every start. It was not touched. `message` holds
 * no path.
 */
export class PreviousDataLeftError extends Error {
  override readonly name = 'PreviousDataLeftError';
  readonly code = 'previousDataLeft';

  constructor() {
    super('the data from before a restore is still under its first name; it was not touched');
  }
}

/**
 * A restore marker that the start repair could not delete is there (ADR-0012, addendum on #430); the
 * repair tries again at every start. The marker was not touched. `message` holds no path.
 */
export class RestoreMarkerLeftError extends Error {
  override readonly name = 'RestoreMarkerLeftError';
  readonly code = 'restoreMarkerLeft';

  constructor() {
    super('the marker of an earlier restore is still there; it was not touched');
  }
}

/**
 * `restore-check.started` is there while a connection to `data/home.db` may be open
 * (`LeftoverCleanupOptions.connectionMayBeOpen`). It was not touched; a cleanup after a full restart
 * deletes it. `message` holds no path.
 */
export class NameForReloadKeptError extends Error {
  override readonly name = 'NameForReloadKeptError';
  readonly code = 'nameForReloadKept';

  constructor() {
    super('the name that leads to the restart latch was kept; a connection may be open');
  }
}

/**
 * A step of the leftover cleanup failed. `message` is fixed and holds no path; the original error
 * is the `cause`.
 */
export class LeftoverCleanupFailedError extends Error {
  override readonly name = 'LeftoverCleanupFailedError';
  readonly code = 'leftoverCleanupFailed';

  constructor(
    readonly step: LeftoverCleanupStep,
    cause: unknown,
  ) {
    super(`leftover cleanup step failed: ${step}`, { cause });
  }
}

/**
 * Whether `name` is the partial file of a copy before migrating: a name `parseSnapshotName`
 * accepts, plus `.partial` (home-core's `writeSnapshot` writes `<path>.partial`). Strict on
 * purpose, like the retention: no other file in `snapshots/` is ever deleted.
 */
export function isSnapshotPartialName(name: string): boolean {
  if (!name.endsWith(PARTIAL_SUFFIX)) return false;
  return parseSnapshotName(name.slice(0, -PARTIAL_SUFFIX.length)) !== null;
}

/**
 * Runs the leftover cleanup in the document directory. Never throws: each step that fails is
 * reported and the others go on, and the result is `failed`, or `restore-blocked` if only the next
 * restore needs what the step should have freed.
 *
 * Touches nothing and ends as `failed` if `restore-staging/`, `data.discard/` or `data.failed/` is or may
 * be there, and `data/` is not as the start would open it or cannot be read: that folder may then hold
 * the only data (#390, #393). Each is looked up by its path, since a listing could lack it. After a
 * restart the start-up recovery takes over (`restoreRecoveryNeed`), or the start ends as
 * `data-folder-unexpected` and everything stays.
 *
 * Renames `restore-staging/`, whatever is in it; only an empty one is deleted. The new name is
 * `data.damaged-<ms>-unused/` if `stagingWasNeverUsed`, else `data.damaged-<ms>/`. Then it removes
 * `restore-interrupted.noticed` (a single regular file only), `backup-work/`, `restore-check.started`
 * (kept if `connectionMayBeOpen`), `restore-recovery.started` (a single regular file only; a failure is
 * reported only), every `*.partial` file directly in the document directory, a
 * `backups/safety/pending.zip.partial` that is cut short, and the manual-backup folders that
 * `cleanManualBackups` lets go. If `snapshotWritesSettled`, every regular file in `snapshots/` that
 * `isSnapshotPartialName` accepts; a failure there is reported only (`snapshot-partial`). Finished
 * copies stay: their retention runs after a migration (`snapshot-retention.ts`), never here.
 *
 * Renames `data.discard/` to `data.damaged-<ms>/`, whatever `safety.zip` looks like, and what
 * `keepPendingZips` finds.
 */
export function runLeftoverCleanup(options: LeftoverCleanupOptions): LeftoverCleanupResult {
  const { files, reportError } = options;
  const documents = files.documentDirectory;
  let failed = false;
  const report: AttemptStep = (step, action) => {
    try {
      action();
      return true;
    } catch (error) {
      reportError(new LeftoverCleanupFailedError(step, error));
      return false;
    }
  };
  const attempt = (step: LeftoverCleanupStep, action: () => void): void => {
    if (!report(step, action)) failed = true;
  };
  let restoreBlocked = false;
  /** For what is in the way of a restore only. */
  const attemptForRestore = (step: LeftoverCleanupStep, action: () => void): void => {
    if (!report(step, action)) restoreBlocked = true;
  };

  let names: readonly string[] = [];
  attempt('list-documents', () => {
    names = files.list(documents);
  });
  if (failed) return 'failed';
  if (isStoppedByRestoreMarker(names, options.toleratedMarkers)) return 'restart-required';

  const inDocuments = (name: string): string => joinPath(documents, name);
  /** Renames `name` to a free `data.damaged-<ms>/`, with `suffix` at its end. */
  const setAside = (name: string, suffix = ''): void => {
    const target = freeName(names, options.now(), (ms) => `${DATA_DAMAGED_PREFIX}${ms}${suffix}`);
    // Taken even if the rename fails: it can have landed all the same.
    names = [...names, target];
    files.rename(inDocuments(name), inDocuments(target));
  };
  const isThere = (name: string): boolean => files.kind(inDocuments(name)) !== 'missing';
  /** Fails `step` if `name` may be there and `data/` is not as the start would open it. */
  const protect = (step: LeftoverCleanupStep, name: string, refusal: () => Error): void =>
    attempt(step, () => {
      if (!mayBeThere(files, inDocuments(name))) return;
      const layout = databaseLayout(documents);
      if (!mayOpenDataFolder(files, layout, options.toleratedMarkers)) throw refusal();
    });
  // Before every other step: they would delete older backups and rename `pending.zip`.
  protect('restore-staging', RESTORE_STAGING_FOLDER, () => new StagingWithoutDataError());
  protect('data-discard', DATA_DISCARD_FOLDER, () => new DiscardWithoutDataError());
  protect('data-failed', DATA_FAILED_FOLDER, () => new FailedDataLeftError());
  if (failed) return 'failed';
  attemptForRestore('restore-staging', () => {
    if (isThere(RESTORE_STAGING_FOLDER)) {
      const staging = inDocuments(RESTORE_STAGING_FOLDER);
      // R2 writes `home.db` first, so an empty one is a restore that had just begun.
      if (isEmptyFolder(files, staging)) {
        files.removeDirectory(staging);
      } else {
        let neverUsed = false;
        report('restore-staging-check', () => {
          neverUsed = stagingWasNeverUsed(files, staging);
        });
        setAside(RESTORE_STAGING_FOLDER, neverUsed ? UNUSED_STAGING_SUFFIX : '');
      }
    }
    // Only once `restore-staging/` is gone (or was never there): a later interrupted restore then
    // gets its own notice (ADR-0025 §4). A failure above keeps the file, so the notice about the
    // staging that is still there does not repeat.
    removeSingleFile(files, inDocuments(RESTORE_INTERRUPTED_NOTICED_FILE));
  });
  attempt('backup-work', () => removeEntry(files, inDocuments(BACKUP_WORK_FOLDER)));
  attemptForRestore('restore-check-started', () => {
    // Also looked up, since the delete below goes by the path: the list could lack the name.
    if (
      options.connectionMayBeOpen === true &&
      (names.includes(RESTORE_CHECK_STARTED) || isThere(RESTORE_CHECK_STARTED))
    ) {
      throw new NameForReloadKeptError();
    }
    removeEntry(files, inDocuments(RESTORE_CHECK_STARTED));
  });
  // `report`, not `attempt`: this file blocks no backup or restore (ADR-0046 §3).
  report('restore-recovery-guard', () =>
    removeSingleFile(files, inDocuments(RESTORE_RECOVERY_GUARD_FILE)),
  );
  for (const name of names.filter(isPartial)) {
    attempt('partial', () => removePartialFile(files, inDocuments(name)));
  }

  const backups = inDocuments(BACKUPS_FOLDER);
  const safety = joinPath(backups, SAFETY_BACKUPS_FOLDER);
  attemptForRestore('data-discard', () => {
    if (isThere(DATA_DISCARD_FOLDER)) setAside(DATA_DISCARD_FOLDER);
  });
  attemptForRestore('data-failed', () => {
    if (isThere(DATA_FAILED_FOLDER)) throw new FailedDataLeftError();
  });
  attemptForRestore('data-previous', () => {
    if (names.includes(DATA_PREVIOUS_FOLDER)) throw new PreviousDataLeftError();
  });
  attemptForRestore('restore-marker', () => {
    if (names.some((name) => RESTORE_MARKERS.includes(name))) throw new RestoreMarkerLeftError();
  });
  keepPendingZips({ files, safety, now: options.now, report });
  // `report`, not `attempt`: a new backup gets a folder of its own (ADR-0054, addendum point 4).
  report('manual-backups', () =>
    cleanManualBackups(files, joinPath(backups, MANUAL_BACKUPS_FOLDER), reportError),
  );
  if (options.snapshotWritesSettled()) {
    cleanSnapshotPartials(files, inDocuments(SNAPSHOTS_FOLDER), report);
  }

  if (failed) return 'failed';
  return restoreBlocked ? 'restore-blocked' : 'done';
}

/** Whether anything may be at `path`: also a link, or an entry that cannot be looked up. */
function mayBeThere(files: LeftoverFiles, path: string): boolean {
  try {
    return files.kind(path) !== 'missing';
  } catch {
    // If `data/` is fine, the step that handles this name looks again and reports the error. If not, the
    // cleanup ends before that step and reports why it stopped, but not this error.
    return true;
  }
}

/**
 * Whether `path` is a folder that surely has nothing in it. One that cannot be listed is not: it is
 * set aside like any other, which is safe without knowing its content.
 *
 * @throws whatever `kind` throws, such as for a link.
 */
function isEmptyFolder(files: LeftoverFiles, path: string): boolean {
  if (files.kind(path) !== 'directory') return false;
  try {
    return files.list(path).length === 0;
  } catch {
    return false;
  }
}

/**
 * Whether the app surely never used `staging` as its data (ADR-0053, addendum). It decides only the
 * name of the folder, never whether it is kept.
 *
 * A restore syncs its number into `home.db` before the app gets the data (ADR-0055 §1), so entries of
 * the user are in a log or next to a number. True only without both: `home.db-wal` is missing or
 * empty, and `home.db` has a header as R2 or a later step of a restore leaves it, which has no number
 * (`isUnusedStagingHeader`), or is empty without a `files/` next to it. R2 writes `home.db` whole
 * before it creates `files/`, so only then R2 had just begun. Everything else may have been used, also
 * a `home.db` that is missing or cut short.
 *
 * Up to the end of R7 a restore leaves no log with content here, wherever it ends: `checkStagedBackup`
 * writes without one (ADR-0053, addendum of #421). Only a restore without existing data writes on: the
 * connection of its check uses WAL, so if the app ends while the number is written, the number can be in the
 * log only (ADR-0057 §2). The folder then counts as possibly used, although it was not: the safe direction.
 *
 * The start repair has the same rule over its own adapters (`stagingWasNeverUsed` in
 * `restore-recovery.ts`). `restore-recovery-without-data.test.ts` runs both against the same cases.
 *
 * @throws whatever `files` throws; the folder then counts as used.
 */
function stagingWasNeverUsed(files: LeftoverFiles, staging: string): boolean {
  const log = joinPath(staging, `${DATABASE_FILE}-wal`);
  if (files.kind(log) !== 'missing' && files.size(log) > 0) return false;
  const database = joinPath(staging, DATABASE_FILE);
  if (files.kind(database) !== 'file') return false;
  const { size, start } = files.readStart(database, SQLITE_HEADER_BYTES);
  if (size === 0) return files.kind(joinPath(staging, STORED_FILES_FOLDER)) === 'missing';
  return isUnusedStagingHeader(start);
}

/** Deletes whatever sits at `path`, if anything. */
function removeEntry(files: LeftoverFiles, path: string): void {
  const kind = files.kind(path);
  if (kind === 'file') files.removeFile(path);
  if (kind === 'directory') files.removeDirectory(path);
}

/**
 * Deletes `path` if it is a regular file: for the names that are only ever single files
 * (`restore-interrupted.noticed`, `restore-recovery.started`, and `start-cleanup.started` in
 * `start-cleanup-guard.ts`; ADR-0025 §5, ADR-0046 §3). A folder there is refused, and a link or
 * another entry type is refused by `kind` (#175), so neither is deleted or followed. Nothing at
 * `path` is fine.
 *
 * @throws {EntryNotAFileError} if a folder sits at `path`.
 * @throws whatever `files` throws, before or instead of the delete.
 */
export function removeSingleFile(files: LeftoverFiles, path: string): void {
  const kind = files.kind(path);
  if (kind === 'missing') return;
  if (kind !== 'file') throw new EntryNotAFileError();
  files.removeFile(path);
}

function isPartial(name: string): boolean {
  return name.endsWith(PARTIAL_SUFFIX);
}

/** Deletes `path` if it is a regular file: partial outputs are files, never folders. */
function removePartialFile(files: LeftoverFiles, path: string): void {
  if (files.kind(path) === 'file') files.removeFile(path);
}

/** Runs one step; reports its error and returns false if it throws. */
type AttemptStep = (step: LeftoverCleanupStep, action: () => void) => boolean;

/**
 * Deletes every regular file directly in `snapshots` that `isSnapshotPartialName` accepts. Each
 * failure, of the listing or of one deletion, goes to `report`; the other files are still tried.
 */
function cleanSnapshotPartials(files: LeftoverFiles, snapshots: string, report: AttemptStep): void {
  let names: readonly string[] = [];
  // A failed listing leaves `names` empty, so nothing is deleted.
  report('snapshot-partial', () => {
    if (files.kind(snapshots) === 'directory') names = files.list(snapshots);
  });
  for (const name of names.filter(isSnapshotPartialName)) {
    report('snapshot-partial', () => removePartialFile(files, joinPath(snapshots, name)));
  }
}

/**
 * The first of `nameFor(ms)`, `nameFor(ms + 1)` and so on that is not in `taken`. A clock before 1970
 * counts from 0: the lists of what was set aside know no name with a negative number (#656).
 */
function freeName(taken: readonly string[], ms: number, nameFor: (ms: number) => string): string {
  let free = Math.max(0, ms);
  while (taken.includes(nameFor(free))) free += 1;
  return nameFor(free);
}

/** What `keepPendingZips` works with. */
interface PendingZipsOptions {
  readonly files: LeftoverFiles;
  /** `backups/safety/`. */
  readonly safety: string;
  readonly now: () => number;
  readonly report: AttemptStep;
}

/**
 * Frees the two names R8 of a restore writes to (ADR-0055 §4), and leaves every other entry of
 * `backups/safety/` alone:
 *
 * - `pending.zip.partial` can be a finished backup whose rename in B8 a power loss undid. It is
 *   deleted only if its end was read and is cut short: nothing can be restored from it. Else it is
 *   kept like `pending.zip`.
 * - `pending.zip` is renamed to `kept-<ms>.zip` with the next free number. It is not opened, checked
 *   or compared: it may be the last backup of the old data.
 *
 * Every failure is only reported; the entry then stays.
 */
function keepPendingZips({ files, safety, now, report }: PendingZipsOptions): void {
  let names: readonly string[] = [];
  // A failed listing leaves `names` empty, so nothing is touched.
  report('pending-zip', () => {
    if (files.kind(safety) === 'directory') names = files.list(safety);
  });
  const keep = (name: string): void => {
    const keptAs = freeName(names, now(), (ms) => `${KEPT_ZIP_PREFIX}${ms}${ZIP_SUFFIX}`);
    files.rename(joinPath(safety, name), joinPath(safety, keptAs));
    names = [...names, keptAs];
  };
  const partial = `${PENDING_ZIP}${PARTIAL_SUFFIX}`;
  if (names.includes(partial)) {
    report('pending-zip-partial', () => {
      const path = joinPath(safety, partial);
      if (isCutShort(files, path, report)) files.removeFile(path);
      else keep(partial);
    });
  }
  if (names.includes(PENDING_ZIP)) report('pending-zip', () => keep(PENDING_ZIP));
}

/**
 * Whether `path` is a regular file whose end was read and is no intact end of a ZIP. A failed read
 * is reported and proves nothing, so the answer is false.
 *
 * @throws whatever `kind` throws, such as for a link.
 */
function isCutShort(files: LeftoverFiles, path: string, report: AttemptStep): boolean {
  if (files.kind(path) !== 'file') return false;
  let cutShort = false;
  report('pending-zip-partial', () => {
    const { size, tail } = files.readEnd(path, END_RECORDS_MAX_LENGTH);
    cutShort = !hasIntactEndRecord(tail, size);
  });
  return cutShort;
}

/**
 * First settles the `*.partial` files of every `<ms>` folder (`settlePartial`, ADR-0054 addendum
 * point 5). Then keeps the folders of `keptManualBackupFolders` and deletes every other judged one
 * (ADR-0034 §3, ADR-0054 addendum point 2). It never deletes a folder with a `*.zip` or a `*.partial`
 * that may be restorable, whatever its markers and its age. Only two sorts of folder go: one with
 * neither a `*.zip` nor such a `*.partial`, such as an interrupted attempt, and one whose ZIPs are all
 * cut short, if an intact backup of its kind (marked or unmarked) is newer. Unjudged and protected
 * ones (`keep.mark`, ADR-0048 §2) stay.
 *
 * An older backup that B8 failed to delete stays until the next manual backup.
 *
 * Entries whose name is no `<ms>`, `<ms>` entries whose kind cannot be checked, and folders that cannot
 * be listed are not judged and stay (ADR-0054, addendum point 4). They push nothing out of a kept set,
 * so a failed listing only makes this keep more. Every folder is listed before the first `*.partial`
 * is touched, and listed and read again before the first folder is deleted.
 *
 * A folder outside the kept sets is deleted, or cleared on a refusal, by the rule B8 shares
 * (`removeOrClearFolder`, ADR-0034 §2).
 *
 * Each `*.partial` and, after the judgement, each folder is handled on its own (ADR-0034 §3): a
 * failure is reported under `manual-backups` and the loop goes on, and none of them fails the step. A
 * folder that stays costs only storage, never a backup: each new backup gets a folder of its own
 * `<ms>`.
 *
 * @throws whatever checking or listing `manual` throws; no folder is deleted then.
 */
function cleanManualBackups(
  files: LeftoverFiles,
  manual: string,
  reportError: ReportCleanupError,
): void {
  const report: ReportFolderError = (error) =>
    reportError(new LeftoverCleanupFailedError('manual-backups', error));
  // What is skipped is not reported here: the judgement below skips and reports it. If it can list the
  // folder after all, a `*.partial` that may be a finished backup keeps it for the next cleanup.
  const partials = listManualBackupFolders(files, manual, () => undefined).flatMap(({ path }) => {
    try {
      const names = files.list(path);
      return names.filter(isPartial).map((name) => joinPath(path, name));
    } catch {
      return [];
    }
  });
  for (const path of partials) settlePartial(files, path, report);

  const folders = judgeManualBackupFolders({
    files,
    manualFolder: manual,
    reportReadError: (error) =>
      reportError(new LeftoverCleanupFailedError('manual-backup-check', error)),
  });
  const keptPaths = new Set(keptManualBackupFolders(folders).kept.map((folder) => folder.path));
  for (const folder of folders) {
    // Every failure is already reported, and none fails the step, so the outcome is not needed.
    if (!keptPaths.has(folder.path)) removeOrClearFolder(files, folder.path, report);
  }
}

/** Reports one failure inside one manual-backup folder; the cleanup goes on. */
type ReportFolderError = (error: unknown) => void;

/**
 * Settles one `*.partial` in a manual-backup folder (ADR-0054, addendum point 5). It can be a finished
 * backup: a power loss can undo B8's rename, or the app can have ended during the read-back.
 *
 * - Provably cut short: deleted. Nothing can be restored from it.
 * - Else `<name>.zip.partial` is renamed to `<name>.zip` if that name is free (`rename` never replaces
 *   an entry). If a power loss undoes that, the next cleanup does it again.
 * - Else, or if anything fails, it stays and is reported, and the judgement keeps its folder.
 *
 * A link under such a name is reported, never followed and left in place. A folder stays: partial
 * outputs are files. Neither keeps its folder.
 */
function settlePartial(files: LeftoverFiles, path: string, report: ReportFolderError): void {
  try {
    if (files.kind(path) !== 'file') return;
    if (isProvablyCutShort(files, path, report)) {
      files.removeFile(path);
      return;
    }
    const finalPath = path.slice(0, -PARTIAL_SUFFIX.length);
    if (!finalPath.endsWith(ZIP_SUFFIX)) throw new PartialKeptError();
    files.rename(path, finalPath);
  } catch (error) {
    report(error);
  }
}
