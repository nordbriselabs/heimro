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
 * the start repair (`restore-recovery.ts`, ADR-0055 §3) finishes: complete old data in `data/` or
 * `data.previous/` until P1, and complete restored data in `restore-staging/` or `data/` from R9
 * until the rollback moves it aside. The marker is never rewritten, only renamed once (fail) or
 * deleted after everything it guards (pass and fail). The repair goes forward only with the number
 * that R12 writes last, so a restore whose check crashed is undone at the next start.
 *
 * **When `data/` cannot be renamed** (the first rename of R11), nothing has moved, so the restore is
 * undone at once: the marker is deleted if the device shows the state before R11 again, then what
 * this restore wrote (`takeBackMarker`, #396). If that is in doubt, the start repair decides.
 *
 * **When `restore-staging/` cannot be renamed** (the second rename of R11), the old data is put back
 * first (`putBackStep`, #407), and then the same undo runs. The restored data was never opened, so it
 * has no number and no entry of the user.
 *
 * **When the number cannot be written** (ADR-0055 §1), its commit may have landed all the same. So
 * the connection is closed first, then the file is read: without a number in it and with a missing or
 * empty `home.db-wal`, the restore rolls back as after a failed check. A close without an error
 * proves nothing: SQLite drops the error of the checkpoint it runs then, and the number stays in the
 * log. In every other case nothing is renamed and the app asks for a restart.
 *
 * **A start runs none of these steps.** It writes no number, checks no restored data and touches no
 * ZIP; it only reads the number and renames folders (`restore-recovery.ts`).
 *
 * **Whose `pending.zip` it is** (ADR-0055 §4). This run puts `pending.zip` in place or deletes it only
 * if its marker says `safety: 'zip'`, since then its R8 wrote it. A file at that name proves nothing.
 * The leftover cleanup keeps every `pending.zip` it finds, under another name.
 *
 * **When a step fails at runtime.** After R9 there is no cancel. A failed undo of R11,
 * or a failed rename or delete of the pass or the rollback, ends with `restart-required`: the app asks
 * the user to close it completely, and the start repair continues from the state the step left (the
 * restart triggers of issue #59). If P1 fails after the number is written, the restored data is final
 * (`restored: true`, ADR-0055 §1), and the next start keeps it. P3 includes deleting
 * `restore-check.started` after the marker, so a failure there asks for a restart as well (the
 * founder's rule in #59: a pass step fails at runtime), although the state is then a normal start whose
 * leftover cleanup deletes it. Before `restart-required` is returned, an open R12 connection is closed,
 * so nothing writes into data whose fate the start repair decides.
 *
 * A failed step of R11 is a fourth restart trigger besides the three that issue #59 lists: the
 * restart text and UI of #59 (step 7) must cover it too.
 *
 * **Links.** Nothing is renamed, deleted or created through a link: each step confirms its entries
 * first (`restore-steps.ts`).
 *
 * **A connection that may still be open.** `data/` is never renamed under one: closing SQLite's
 * last handle on `home.db` deletes `home.db-wal` by its path, which after the renames would be the
 * old data's. So if R12's connection could not be shown closed, also after a failed open, the
 * rollback stops before its first folder rename, and only a restart of the process goes on.
 *
 * **The copies of documents** in `<cache>/document-out/` come from the data that is replaced, so the
 * swap empties that folder too (ADR-0060 §8): once, after its last step and whatever its outcome. So no
 * rename waits for it, and a failure is only reported and never changes the outcome. Step 1b of the
 * next start empties the folder then.
 *
 * **Logs.** Only `name`, `code` and `step` through `report`; never a `cause`, a `message`, a path
 * or a file name (ADR-0012 §11, ADR-0025 §6).
 */
import { RestoredConnectionNotClosedError } from '../database/close-confirmed';
import { joinPath } from '../database/paths';
import {
  removeDocumentCopiesSafely,
  type ReportDocumentCopiesError,
} from '../documents/document-copies';
import { ZIP_SUFFIX } from './backup-layout';
import type { ReportBackup } from './backup-service';
import type { RestoreMarker, RestoreMarkerFile } from './restore-marker';
import { readRestoreNumber } from './restore-number';
import {
  confirmingEntries,
  nameOf,
  restorePaths,
  RestoreSwapPathRefusedError,
  STEP_FAILED_CODE,
  type ConfirmingEntries,
  type RestorePaths,
  type RestoreSwapFiles,
} from './restore-steps';

/** Moved to `restore-steps.ts`; re-exported so existing imports keep working. */
export { RestoreSwapPathRefusedError, type RestoreSwapFiles };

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
  /**
   * Empties `<cache>/document-out/` (`removeLiveDocumentCopies`), called once at the end. May throw:
   * that is reported and changes nothing of the outcome.
   */
  readonly removeDocumentCopies: (reportError: ReportDocumentCopiesError) => void;
  readonly report: ReportBackup;
}

/** A step of the swap, the pass or the rollback that renames or deletes; a fixed identifier. */
export type RestoreSwapStep =
  /** R11: `data/` → `data.previous/`, after confirming that the marker is in place. */
  | 'R11-previous'
  /** R11: `restore-staging/` → `data/`. */
  | 'R11-staging'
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
  /** `restore-staging/` could not be renamed: `data.previous/` → `data/`. */
  | 'undo-previous'
  /** A rename of R11 failed: the state before R11 confirmed, then the marker deleted. */
  | 'undo-marker'
  /** The same undo, after the marker: its own `pending.zip` deleted. A failure is only reported. */
  | 'undo-pending-zip'
  /** The same undo, last: its own `restore-staging/` deleted. A failure is only reported. */
  | 'undo-delete-staging';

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
   * that was rolled back; null if R12 never ran because a rename of R11 failed.
   */
  | { readonly status: 'undone'; readonly check: RestoreCheckFailure | null }
  /**
   * A step failed at runtime. The app asks for a restart, and the start repair finishes from the
   * state `step` left (ADR-0055 §3). No connection is open, except with `connectionMayBeOpen`.
   */
  | {
      readonly status: 'restart-required';
      readonly step: RestoreSwapStep;
      /**
       * True once the number is written: the restored data is final, and the next start keeps it.
       * False: the next start undoes the restore, or keeps it if the number landed all the same;
       * either way the data is complete.
       */
      readonly restored: boolean;
      /**
       * Set if R12's connection could not be shown closed: this process must neither open
       * `data/home.db` nor run another recovery step.
       */
      readonly connectionMayBeOpen?: true;
    };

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
 * or the request to close the app completely. No data is touched unless the marker is in place and
 * P1's and P2's targets are free.
 */
export async function swapRestoredData<Connection>(
  options: SwapRestoredDataOptions<Connection>,
): Promise<SwapRestoredDataOutcome<Connection>> {
  const outcome = await swapAndCheck(options);
  removeDocumentCopiesSafely(options.removeDocumentCopies, ({ name, code, step }) =>
    options.report({ name, code, step }),
  );
  return outcome;
}

/** R11 → R12 → pass or rollback. */
async function swapAndCheck<Connection>(
  options: SwapRestoredDataOptions<Connection>,
): Promise<SwapRestoredDataOutcome<Connection>> {
  const run: SwapRun<Connection> = {
    ...stepContext(options.files, ownZipRules(options)),
    options,
    connection: null,
    notClosed: null,
  };
  const startFailure = runSteps([confirmStartStep(run)]);
  if (startFailure !== null) return restartRequired(run, startFailure, false);
  const swapFailure = runSteps(renameSteps(run));
  if (swapFailure !== null) {
    const putBack = swapFailure.step === 'R11-staging' ? [putBackStep(run)] : [];
    return takeBackMarker(run, swapFailure, putBack);
  }
  const check = await checkRestoredData(run);
  if (!check.passed) return rollBack(run, check);
  const notWritten = await writeNumber(run, check.connection);
  if (notWritten !== null) return notWritten;
  return finishPass(run, check.connection);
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

/** What every step works with. */
interface StepContext {
  readonly paths: RestorePaths;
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

/** By what this run did and was asked for, never by what sits at a name. */
function ownZipRules({
  marker,
  source,
}: Pick<SwapRestoredDataOptions<unknown>, 'marker' | 'source'>): ZipRules {
  return {
    usePending: marker.safety === 'zip',
    keepSafetyAs: source === 'safety-zip' ? marker.createdAt : null,
  };
}

function stepContext(files: RestoreSwapFiles, zips: ZipRules): StepContext {
  return { paths: restorePaths(files.documentDirectory), entries: confirmingEntries(files), zips };
}

/** The state of one run. */
interface SwapRun<Connection> extends StepContext {
  readonly options: SwapRestoredDataOptions<Connection>;
  /** R12's connection while it is open and not handed over; null before and after. */
  connection: Connection | null;
  /** The error that says a connection may still be open; null while there is none. */
  notClosed: { readonly error: unknown } | null;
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

/**
 * What must hold before the swap touches anything. The marker must be in place first: without it,
 * the start would not be told that a restore was interrupted. P1's target (and for a zip P2 (b)'s)
 * must be free too, checked before anything moves: found only after R12 passed, it would stop the
 * pass with both data sets already swapped.
 */
function confirmStartStep<Connection>(run: SwapRun<Connection>): SwapStep {
  const { paths, entries } = run;
  return {
    step: 'R11-previous',
    action: () => {
      entries.confirm(paths.marker, 'file');
      for (const target of oldDataTargets(run)) entries.confirmAbsent(target);
    },
  };
}

/** R11's renames. */
function renameSteps({ paths, entries }: StepContext): readonly SwapStep[] {
  return [
    {
      step: 'R11-previous',
      action: () => entries.rename(paths.data, paths.previous, 'directory'),
    },
    {
      step: 'R11-staging',
      action: () => entries.rename(paths.staging, paths.data, 'directory'),
    },
  ];
}

/**
 * Puts the old data back after the rename of `restore-staging/` failed. That failure can have renamed
 * all the same, so only if the device shows the state between R11's renames: marker, `data.previous/`
 * and `restore-staging/` at their own paths, and nothing at `data/`.
 */
function putBackStep({ paths, entries }: StepContext): SwapStep {
  return {
    step: 'undo-previous',
    action: () => {
      entries.confirm(paths.marker, 'file');
      entries.confirm(paths.staging, 'directory');
      entries.rename(paths.previous, paths.data, 'directory');
    },
  };
}

/**
 * Undoes the restore after a rename of R11 failed, so that a fault that stays does not lock the user
 * out of data that is still whole (ADR-0012, addenda on #396 and #407). `putBack` runs first and
 * brings the old data back to `data/` if it had been moved. A failure that was
 * reported can have renamed all the same, so the marker is deleted only if the device shows the state
 * before R11 (`confirmBeforeSwap`). In doubt it stays, and the start repair decides from the state it
 * finds.
 *
 * Then it deletes what this restore wrote, its `pending.zip` (`ZipRules`) and `restore-staging/`, so
 * no retry leaves a folder as large as the backup behind (ADR-0055 §4). The marker goes first: it is
 * what still asks for a repair. If a delete fails or the app ends in between, the restore is undone all
 * the same, and the leftover cleanup finishes.
 *
 * Only this run may delete that folder: it has just staged it itself, and the app never used it. A
 * start cannot know that, so it sets one it finds aside (`restore-recovery.ts`).
 */
function takeBackMarker<Connection>(
  run: SwapRun<Connection>,
  failure: StepFailure,
  putBack: readonly SwapStep[],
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
  if (runReported([...putBack, deleteMarker], report) !== null) return outcome;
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

/**
 * P1 → P2 → P3, then hands R12's connection over. The number is written by now, so the restored data is
 * final whatever fails here.
 */
function finishPass<Connection>(
  run: SwapRun<Connection>,
  connection: Connection,
): SwapRestoredDataOutcome<Connection> {
  const { paths, entries } = run;
  const failure = runSteps([
    {
      step: 'P1',
      action: () => entries.rename(paths.previous, oldDataTarget(run), 'directory'),
    },
    ...passStepsAfterP1(run, damagedTarget(run)),
  ]);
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
  entries.rename(paths.safetyZip, entries.freeName(zips.keepSafetyAs, keptZip), 'file');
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

/** The end of a rollback, with the old data in `data/`. */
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
