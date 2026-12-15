/**
 * R11–R12 of a restore (ADR-0012 §4): swap the staged data into place, check it, and then either
 * finish the pass (P1–P3) or roll back to the old data. Runs after the commit point (R9, the
 * marker `restore.json` is written) and R10 (the live connection is closed), under the data lock.
 *
 * `swapRestoredData` runs the steps as a fixed step sequence, each only after the one before
 * passed:
 *
 * 1. **R11** confirm that the marker is in place and that P1's target (`data.discard/` or
 *    `data.damaged-<created_at>/`) does not exist, so P1 cannot fail on it after the swap – for
 *    `safety: 'zip'` also `data.damaged-<created_at>/`, the target of P2 (b) (ADR-0029 §2); then
 *    rename `data/` → `data.previous/`, then `restore-staging/` → `data/`.
 * 2. **R12** create `restore-check.started` (if it exists already, the previous check crashed and
 *    the check fails); `data/home.db` must be a regular file; open it through the injected
 *    `RestoredDatabase` (a new connection through ADR-0011 points 5 and 4); `quick_check` must be
 *    `ok`; every `files` entry of the marker must be a regular file with its size. Any error in
 *    this check is a failure of the check.
 * 3. **Pass** – (P1) rename `data.previous/` → `data.discard/`, or after the folder fallback
 *    → `data.damaged-<created_at>/`; (P2) (a) if `pending.zip` exists, delete `safety.zip` and
 *    rename `pending.zip` → `safety.zip`; (b) otherwise, if `data.discard/` exists, rename it to
 *    `data.damaged-<created_at>/`, so the old data is never left for the cleanup without a safety
 *    backup of it (ADR-0029 §1); (c) otherwise nothing; (P3) delete the marker, then
 *    `restore-check.started`. R12's connection becomes the app's one handle.
 * 4. **Fail** – rename the marker to `restore-rollback.json`; close the connection; rename
 *    `data/` → `data.failed/`, then `data.previous/` → `data/`; delete `data.failed/`,
 *    `pending.zip` and `restore-check.started`, then the marker.
 *
 * **Crash safety.** Every file operation is one rename or one delete, and each leaves a state that
 * a row of the start-up table (ADR-0012 §5) finishes: complete old data in `data/` or
 * `data.previous/` until P1, and complete restored data in `restore-staging/` or `data/` from R9
 * until the rollback moves it aside. The marker is never rewritten, only renamed once (fail) or
 * deleted after everything it guards (pass and fail), so a crash never leaves a state the table
 * does not know. `restore-check.started` makes a check that crashed fail at the next start, so it
 * rolls back instead of looping.
 *
 * **When a step fails at runtime.** After R9 there is no cancel. A failed rename or delete of
 * R11, the pass or the rollback ends with `restart-required`: the app asks the user to close it
 * completely, and start-up recovery continues from the state the step left (ADR-0012 §5; the
 * restart triggers of issue #59). A failed P1 leaves the R12 row with `restore-check.started`,
 * so that start rolls back: "without rollback once its first rename has succeeded", and P1's had
 * not. P3 includes deleting `restore-check.started` after the marker, so a failure there asks
 * for a restart as well (the founder's rule in #59: a pass step fails at runtime), although the
 * state is then a normal start whose leftover cleanup deletes it. Before `restart-required` is
 * returned, an open R12 connection is closed, so nothing writes into data whose fate start-up
 * recovery decides.
 *
 * A failed step of R11 is a fourth restart trigger besides the three that issue #59 lists: the
 * restart text and UI of #59 (step 7) must cover it too.
 *
 * **Links.** Every decision comes from the injected `FileStat` (ADR-0015): an entry is renamed or
 * deleted only if `lstat` shows the expected type and `realpath` shows it at exactly the path it
 * is named by below `realpath(<document>)`, and a rename only if nothing sits at its target. A
 * link or another entry type fails the step; nothing is renamed, deleted or created through it.
 * The `RestoreSwapFiles` adapter confirms that again right before it acts.
 *
 * **Logs.** Only `name`, `code` and `step` through `report`; never a `cause`, a `message`, a path
 * or a file name (ADR-0012 §11, ADR-0025 §6).
 */
import { DATA_FOLDER, DATABASE_FILE, joinPath } from '../database/paths';
import type { FileStat } from '../files/file-stat';
import {
  BACKUPS_FOLDER,
  DATA_DAMAGED_PREFIX,
  DATA_DISCARD_FOLDER,
  DATA_FAILED_FOLDER,
  DATA_PREVIOUS_FOLDER,
  PENDING_ZIP,
  RESTORE_CHECK_STARTED,
  RESTORE_MARKER_FILE,
  RESTORE_ROLLBACK_MARKER_FILE,
  RESTORE_STAGING_FOLDER,
  SAFETY_BACKUPS_FOLDER,
  SAFETY_ZIP,
} from './backup-layout';
import type { ReportBackup } from './backup-service';
import type { RestoreMarker, RestoreMarkerFile } from './restore-marker';
import { STORED_FILES_FOLDER } from './snapshot-files';

/**
 * Adapter: the file operations of the swap. Paths are plain absolute paths in the document
 * directory. Unlike the leftover cleanup's `LeftoverFiles`, `rename` may name `data/`. Each call
 * throws if it fails, and none acts through a link.
 */
export interface RestoreSwapFiles {
  /** The app's document directory, a plain absolute path without trailing `/`. */
  readonly documentDirectory: string;
  /** File facts without following links (ADR-0015); the swap decides with them. */
  readonly fileStat: FileStat;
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

/**
 * Port: the restored `data/home.db`, as R12 opens and checks it. On the device over expo-sqlite;
 * `Connection` is the app's database handle.
 */
export interface RestoredDatabase<Connection> {
  /**
   * Opens `data/home.db` with `useNewConnection: true` through ADR-0011 points 5 and 4, so no
   * cached handle on the old file can answer. Throws if it fails, and then leaves nothing open.
   */
  open(): Promise<Connection>;
  /** Runs `PRAGMA quick_check`; true only if it returns the single row `ok`. */
  quickCheck(connection: Connection): Promise<boolean>;
  /**
   * Closes `connection` and confirms it as R10 does (`isInTransactionSync()` must throw
   * afterwards); throws if it could not be shown closed.
   */
  close(connection: Connection): void;
}

/** What `swapRestoredData` needs. */
export interface SwapRestoredDataOptions<Connection> {
  readonly files: RestoreSwapFiles;
  readonly database: RestoredDatabase<Connection>;
  /** The marker R9 wrote: R12 checks its `files`, and P1 names the folder by its `safety`. */
  readonly marker: RestoreMarker;
  readonly report: ReportBackup;
}

/** A step of the swap, the pass or the rollback that renames or deletes; a fixed identifier. */
export type RestoreSwapStep =
  /** R11: `data/` → `data.previous/`, after confirming that the marker is in place. */
  | 'R11-previous'
  /** R11: `restore-staging/` → `data/`. */
  | 'R11-staging'
  /** `data.previous/` → `data.discard/` or `data.damaged-<created_at>/`. */
  | 'P1'
  /**
   * (a) `safety.zip` deleted and `pending.zip` → `safety.zip`, if `pending.zip` exists; else
   * (b) `data.discard/` → `data.damaged-<created_at>/`, if it exists (ADR-0029).
   */
  | 'P2'
  /** The marker deleted, then `restore-check.started`. */
  | 'P3'
  /** `restore.json` → `restore-rollback.json`. */
  | 'rollback-marker'
  /** Closing R12's connection. */
  | 'rollback-close'
  /** `data/` → `data.failed/`. */
  | 'rollback-failed'
  /** `data.previous/` → `data/`. */
  | 'rollback-previous'
  /** `data.failed/`, `pending.zip` and `restore-check.started` deleted, then the marker. */
  | 'rollback-cleanup';

/** Why the R12 check failed; a fixed identifier, never a value or a path. */
export type RestoreCheckFailure =
  /** `restore-check.started` existed already: a previous check crashed. */
  | 'check-crashed'
  /** `restore-check.started` could not be created, or is no regular file at its path. */
  | 'started'
  /** `data/home.db` is no regular file at its path, so opening would create an empty one. */
  | 'database'
  /** Opening the database failed. */
  | 'open'
  /** `quick_check` did not return `ok`, or failed. */
  | 'quick-check'
  /** A `files` entry of the marker is missing, has another size, or is no regular file there. */
  | 'files';

/** How R11–R12 ended. */
export type SwapRestoredDataOutcome<Connection> =
  /** The restored data is in place and checked; `connection` is the app's one handle now. */
  | { readonly status: 'restored'; readonly connection: Connection }
  /** The check failed and was rolled back: the old data is in `data/` again, unchanged. */
  | { readonly status: 'undone'; readonly check: RestoreCheckFailure }
  /**
   * A step failed at runtime. No connection is open; the app asks for a restart, and start-up
   * recovery finishes from the state `step` left (ADR-0012 §5).
   */
  | {
      readonly status: 'restart-required';
      readonly step: RestoreSwapStep;
      /**
       * True once P1 has landed: the restored data is final, and the next start only finishes
       * P2 and P3. False: the next start completes or undoes the restore; either way the data is
       * complete.
       */
      readonly restored: boolean;
    };

/** Why the swap refused an entry; a fixed identifier, never the path. */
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
const STEP_FAILED_CODE = 'restoreSwapStepFailed';

/** The `name` reported for a failed check that no error caused (`check-crashed`, quick check). */
const CHECK_FAILURE_NAME = 'RestoreCheckFailure';

/** The step reported for R12's check. */
const CHECK_STEP = 'R12';

/** The step reported when closing R12's connection before `restart-required` failed. */
const CLOSE_STEP = 'close-before-restart';

/**
 * Runs R11 → R12 → pass or rollback as a fixed step sequence (see the module comment). Never throws
 * unless `report` does: every failure of a port ends in an outcome.
 *
 * The caller holds the data lock, has written the marker (R9) and closed the live connection
 * (R10). It hands the outcome to the UI: "restored", "undone" (with "Erneut wiederherstellen"),
 * or the request to close the app completely.
 */
export async function swapRestoredData<Connection>(
  options: SwapRestoredDataOptions<Connection>,
): Promise<SwapRestoredDataOutcome<Connection>> {
  const run: SwapRun<Connection> = {
    options,
    paths: swapPaths(options.files.documentDirectory),
    entries: confirmingEntries(options.files),
    connection: null,
  };
  const swapFailure = runSteps(renameIntoPlace(run));
  if (swapFailure !== null) return restartRequired(run, swapFailure, false);
  const check = await checkRestoredData(run);
  return check.passed ? finishPass(run, check.connection) : rollBack(run, check);
}

/** The paths of one run. */
interface SwapPaths {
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
}

function swapPaths(documentDirectory: string): SwapPaths {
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
  };
}

/** The state of one run. */
interface SwapRun<Connection> {
  readonly options: SwapRestoredDataOptions<Connection>;
  readonly paths: SwapPaths;
  readonly entries: ConfirmingEntries;
  /** R12's connection while it is open and not handed over; null before and after. */
  connection: Connection | null;
}

/** One step: a single rename or delete (or the close of the rollback), in a fixed order. */
interface SwapStep {
  readonly step: RestoreSwapStep;
  readonly action: () => void;
}

/** The step that failed, and the error that made it fail. */
interface StepFailure {
  readonly step: RestoreSwapStep;
  readonly error: unknown;
}

/** Runs `steps` in order and stops at the first that throws; null if every step passed. */
function runSteps(steps: readonly SwapStep[]): StepFailure | null {
  for (const { step, action } of steps) {
    try {
      action();
    } catch (error) {
      return { step, error };
    }
  }
  return null;
}

/**
 * R11. The marker must be in place first: renaming `data/` without it would leave a state the
 * start-up table does not know. P1's target (and for a zip P2 (b)'s) must be free too, checked
 * before anything moves: found only after R12 passed, it would stop the pass with both data sets
 * already swapped.
 */
function renameIntoPlace<Connection>(run: SwapRun<Connection>): SwapStep[] {
  const { paths, entries } = run;
  return [
    {
      step: 'R11-previous',
      action: () => {
        entries.confirm(paths.marker, 'file');
        for (const target of oldDataTargets(run)) entries.confirmAbsent(target);
        entries.rename(paths.data, paths.previous, 'directory');
      },
    },
    {
      step: 'R11-staging',
      action: () => entries.rename(paths.staging, paths.data, 'directory'),
    },
  ];
}

/** How R12 ended. */
type CheckResult<Connection> =
  | { readonly passed: true; readonly connection: Connection }
  | {
      readonly passed: false;
      readonly reason: RestoreCheckFailure;
      /** The error behind it; null if none (an existing `restore-check.started`, quick check). */
      readonly error: unknown;
    };

/** R12. `run.connection` holds the connection from its open on, so the rollback closes it. */
async function checkRestoredData<Connection>(
  run: SwapRun<Connection>,
): Promise<CheckResult<Connection>> {
  const { paths, entries } = run;
  const { files, database, marker } = run.options;
  let reason: RestoreCheckFailure = 'started';
  try {
    if (files.fileStat.lstat(paths.checkStarted) !== null) {
      return { passed: false, reason: 'check-crashed', error: null };
    }
    files.createEmptyFile(paths.checkStarted);
    entries.confirm(paths.checkStarted, 'file');

    reason = 'database';
    entries.confirm(paths.database, 'file');

    reason = 'open';
    const connection = await database.open();
    run.connection = connection;

    reason = 'quick-check';
    if (!(await database.quickCheck(connection))) return { passed: false, reason, error: null };

    reason = 'files';
    for (const file of marker.files) checkStoredFile(run, file);
    return { passed: true, connection };
  } catch (error) {
    return { passed: false, reason, error };
  }
}

/** Throws unless `file` is a regular file of its size at `data/files/<path>`. */
function checkStoredFile<Connection>(
  { paths, entries }: SwapRun<Connection>,
  file: RestoreMarkerFile,
): void {
  const size = entries.confirm(joinPath(paths.storedFiles, file.path), 'file');
  if (size !== file.size) throw new RestoreSwapPathRefusedError('unexpected-entry');
}

/** P1 → P2 → P3, then hands R12's connection over. */
function finishPass<Connection>(
  run: SwapRun<Connection>,
  connection: Connection,
): SwapRestoredDataOutcome<Connection> {
  const { paths, entries } = run;
  const p1Failure = runSteps([
    {
      step: 'P1',
      action: () => entries.rename(paths.previous, oldDataTarget(run), 'directory'),
    },
  ]);
  if (p1Failure !== null) return restartRequired(run, p1Failure, false);
  const failure = runSteps([
    {
      step: 'P2',
      action: () => {
        // (a) The safety backup of this restore replaces the earlier one.
        if (entries.isPresent(paths.pendingZip, 'file')) {
          entries.removeIfPresent(paths.safetyZip, 'file');
          entries.rename(paths.pendingZip, paths.safetyZip, 'file');
          return;
        }
        // (b) No safety backup of the old data: keep it out of the cleanup's reach (ADR-0029).
        if (entries.isPresent(paths.discard, 'directory')) {
          entries.rename(paths.discard, damagedTarget(run), 'directory');
        }
        // (c) Otherwise nothing.
      },
    },
    {
      step: 'P3',
      action: () => {
        entries.removeIfPresent(paths.marker, 'file');
        entries.removeIfPresent(paths.checkStarted, 'file');
      },
    },
  ]);
  if (failure !== null) return restartRequired(run, failure, true);
  run.connection = null;
  return { status: 'restored', connection };
}

/** P1's target: `data.discard/`, or `data.damaged-<created_at>/` after the folder fallback. */
function oldDataTarget<Connection>(run: SwapRun<Connection>): string {
  return run.options.marker.safety === 'folder' ? damagedTarget(run) : run.paths.discard;
}

/**
 * `data.damaged-<created_at>/`: P1's target after the folder fallback, and P2 (b)'s target when
 * `pending.zip` is missing. `created_at` is a safe integer within `CREATED_AT_MAX`, as the marker
 * reader enforces (ADR-0029 §1).
 */
function damagedTarget<Connection>({ paths, options }: SwapRun<Connection>): string {
  return `${paths.damagedPrefix}${options.marker.createdAt}`;
}

/**
 * The targets R11 confirms free before anything moves: P1's, and for `safety: 'zip'` also
 * P2 (b)'s (ADR-0029 §2), so neither step can fail on an occupied name after the swap.
 */
function oldDataTargets<Connection>(run: SwapRun<Connection>): string[] {
  return run.options.marker.safety === 'folder'
    ? [damagedTarget(run)]
    : [run.paths.discard, damagedTarget(run)];
}

/** The failure path of R12, in ADR-0012's order. */
function rollBack<Connection>(
  run: SwapRun<Connection>,
  check: Extract<CheckResult<Connection>, { readonly passed: false }>,
): SwapRestoredDataOutcome<Connection> {
  const { paths, entries, options } = run;
  options.report({
    name: check.error === null ? CHECK_FAILURE_NAME : nameOf(check.error),
    code: check.reason,
    step: CHECK_STEP,
  });
  const failure = runSteps([
    {
      step: 'rollback-marker',
      action: () => entries.rename(paths.marker, paths.rollbackMarker, 'file'),
    },
    { step: 'rollback-close', action: () => closeConnection(run) },
    {
      step: 'rollback-failed',
      action: () => entries.rename(paths.data, paths.failed, 'directory'),
    },
    {
      step: 'rollback-previous',
      action: () => entries.rename(paths.previous, paths.data, 'directory'),
    },
    {
      step: 'rollback-cleanup',
      action: () => {
        entries.removeIfPresent(paths.failed, 'directory');
        entries.removeIfPresent(paths.pendingZip, 'file');
        entries.removeIfPresent(paths.checkStarted, 'file');
        // Last: without the marker the state is a normal start, so everything above must be done.
        entries.removeIfPresent(paths.rollbackMarker, 'file');
      },
    },
  ]);
  if (failure !== null) return restartRequired(run, failure, false);
  return { status: 'undone', check: check.reason };
}

/** Closes R12's connection if it is open; it counts as closed afterwards even if closing threw. */
function closeConnection<Connection>(run: SwapRun<Connection>): void {
  const connection = run.connection;
  run.connection = null;
  if (connection !== null) run.options.database.close(connection);
}

/**
 * Reports the failed step, closes an open R12 connection and asks for a restart. A failure to
 * close is reported only: the app is closed completely next, which closes the connection anyway.
 */
function restartRequired<Connection>(
  run: SwapRun<Connection>,
  { step, error }: StepFailure,
  restored: boolean,
): SwapRestoredDataOutcome<Connection> {
  const { report } = run.options;
  report({ name: nameOf(error), code: STEP_FAILED_CODE, step });
  try {
    closeConnection(run);
  } catch (closeError) {
    report({ name: nameOf(closeError), code: STEP_FAILED_CODE, step: CLOSE_STEP });
  }
  return { status: 'restart-required', step, restored };
}

/** The entry types the swap renames and deletes. */
type SwapEntryKind = 'file' | 'directory';

/** The link-safe checks and actions on entries in the document directory. */
interface ConfirmingEntries {
  /**
   * Throws unless the entry at `path` is of `kind` by `lstat` and sits at exactly the path it is
   * named by after every link. Returns its size for a file, 0 for a folder.
   */
  confirm(path: string, kind: SwapEntryKind): number;
  /** False if nothing sits at `path`; true if an entry of `kind` does (confirmed); else throws. */
  isPresent(path: string, kind: SwapEntryKind): boolean;
  /** Throws unless nothing sits at `path`. */
  confirmAbsent(path: string): void;
  /** Renames the confirmed entry of `kind` at `from` to `to`, at which nothing may sit. */
  rename(from: string, to: string, kind: SwapEntryKind): void;
  /** Deletes the confirmed entry of `kind` at `path`, if anything sits there. */
  removeIfPresent(path: string, kind: SwapEntryKind): void;
}

/**
 * The checks of `ConfirmingEntries` over `files`. `realpath(<document>)` is resolved once per run,
 * on first use: R12 confirms every restored file, up to the 100,000 entries of a backup.
 */
function confirmingEntries(files: RestoreSwapFiles): ConfirmingEntries {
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
  const confirmAbsent = (path: string): void => {
    if (fileStat.lstat(path) !== null) throw new RestoreSwapPathRefusedError('target-exists');
  };
  return {
    confirm,
    isPresent,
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
  };
}

/** An error's `name`, or its type for anything that is no `Error`. */
function nameOf(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}
