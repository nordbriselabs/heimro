/**
 * The leftover cleanup of ADR-0012 section 5, run by the normal start, before a backup (B1) and
 * before a restore (R0). It removes what an interrupted backup or restore left behind, so no
 * leftover blocks the next run: renames and `VACUUM INTO` never overwrite.
 *
 * It never runs with a restore marker, and it never touches `data/`: every path it names is a
 * fixed name next to `data/` or below `backups/`. `data.discard/` (the old data after a passed
 * restore) is deleted only if `data/` is in place and `safety.zip` still ends intact; otherwise
 * it is kept as `data.damaged-<ms>/`, since a power loss may have cut the safety backup short.
 * Likewise a manual backup counts as finished only if its ZIP's end record is intact (founder
 * decision on PR #172): without `fsync`, a power loss right after B8's rename can cut it short.
 *
 * It also removes the `snapshots/<copy name>.partial` a crash during the `VACUUM INTO` of a copy
 * before migrating leaves behind (#173): home-core removes such a file only when the same path is
 * tried again, which never happens, since the name holds the `<ms>`. That step only reports its
 * errors and never fails the cleanup: a leftover in `snapshots/` blocks no backup or restore.
 */
import { END_RECORDS_MAX_LENGTH, hasIntactEndRecord } from '@nordbrise/home-core';

import { RESTORE_MARKERS, SWAP_FOLDERS, type EntryKind } from '../database/data-folder';
import { DATA_FOLDER, joinPath, parseSnapshotName, SNAPSHOTS_FOLDER } from '../database/paths';
import {
  BACKUP_WORK_FOLDER,
  BACKUPS_FOLDER,
  DATA_DAMAGED_PREFIX,
  DATA_DISCARD_FOLDER,
  MANUAL_BACKUPS_FOLDER,
  PARTIAL_SUFFIX,
  PENDING_ZIP,
  RESTORE_CHECK_STARTED,
  RESTORE_INTERRUPTED_NOTICED_FILE,
  RESTORE_RECOVERY_GUARD_FILE,
  RESTORE_STAGING_FOLDER,
  SAFETY_BACKUPS_FOLDER,
  SAFETY_ZIP,
} from './backup-layout';
import { EntryNotAFileError } from './entry-errors';
import { removeOrClearFolder } from './manual-backup-folder-removal';
import { judgeManualBackupFolders, keptManualBackupFolders } from './manual-backup-folders';

/** Moved to `entry-errors.ts`; re-exported so existing imports keep working. */
export { EntryNotAFileError };

/** The size of a file and its last bytes. */
export interface FileEnd {
  /** Size of the file in bytes. */
  readonly size: number;
  /** The last `min(size, maxLength)` bytes. */
  readonly tail: Uint8Array;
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
   * The size in bytes of the file `path` itself; throws for anything else. For the look at `data/`
   * before a restore (`dataFolderIsInPlace`).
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
}

/** What the cleanup needs. */
export interface LeftoverCleanupOptions {
  readonly files: LeftoverFiles;
  /** The clock, in ms UTC, for the `<ms>` of `data.damaged-<ms>/`. */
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
   * The start repair (`run-restore-recovery.ts`) fills the slot with a placeholder first, and R12
   * can still write a copy after that. That is safe only because the repair holds the data lock
   * from before its first step until its database start is done, so no cleanup runs in between.
   */
  readonly snapshotWritesSettled: () => boolean;
}

/** Receives an error of the cleanup; the cleanup reports nothing else. */
export type ReportCleanupError = (error: LeftoverCleanupFailedError) => void;

/**
 * How the cleanup ended.
 * - `done`: every leftover is gone (or kept as `data.damaged-<ms>/`). A `snapshots/*.partial`
 *   that could not be removed was reported but does not count as failed. Neither does a
 *   `restore-recovery.started` that could not be removed (ADR-0046 §3), a manual-backup folder the
 *   cleanup could not delete or clear, nor a `*.partial` in a kept one (ADR-0034 §3): they are
 *   reported, and none of them blocks a backup or a restore.
 * - `restart-required`: a restore marker exists, so nothing was touched; start-up recovery must
 *   finish that restore first, and the app asks the user to restart.
 * - `failed`: at least one step failed. Every other step still ran, unless the documents could not
 *   be listed or `restore-staging/` may hold the only data: then nothing was touched. Nothing under
 *   `data/` was touched in any case. A backup or restore must not start (R0).
 */
export type LeftoverCleanupResult = 'done' | 'restart-required' | 'failed';

/** The step of the cleanup that failed, for development logs. */
export type LeftoverCleanupStep =
  | 'list-documents'
  | 'restore-staging'
  | 'backup-work'
  | 'restore-check-started'
  /** Deleting the start repair's guard file (ADR-0046 §3). Reported only: never fails the cleanup. */
  | 'restore-recovery-guard'
  | 'partial'
  | 'snapshot-partial'
  | 'pending-zip'
  | 'manual-backups'
  | 'manual-backup-check'
  | 'data-discard'
  | 'safety-zip-check'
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
 * `restore-staging/` is there without a `data/` folder, so it may hold the only data. Nothing was
 * deleted. `message` holds no path.
 */
export class StagingWithoutDataError extends Error {
  override readonly name = 'StagingWithoutDataError';
  readonly code = 'stagingWithoutData';

  constructor() {
    super('a staged restore was found without the data folder; nothing was deleted');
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
 * reported and the others go on, and the result is `failed`.
 *
 * Touches nothing and ends as `failed` (step `restore-staging`) if `restore-staging/` is there but
 * `data/` is no folder or its kind cannot be read: the staging may then hold the only data (#390).
 * After a restart the start-up recovery takes over (`restoreRecoveryNeed`).
 *
 * Removes `restore-staging/` and then `restore-interrupted.noticed` (a single regular file only),
 * `backup-work/`, `restore-check.started`, `restore-recovery.started` (a single regular file only;
 * a failure is reported only), every `*.partial` file directly in the document directory and in
 * `backups/safety/`, `backups/safety/pending.zip`, and the manual-backup folders that
 * `cleanManualBackups` lets go. If `snapshotWritesSettled`, every regular file in `snapshots/` that
 * `isSnapshotPartialName` accepts; a failure there is reported only (`snapshot-partial`). Finished copies stay: their retention runs after a
 * migration (`snapshot-retention.ts`), never here. Then `data.discard/`: deleted
 * if `data/` is a directory, neither `data.previous/` nor `data.failed/` exists and the end
 * record of `safety.zip` is intact; otherwise renamed to `data.damaged-<ms>/`. A failed check
 * counts as not intact.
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

  let names: readonly string[] = [];
  attempt('list-documents', () => {
    names = files.list(documents);
  });
  if (failed) return 'failed';
  if (names.some((name) => RESTORE_MARKERS.includes(name))) return 'restart-required';

  const inDocuments = (name: string): string => joinPath(documents, name);
  // Before every other step: they would delete older backups and `pending.zip` too.
  attempt('restore-staging', () => {
    if (!names.includes(RESTORE_STAGING_FOLDER)) return;
    if (files.kind(inDocuments(DATA_FOLDER)) !== 'directory') throw new StagingWithoutDataError();
  });
  if (failed) return 'failed';
  attempt('restore-staging', () => {
    removeEntry(files, inDocuments(RESTORE_STAGING_FOLDER));
    // Only once `restore-staging/` is gone (or was never there): a later interrupted restore then
    // gets its own notice (ADR-0025 §4). A failed delete above keeps the file, so the notice
    // about the staging that is still there does not repeat.
    removeSingleFile(files, inDocuments(RESTORE_INTERRUPTED_NOTICED_FILE));
  });
  attempt('backup-work', () => removeEntry(files, inDocuments(BACKUP_WORK_FOLDER)));
  attempt('restore-check-started', () => removeEntry(files, inDocuments(RESTORE_CHECK_STARTED)));
  // `report`, not `attempt`: this file blocks no backup or restore (ADR-0046 §3).
  report('restore-recovery-guard', () =>
    removeSingleFile(files, inDocuments(RESTORE_RECOVERY_GUARD_FILE)),
  );
  for (const name of names.filter(isPartial)) {
    attempt('partial', () => removePartialFile(files, inDocuments(name)));
  }

  const backups = inDocuments(BACKUPS_FOLDER);
  const safety = joinPath(backups, SAFETY_BACKUPS_FOLDER);
  attempt('pending-zip', () => removeEntry(files, joinPath(safety, PENDING_ZIP)));
  attempt('partial', () => removePartialFiles(files, safety));
  attempt('manual-backups', () =>
    cleanManualBackups(files, joinPath(backups, MANUAL_BACKUPS_FOLDER), reportError),
  );
  if (options.snapshotWritesSettled()) {
    cleanSnapshotPartials(files, inDocuments(SNAPSHOTS_FOLDER), report);
  }

  attempt('data-discard', () => {
    const discard = inDocuments(DATA_DISCARD_FOLDER);
    if (files.kind(discard) === 'missing') return;
    const safetyZip = joinPath(safety, SAFETY_ZIP);
    if (
      liveDataIsInPlace(files, documents) &&
      zipIsIntact({ files, path: safetyZip, step: 'safety-zip-check', reportError })
    ) {
      removeEntry(files, discard);
    } else {
      files.rename(discard, inDocuments(`${DATA_DAMAGED_PREFIX}${options.now()}`));
    }
  });

  return failed ? 'failed' : 'done';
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
 * another entry type is refused by `kind` (#175), so neither is deleted or followed. Nothing at `path` is fine.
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

/** Deletes every `*.partial` file directly in `directory`, if it exists. */
function removePartialFiles(files: LeftoverFiles, directory: string): void {
  if (files.kind(directory) !== 'directory') return;
  for (const name of files.list(directory).filter(isPartial)) {
    removePartialFile(files, joinPath(directory, name));
  }
}

/**
 * Keeps the folders of `keptManualBackupFolders` (ADR-0034 §3) and deletes every other judged
 * `<ms>` folder: the newest marked and the newest unmarked backup by the rule of today
 * (`keepNewest`, each applied to its kind), every unjudged folder, and every protected one
 * (`keep.mark`, ADR-0048 §2). Every kept folder loses its `*.partial` files; the `*.zip` files of
 * an unjudged folder stay. Without any marker, all folders are unmarked and the cleanup keeps
 * exactly what it kept before ADR-0034.
 *
 * Entries whose name is no `<ms>`, and `<ms>` entries whose kind cannot be checked, are not
 * judged and stay. Every folder is listed and read before anything is deleted, so a failed
 * listing deletes nothing and can never make an older backup look like the newest one.
 *
 * A folder outside the kept sets is deleted, or cleared on a refusal, by the rule B8 shares
 * (`removeOrClearFolder`, ADR-0034 §2).
 *
 * After the judgement, each folder is handled on its own (ADR-0034 §3): a failure on one folder
 * or one `*.partial` is reported under `manual-backups` and the loop goes on, and none of them
 * fails the step. A folder that stays costs only storage, never a backup: each new backup gets a
 * folder of its own `<ms>`.
 *
 * @throws whatever the judgement throws (`judgeManualBackupFolders`); nothing is deleted then.
 */
function cleanManualBackups(
  files: LeftoverFiles,
  manual: string,
  reportError: ReportCleanupError,
): void {
  const folders = judgeManualBackupFolders({
    files,
    manualFolder: manual,
    reportReadError: (error) =>
      reportError(new LeftoverCleanupFailedError('manual-backup-check', error)),
  });
  const keptPaths = new Set(keptManualBackupFolders(folders).kept.map((folder) => folder.path));
  const report: ReportFolderError = (error) =>
    reportError(new LeftoverCleanupFailedError('manual-backups', error));
  for (const folder of folders) {
    if (keptPaths.has(folder.path)) {
      removeKeptPartialFiles(files, folder.path, report);
    } else {
      // Every failure is already reported, and none fails the step, so the outcome is not needed.
      removeOrClearFolder(files, folder.path, report);
    }
  }
}

/** Reports one failure inside one manual-backup folder; the cleanup goes on. */
type ReportFolderError = (error: unknown) => void;

/**
 * Deletes every regular `*.partial` file directly in the kept folder `folder`, entry by entry
 * (ADR-0034 §3 "`*.partial` files in kept folders"). A failed listing, and each `*.partial` whose
 * `kind` or `removeFile` throws (a link, another entry type, a failing `lstat`), is reported and
 * left in place; `kind` and `removeFile` never follow a link. A folder named `*.partial` stays,
 * as before: partial outputs are files.
 */
function removeKeptPartialFiles(
  files: LeftoverFiles,
  folder: string,
  report: ReportFolderError,
): void {
  let names: readonly string[];
  try {
    names = files.list(folder);
  } catch (error) {
    report(error);
    return;
  }
  for (const name of names.filter(isPartial)) {
    try {
      removePartialFile(files, joinPath(folder, name));
    } catch (error) {
      report(error);
    }
  }
}

/**
 * Whether `data/` is a directory and neither `data.previous/` nor `data.failed/` sits next to it.
 * Only then is `data.discard/` surely the old data of a passed restore and not the last copy.
 */
function liveDataIsInPlace(files: LeftoverFiles, documents: string): boolean {
  if (files.kind(joinPath(documents, DATA_FOLDER)) !== 'directory') return false;
  return SWAP_FOLDERS.every((name) => files.kind(joinPath(documents, name)) === 'missing');
}

/** What `zipIsIntact` checks, and the step it reports a failed read under. */
interface ZipCheck {
  readonly files: LeftoverFiles;
  readonly path: string;
  readonly step: LeftoverCleanupStep;
  readonly reportError: ReportCleanupError;
}

/**
 * Whether `path` is a regular file whose end record is intact. A failed read is reported and
 * counts as not intact, so whatever depends on the ZIP is kept rather than deleted.
 */
function zipIsIntact({ files, path, step, reportError }: ZipCheck): boolean {
  try {
    if (files.kind(path) !== 'file') return false;
    const { size, tail } = files.readEnd(path, END_RECORDS_MAX_LENGTH);
    return hasIntactEndRecord(tail, size);
  } catch (error) {
    reportError(new LeftoverCleanupFailedError(step, error));
    return false;
  }
}
