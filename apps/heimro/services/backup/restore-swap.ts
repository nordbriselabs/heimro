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
 *    this check is a failure of the check. Last, only in the running restore, the number of the
 *    restore (the marker's `created_at`) is written into `data/home.db` on the same connection
 *    (ADR-0055 §1).
 * 3. **Pass** – (P1) rename `data.previous/` → `data.discard/`, or after the folder fallback
 *    → `data.damaged-<created_at>/`; (P2) (a) if `pending.zip` exists, delete `safety.zip` (or keep
 *    it as `kept-<ms>.zip` if the user restored from it) and rename `pending.zip` → `safety.zip`;
 *    (b) otherwise, if `data.discard/` exists, rename it to `data.damaged-<created_at>/`, so the old
 *    data is never left for the cleanup without a safety backup of it (ADR-0029 §1); (c) otherwise
 *    nothing; (P3) delete the marker, then `restore-check.started`. R12's connection becomes the
 *    app's one handle.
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
 * **When `data/` cannot be renamed** (the first rename of R11), nothing has moved, so the restore is
 * undone at once: the marker is deleted if the device shows the state before R11 again, then what
 * this restore wrote (`takeBackMarker`, #396). If that is in doubt, the next paragraph applies.
 *
 * **When the number cannot be written** (ADR-0055 §1), its commit may have landed all the same. So
 * the connection is closed first, then the file is read: without a number in it and with a missing or
 * empty `home.db-wal`, the restore rolls back as after a failed check. A close without an error
 * proves nothing: SQLite drops the error of the checkpoint it runs then, and the number stays in the
 * log. In every other case nothing is renamed and the app asks for a restart.
 *
 * **A start writes no number.** Until #411 it repairs as before and reads none; from then on it
 * checks no restored data at all.
 *
 * **Whose `pending.zip` it is** (ADR-0055 §4). The running restore puts `pending.zip` in place or
 * deletes it only if its marker says `safety: 'zip'`, since then its R8 wrote it. A file at that name
 * proves nothing. A start still decides by whether the file is there (`ZipRules`) until the second part
 * of #411. The leftover cleanup keeps every `pending.zip` it finds, under another name.
 *
 * **Only the running restore renames `data/` away in R11.** A start that finds the state before R11
 * undoes the restore instead (`undoAtStart`). Without `fsync`, a power loss can undo renames and
 * deletes while new entries are durable. They may be in `data/` (the restore was undone before) or in
 * `restore-staging/` (it had passed). A start cannot tell, so it keeps both folders.
 *
 * **When a step fails at runtime.** After R9 there is no cancel. Any other failed rename or delete
 * of R11, the pass or the rollback ends with `restart-required`: the app asks the user to close it
 * completely, and start-up recovery continues from the state the step left (ADR-0012 §5; the
 * restart triggers of issue #59). If P1 fails after the number is written, the restored data is final
 * (`restored: true`, ADR-0055 §1). The state is the R12 row with `restore-check.started`, so until
 * #411 the next start still rolls back. Nothing is lost by that: no entry was added yet, and the old
 * data is complete in `data.previous/`. P3 includes deleting `restore-check.started` after the
 * marker, so a failure there asks for a restart as well (the founder's rule in #59: a pass step fails
 * at runtime), although the state is then a normal start whose leftover cleanup deletes it. Before
 * `restart-required` is returned, an open R12 connection is closed, so nothing writes into data whose
 * fate start-up recovery decides.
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
 * **Start-up recovery** (`restore-recovery.ts`, ADR-0012 §5) runs these same steps from the state a
 * crash left: `swapRestoredData` with a `from`, `finishRestorePass`, `rollBackRestore` and
 * `undoAtStart`. It decides which one applies; this module only runs the steps.
 *
 * **A connection that may still be open.** `data/` is never renamed under one: closing SQLite's
 * last handle on `home.db` deletes `home.db-wal` by its path, which after the renames would be the
 * old data's. So if R12's connection could not be shown closed, also after a failed open, the
 * rollback stops before its first folder rename, and only a restart of the process goes on.
 *
 * **Logs.** Only `name`, `code` and `step` through `report`; never a `cause`, a `message`, a path
 * or a file name (ADR-0012 §11, ADR-0025 §6).
 */
import { RestoredConnectionNotClosedError } from '../database/close-confirmed';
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
  ZIP_SUFFIX,
} from './backup-layout';
import type { ReportBackup } from './backup-service';
import type { RestoreMarker, RestoreMarkerFile } from './restore-marker';
import { readRestoreNumber, type RestoreNumberFiles } from './restore-number';
import { STORED_FILES_FOLDER } from './snapshot-files';

/**
 * Adapter: the file operations of the swap. Paths are plain absolute paths in the document
 * directory. Unlike the leftover cleanup's `LeftoverFiles`, `rename` may name `data/`. Each call
 * throws if it fails, and none acts through a link. The swap decides with `fileStat`.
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

/**
 * Port: the restored `data/home.db`, as R12 opens and checks it. On the device over expo-sqlite;
 * `Connection` is the app's database handle.
 */
export interface RestoredDatabase<Connection> {
  /**
   * Opens `data/home.db` with `useNewConnection: true` through ADR-0011 points 5 and 4, so no
   * cached handle on the old file can answer. Throws if it fails, and then leaves nothing open;
   * if it cannot show that, it throws `RestoredConnectionNotClosedError`.
   */
  open(): Promise<Connection>;
  /** Runs `PRAGMA quick_check`; true only if it returns the single row `ok`. */
  quickCheck(connection: Connection): Promise<boolean>;
  /**
   * Writes `number` into the header of `data/home.db` and brings it into the file, synced
   * (`writeRestoreNumber`, ADR-0055 §1). If it throws, the number may have been committed.
   */
  writeNumber(connection: Connection, number: number): void;
  /**
   * Closes `connection` and confirms it as R10 does (`isInTransactionSync()` must throw
   * afterwards); throws if it could not be shown closed.
   */
  close(connection: Connection): void;
}

/** Part of the port's contract; re-exported so existing imports keep working. */
export { RestoredConnectionNotClosedError };

/** What the user restores from: the `safety.zip` of an earlier restore, or any other backup. */
export type RestoreSource = 'safety-zip' | 'other';

/** What `swapRestoredData` needs. */
export interface SwapRestoredDataOptions<Connection> {
  readonly files: RestoreSwapFiles;
  readonly database: RestoredDatabase<Connection>;
  /** The marker R9 wrote: R12 checks its `files`, and P1 names the folder by its `safety`. */
  readonly marker: RestoreMarker;
  /**
   * With `safety-zip`, P2 keeps the old `safety.zip` as `kept-<ms>.zip` instead of deleting it
   * (ADR-0055 §4). Nothing stores it, so only the running restore asks for it, never a start.
   */
  readonly source: RestoreSource;
  readonly report: ReportBackup;
}

/** A step of the swap, the pass or the rollback that renames or deletes; a fixed identifier. */
export type RestoreSwapStep =
  /** R11: `data/` → `data.previous/`, after confirming that the marker is in place. */
  | 'R11-previous'
  /** R11: `restore-staging/` → `data/`. */
  | 'R11-staging'
  /**
   * Start-up recovery at R12 only: the marker in place, and either `restore-check.started` a
   * regular file (the check crashed, so it rolls back) or P1's and P2's targets free.
   */
  | 'R12-start'
  /** R12, last: the number written into the checked `data/home.db`. */
  | 'R12-number'
  /** `data.previous/` → `data.discard/` or `data.damaged-<created_at>/`. */
  | 'P1'
  /**
   * (a) `safety.zip` deleted or kept, `pending.zip` → `safety.zip`, if `pending.zip` exists; else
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
  | 'rollback-cleanup'
  /** Unreadable marker between R11's renames: `data.previous/` → `data/`. */
  | 'undo-previous'
  /** Undo at a start: `restore-staging/` → `data.damaged-<now>/`. */
  | 'undo-staging'
  /** Undo of the running restore: the state before R11 confirmed, then the marker deleted. */
  | 'undo-marker'
  /** The same undo, after the marker: its own `pending.zip` deleted. A failure is only reported. */
  | 'undo-pending-zip'
  /** The same undo, last: its own `restore-staging/` deleted. A failure is only reported. */
  | 'undo-delete-staging';

/** Where `swapRestoredData` starts: at R11, at R11's second rename, or at R12. */
export type RestoreSwapStart = Extract<
  RestoreSwapStep,
  'R11-previous' | 'R11-staging' | 'R12-start'
>;

/** Where `rollBackRestore` starts. */
export type RestoreRollbackStart = Extract<
  RestoreSwapStep,
  'rollback-marker' | 'rollback-failed' | 'rollback-previous' | 'rollback-cleanup'
>;

/** Where `undoAtStart` starts. */
export type RestoreUndoStart = Extract<
  RestoreSwapStep,
  'undo-previous' | 'rollback-marker' | 'undo-staging'
>;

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
  | 'files'
  /** The check passed, but the number could not be written, and it is not on the device. */
  | 'number';

/** How R11–R12 ended. */
export type SwapRestoredDataOutcome<Connection> =
  /** The restored data is in place and checked; `connection` is the app's one handle now. */
  | { readonly status: 'restored'; readonly connection: Connection }
  /**
   * The old data is in `data/`, unchanged, and the marker is gone. `check` says why the check failed
   * that was rolled back; null if R12 never ran because `data/` could not be renamed.
   */
  | { readonly status: 'undone'; readonly check: RestoreCheckFailure | null }
  /**
   * A step failed at runtime. The app asks for a restart, and start-up recovery finishes from the
   * state `step` left (ADR-0012 §5). No connection is open, except with `connectionMayBeOpen`.
   */
  | {
      readonly status: 'restart-required';
      readonly step: RestoreSwapStep;
      /**
       * True once the number is written or P1 has landed: the restored data is final. (If P1 failed,
       * the next start still rolls back until #411.) False: the next start completes or undoes the
       * restore; either way the data is complete.
       */
      readonly restored: boolean;
      /**
       * Set if R12's connection could not be shown closed: this process must neither open
       * `data/home.db` nor run another recovery step.
       */
      readonly connectionMayBeOpen?: true;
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

/** The step reported when it could not be read whether a number that failed to be written landed. */
const READ_NUMBER_STEP = 'R12-read-number';

/**
 * Runs R11 → R12 → pass or rollback as a fixed step sequence (see the module comment). Never throws
 * unless `report` does: every failure of a port ends in an outcome.
 *
 * The caller holds the data lock, has written the marker (R9) and closed the live connection
 * (R10). It hands the outcome to the UI: "restored", "undone" (with "Erneut wiederherstellen"),
 * or the request to close the app completely.
 *
 * `from` is for start-up recovery only, where the steps before it are done already; it never starts
 * at `R11-previous` (`undoAtStart`). Wherever it starts, nothing is touched unless the marker is
 * in place and P1's and P2's targets are free. Only the rollback after a crashed check (`R12-start`)
 * goes on with a target taken: it never uses them.
 */
export async function swapRestoredData<Connection>(
  options: SwapRestoredDataOptions<Connection>,
  from: RestoreSwapStart = 'R11-previous',
): Promise<SwapRestoredDataOutcome<Connection>> {
  const run: SwapRun<Connection> = {
    ...stepContext(options.files, from === 'R11-previous' ? ownZipRules(options) : ZIPS_AS_FOUND),
    options,
    connection: null,
    notClosed: null,
    checkCrashed: false,
    numberWritten: false,
  };
  const startFailure = runSteps([confirmStartStep(run, from)]);
  if (startFailure !== null) return restartRequired(run, startFailure, false);
  const swapFailure = runSteps(renameSteps(run, from));
  if (swapFailure?.step === 'R11-previous') return takeBackMarker(run, swapFailure);
  if (swapFailure !== null) return restartRequired(run, swapFailure, false);
  const check = await checkRestoredData(run);
  if (!check.passed) return rollBack(run, check);
  if (from === 'R11-previous') {
    const notWritten = await writeNumber(run, check.connection);
    if (notWritten !== null) return notWritten;
  }
  return finishPass(run, check.connection);
}

/** What the steps without a connection need. */
export interface RestoreStepsOptions {
  readonly files: RestoreSwapFiles;
  readonly report: ReportBackup;
}

/**
 * P2 and P3 after P1 is done (the "finish the pass" row, ADR-0012 §5 with ADR-0029 §1).
 * `createdAt` names `data.damaged-<ms>/` in P2 (b): the marker's `created_at`, or the current time
 * if the marker is unreadable.
 *
 * @returns null if every step passed, else the step that failed (reported).
 */
export function finishRestorePass(
  options: RestoreStepsOptions & { readonly createdAt: number },
): RestoreSwapStep | null {
  const context = stepContext(options.files);
  const damaged = `${context.paths.damagedPrefix}${options.createdAt}`;
  return runReported(passStepsAfterP1(context, damaged), options.report);
}

/**
 * The rollback from `from` on, with no connection open. The R12 row with an unreadable marker
 * starts at `rollback-marker`, the rows of `restore-rollback.json` later.
 *
 * @returns null if every step passed, else the step that failed (reported).
 */
export function rollBackRestore(
  options: RestoreStepsOptions,
  from: RestoreRollbackStart,
): RestoreSwapStep | null {
  const context = stepContext(options.files);
  const steps = [rollbackMarkerStep(context), ...rollbackFolderSteps(context)];
  return runReported(stepsFrom(steps, from), options.report);
}

/**
 * Undoes a restore at a start, without losing what is in `restore-staging/` (ADR-0012, addendum on
 * #396): after a power loss, that folder can hold restored data the app was used with. So it is set
 * aside as `data.damaged-<now>/`, which only the user deletes.
 *
 * `data.previous/` back to `data/` if `from` asks for it; the marker renamed to
 * `restore-rollback.json`, but only from the state before R11 (`confirmBeforeSwap`); the staging set
 * aside; then the end of the rollback, which deletes `pending.zip`, `restore-check.started` and the
 * marker. The marker's new name keeps an interrupted undo apart from a pass: every state in between
 * is a row of its own.
 *
 * @returns null if every step passed, else the step that failed (reported).
 */
export function undoAtStart(
  options: RestoreStepsOptions & { readonly now: number },
  from: RestoreUndoStart,
): RestoreSwapStep | null {
  const context = stepContext(options.files);
  const { paths, entries } = context;
  const setAside = `${paths.damagedPrefix}${options.now}`;
  const { action: renameMarker } = rollbackMarkerStep(context);
  const steps: SwapStep[] = [
    {
      step: 'undo-previous',
      action: () => entries.rename(paths.previous, paths.data, 'directory'),
    },
    {
      step: 'rollback-marker',
      action: () => {
        confirmBeforeSwap(context);
        renameMarker();
      },
    },
    {
      step: 'undo-staging',
      action: () => {
        entries.confirm(paths.data, 'directory');
        entries.rename(paths.staging, setAside, 'directory');
      },
    },
    rollbackCleanupStep(context),
  ];
  return runReported(stepsFrom(steps, from), options.report);
}

/**
 * Throws unless the device shows the state before R11: marker, `data/` and `restore-staging/` at
 * their own paths, and nothing at `data.previous/`.
 */
function confirmBeforeSwap({ paths, entries }: StepContext): void {
  entries.confirm(paths.marker, 'file');
  entries.confirm(paths.data, 'directory');
  entries.confirm(paths.staging, 'directory');
  entries.confirmAbsent(paths.previous);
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
  readonly databaseLog: string;
  readonly storedFiles: string;
  readonly pendingZip: string;
  readonly safetyZip: string;
  readonly keptZipPrefix: string;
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
    databaseLog: joinPath(data, `${DATABASE_FILE}-wal`),
    storedFiles: joinPath(data, STORED_FILES_FOLDER),
    pendingZip: joinPath(safety, PENDING_ZIP),
    safetyZip: joinPath(safety, SAFETY_ZIP),
    keptZipPrefix: joinPath(safety, KEPT_ZIP_PREFIX),
  };
}

/** What every step works with. */
interface StepContext {
  readonly paths: SwapPaths;
  readonly entries: ConfirmingEntries;
  readonly zips: ZipRules;
}

/** What the steps may do with the ZIPs in `backups/safety/` (ADR-0055 §4). */
interface ZipRules {
  /** False if a `pending.zip` is not from this restore: then no step touches it. */
  readonly usePending: boolean;
  /** The `<ms>` under which P2 keeps the old `safety.zip`; null if it deletes it. */
  readonly keepSafetyAs: number | null;
}

/** For a start: it knows neither whose `pending.zip` it finds nor what the user picked. */
const ZIPS_AS_FOUND: ZipRules = Object.freeze({ usePending: true, keepSafetyAs: null });

/** For the running restore, which knows both. */
function ownZipRules({
  marker,
  source,
}: Pick<SwapRestoredDataOptions<unknown>, 'marker' | 'source'>): ZipRules {
  return {
    usePending: marker.safety === 'zip',
    keepSafetyAs: source === 'safety-zip' ? marker.createdAt : null,
  };
}

function stepContext(files: RestoreSwapFiles, zips: ZipRules = ZIPS_AS_FOUND): StepContext {
  return { paths: swapPaths(files.documentDirectory), entries: confirmingEntries(files), zips };
}

/** The state of one run. */
interface SwapRun<Connection> extends StepContext {
  readonly options: SwapRestoredDataOptions<Connection>;
  /** R12's connection while it is open and not handed over; null before and after. */
  connection: Connection | null;
  /** The error that says a connection may still be open; null while there is none. */
  notClosed: { readonly error: unknown } | null;
  /** True if `R12-start` found a crashed check: P1's and P2's targets are unchecked, so roll back. */
  checkCrashed: boolean;
  /** True once the number is in `data/home.db`: from then on nothing rolls back. */
  numberWritten: boolean;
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

/** `runSteps`, with a failure reported and its step returned; null if every step passed. */
function runReported(steps: readonly SwapStep[], report: ReportBackup): RestoreSwapStep | null {
  const failure = runSteps(steps);
  if (failure === null) return null;
  report({ name: nameOf(failure.error), code: STEP_FAILED_CODE, step: failure.step });
  return failure.step;
}

/** `steps` from the step `from` on. */
function stepsFrom(steps: readonly SwapStep[], from: RestoreSwapStep): readonly SwapStep[] {
  return steps.slice(steps.findIndex(({ step }) => step === from));
}

/**
 * What must hold before a run from `from` on touches anything. The marker must be in place first:
 * renaming `data/` without it would leave a state the start-up table does not know. P1's target
 * (and for a zip P2 (b)'s) must be free too, checked before anything moves: found only after R12
 * passed, it would stop the pass with both data sets already swapped.
 *
 * Only `R12-start` skips the targets, and only if a check crashed: the rollback that follows never
 * uses them. `run.checkCrashed` keeps that decision, so the pass can no longer be reached. A
 * `restore-check.started` that is no regular file at its path fails the step.
 */
function confirmStartStep<Connection>(run: SwapRun<Connection>, from: RestoreSwapStart): SwapStep {
  const { paths, entries } = run;
  return {
    step: from,
    action: () => {
      entries.confirm(paths.marker, 'file');
      if (from === 'R12-start' && entries.isPresent(paths.checkStarted, 'file')) {
        run.checkCrashed = true;
        return;
      }
      for (const target of oldDataTargets(run)) entries.confirmAbsent(target);
    },
  };
}

/** R11's renames from `from` on; none from `R12-start` on. */
function renameSteps({ paths, entries }: StepContext, from: RestoreSwapStart): readonly SwapStep[] {
  if (from === 'R12-start') return [];
  const renames: SwapStep[] = [
    {
      step: 'R11-previous',
      action: () => entries.rename(paths.data, paths.previous, 'directory'),
    },
    {
      step: 'R11-staging',
      action: () => entries.rename(paths.staging, paths.data, 'directory'),
    },
  ];
  return stepsFrom(renames, from);
}

/**
 * Undoes the restore after the rename of `data/` failed, so that a fault that stays does not lock
 * the user out of data that is still in place (ADR-0012, addendum on #396). A failure that was
 * reported can have renamed all the same, so the marker is deleted only if the device shows the state
 * before R11 (`confirmBeforeSwap`). In doubt it stays, and start-up recovery decides from the state
 * it finds.
 *
 * Then it deletes what this restore wrote, its `pending.zip` (`ZipRules`) and `restore-staging/`, so
 * no retry leaves a folder as large as the backup behind (ADR-0055 §4). The marker goes first: next to
 * it, a missing staging looks like a restore that has passed. If a delete fails or the app ends in
 * between, the restore is undone all the same, and the leftover cleanup finishes.
 *
 * Only for the running restore: it has just staged `restore-staging/` itself, and the app never used
 * that folder. A start cannot know that (`undoAtStart`).
 */
function takeBackMarker<Connection>(
  run: SwapRun<Connection>,
  failure: StepFailure,
): SwapRestoredDataOutcome<Connection> {
  // First, so the failures are reported in the order they happened.
  const outcome = restartRequired(run, failure, false);
  const deleteMarker: SwapStep = {
    step: 'undo-marker',
    action: () => {
      confirmBeforeSwap(run);
      run.entries.removeIfPresent(run.paths.marker, 'file');
    },
  };
  const { report } = run.options;
  if (runReported([deleteMarker], report) !== null) return outcome;
  const { paths, entries } = run;
  const deleteOwn: readonly SwapStep[] = [
    { step: 'undo-pending-zip', action: () => removePendingZip(run) },
    {
      step: 'undo-delete-staging',
      action: () => entries.removeIfPresent(paths.staging, 'directory'),
    },
  ];
  // Each on its own: a failure of the first must not leave the second behind.
  for (const step of deleteOwn) runReported([step], report);
  return { status: 'undone', check: null };
}

/** Deletes `pending.zip` if it is there and this run may touch it (`ZipRules`). */
function removePendingZip({ paths, entries, zips }: StepContext): void {
  if (zips.usePending) entries.removeIfPresent(paths.pendingZip, 'file');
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
    if (run.checkCrashed || files.fileStat.lstat(paths.checkStarted) !== null) {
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
    if (error instanceof RestoredConnectionNotClosedError) run.notClosed = { error };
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

/**
 * The last part of R12: writes the restore's number (ADR-0055 §1). Null once it is written; else how
 * the restore ended (see the module comment).
 */
async function writeNumber<Connection>(
  run: SwapRun<Connection>,
  connection: Connection,
): Promise<SwapRestoredDataOutcome<Connection> | null> {
  const { database, marker } = run.options;
  try {
    database.writeNumber(connection, marker.createdAt);
    run.numberWritten = true;
    return null;
  } catch (error) {
    // First, so the connection is closed before the file is read: the close can bring the number in.
    const outcome = restartRequired(run, { step: 'R12-number', error }, false);
    if (run.notClosed !== null || !(await showsNoNumber(run))) return outcome;
    return rollBack(run, { passed: false, reason: 'number', error });
  }
}

/**
 * True only if `data/` surely holds no number: none in the header of `home.db`, and no log that could
 * still hold one. False in doubt; a failed look is reported.
 */
async function showsNoNumber<Connection>(run: SwapRun<Connection>): Promise<boolean> {
  const { paths, entries } = run;
  try {
    const reading = await readRestoreNumber(run.options.files, paths.data);
    if (reading.status === 'failed') throw reading.error;
    if (reading.status === 'number') return false;
    return entries.isFree(paths.databaseLog) || entries.confirm(paths.databaseLog, 'file') === 0;
  } catch (error) {
    run.options.report({ name: nameOf(error), code: STEP_FAILED_CODE, step: READ_NUMBER_STEP });
    return false;
  }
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
  if (p1Failure !== null) return restartRequired(run, p1Failure, run.numberWritten);
  const failure = runSteps(passStepsAfterP1(run, damagedTarget(run)));
  if (failure !== null) return restartRequired(run, failure, true);
  run.connection = null;
  return { status: 'restored', connection };
}

/** P2 and P3; `damaged` is P2 (b)'s target. */
function passStepsAfterP1(context: StepContext, damaged: string): SwapStep[] {
  const { paths, entries, zips } = context;
  return [
    {
      step: 'P2',
      action: () => {
        // (a) The safety backup of this restore replaces the earlier one.
        if (zips.usePending && entries.isPresent(paths.pendingZip, 'file')) {
          clearSafetyZip(context);
          entries.rename(paths.pendingZip, paths.safetyZip, 'file');
          return;
        }
        // (b) No safety backup of the old data: keep it out of the cleanup's reach (ADR-0029).
        if (entries.isPresent(paths.discard, 'directory')) {
          entries.rename(paths.discard, damaged, 'directory');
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
  ];
}

/**
 * Frees the name `safety.zip`: deletes the earlier safety backup or, if the user restored from it,
 * renames it to `kept-<ms>.zip` with the next free number.
 */
function clearSafetyZip({ paths, entries, zips }: StepContext): void {
  if (zips.keepSafetyAs === null) {
    entries.removeIfPresent(paths.safetyZip, 'file');
    return;
  }
  if (!entries.isPresent(paths.safetyZip, 'file')) return;
  const keptZip = (ms: number): string => `${paths.keptZipPrefix}${ms}${ZIP_SUFFIX}`;
  let ms = zips.keepSafetyAs;
  while (!entries.isFree(keptZip(ms))) ms += 1;
  entries.rename(paths.safetyZip, keptZip(ms), 'file');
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
  run.options.report({
    name: check.error === null ? CHECK_FAILURE_NAME : nameOf(check.error),
    code: check.reason,
    step: CHECK_STEP,
  });
  const failure = runSteps([
    rollbackMarkerStep(run),
    { step: 'rollback-close', action: () => closeConnection(run) },
    ...rollbackFolderSteps(run),
  ]);
  if (failure !== null) return restartRequired(run, failure, false);
  return { status: 'undone', check: check.reason };
}

function rollbackMarkerStep({ paths, entries }: StepContext): SwapStep {
  return {
    step: 'rollback-marker',
    action: () => entries.rename(paths.marker, paths.rollbackMarker, 'file'),
  };
}

/** The rollback after its marker is renamed and the connection closed. */
function rollbackFolderSteps(context: StepContext): SwapStep[] {
  const { paths, entries } = context;
  return [
    {
      step: 'rollback-failed',
      action: () => entries.rename(paths.data, paths.failed, 'directory'),
    },
    {
      step: 'rollback-previous',
      action: () => entries.rename(paths.previous, paths.data, 'directory'),
    },
    rollbackCleanupStep(context),
  ];
}

/** The end of a rollback and of an undo at a start, with the old data in `data/`. */
function rollbackCleanupStep(context: StepContext): SwapStep {
  const { paths, entries } = context;
  return {
    step: 'rollback-cleanup',
    action: () => {
      entries.removeIfPresent(paths.failed, 'directory');
      removePendingZip(context);
      entries.removeIfPresent(paths.checkStarted, 'file');
      // Last: without the marker the state is a normal start, so everything above must be done.
      entries.removeIfPresent(paths.rollbackMarker, 'file');
    },
  };
}

/**
 * Closes R12's connection if it is open. Throws if it, or one a failed open left, could not be
 * shown closed; `run.notClosed` keeps that, and closing is never tried twice.
 */
function closeConnection<Connection>(run: SwapRun<Connection>): void {
  const connection = run.connection;
  run.connection = null;
  if (connection !== null) {
    try {
      run.options.database.close(connection);
    } catch (error) {
      run.notClosed = { error };
    }
  }
  if (run.notClosed !== null) throw run.notClosed.error;
}

/**
 * Reports the failed step, closes an open R12 connection and asks for a restart. A failure to
 * close is reported and returned as `connectionMayBeOpen`: only closing the app completely closes
 * the connection then.
 */
function restartRequired<Connection>(
  run: SwapRun<Connection>,
  { step, error }: StepFailure,
  restored: boolean,
): SwapRestoredDataOutcome<Connection> {
  const { report } = run.options;
  report({ name: nameOf(error), code: STEP_FAILED_CODE, step });
  if (run.connection !== null) {
    try {
      closeConnection(run);
    } catch (closeError) {
      report({ name: nameOf(closeError), code: STEP_FAILED_CODE, step: CLOSE_STEP });
    }
  }
  const outcome = { status: 'restart-required', step, restored } as const;
  return run.notClosed === null ? outcome : { ...outcome, connectionMayBeOpen: true };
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
  /** Whether nothing sits at `path`. */
  isFree(path: string): boolean;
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
  };
}

/** An error's `name`, or its type for anything that is no `Error`. */
function nameOf(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}
