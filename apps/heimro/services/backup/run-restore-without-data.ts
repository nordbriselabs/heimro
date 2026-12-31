/**
 * A restore if the start found `snapshots/` without `data/` (ADR-0057). There is one data set only, so
 * nothing is exchanged: the backup is checked and gets its number while it is still in
 * `restore-staging/`, and then one rename makes it `data/`. No marker, no rollback, no safety backup, no
 * leftover cleanup, no copy in `snapshots/`, and nothing touches `backups/`.
 *
 * All under one data lock with writes blocked, each step only after the one before passed:
 *
 * 1. **R0** `beginRestoreWithoutData`: only in exactly that state (`isDataMissing`);
 * 2. **R1–R7** `prepare` (`prepareRestore`): the picked backup, checked, in `restore-staging/`. Without
 *    live rows it gets a new `device_id` at the first start, so no later backup replaces an older one;
 * 3. **R9** the iOS attribute of `restore-staging/` cleared and read back (ADR-0039 §3), the latch taken,
 *    and the state looked at again: now with the folder this run made;
 * 4. **R12** on a new connection to `restore-staging/home.db`: the latest schema, `quick_check`, and every
 *    file with its size. Nothing is migrated here;
 * 5. the state looked at once more, then **the number**, on the same connection (ADR-0055 §1). This is the
 *    commit point: the user can cancel until right before it;
 * 6. the connection closed and shown closed. The number must be in the file, and the log empty;
 * 7. **R11** the state looked at again, then `restore-staging/` → `data/`, in one synchronous step;
 * 8. the normal database start, once.
 *
 * So `data/` never exists without the number of a passed check.
 *
 * | End                                          | `restore-staging/` | Slot                  | Latch    |
 * | -------------------------------------------- | ------------------ | --------------------- | -------- |
 * | refused                                      | none made          | unchanged             | released |
 * | failed, cancelled or undone: no number       | deleted            | unchanged             | released |
 * | restored                                     | is `data/`         | the new start         | released |
 * | the same, its connection not closed          | is `data/`         | that start, restart   | held     |
 * | the latch was held by an earlier run         | deleted            | locked, needs restart | held     |
 * | the number may have landed, or the rename    | stays, or `data/`  | locked                | released |
 * | failed                                       |                    |                       |          |
 * | R4–R7 could not close their connection       | stays              | locked, needs restart | released |
 * | (`check-connection`): step 3 never ran       |                    |                       |          |
 * | the connection of step 4 may be open         | stays              | locked, needs restart | held     |
 * | an error that no contract names              | stays, or `data/`  | locked, needs restart | held if  |
 * |                                              |                    |                       | taken    |
 * | another start took the slot after the rename | is `data/`         | locked, needs restart | held     |
 * | (`start-refused`)                            |                    |                       |          |
 *
 * "Locked" is `restore-recovery-failed`. Whatever stays, the start repair finishes it by the number
 * alone (ADR-0057 §3), also in this process if no connection can be open.
 *
 * **What it deletes** is only the `restore-staging/` it made itself in this run, and only once no
 * connection is open on it and it surely has no number.
 *
 * **The latch after a reload.** `restore-staging/` without `data/` leads the next runtime to the repair,
 * which asks for the latch (ADR-0046 §1). Strictly, that holds from step 3 on: the check of R4 to R7 has a
 * connection to `restore-staging/home.db` open as well, before the latch is taken. A repair after a reload in
 * that time may rename the folder under it. That costs no data of the user: the folder has no number and
 * no entry that is not also in the picked backup, which is only read. It is the same after
 * `check-connection`.
 *
 * If this run keeps the latch and that name is not there, it creates `restore-check.started`
 * (`leaveNameForReload`, ADR-0046 §5; ADR-0057, addendum):
 * - after a database start whose connection could not be closed, and after `start-refused`;
 * - if a connection may be open, or after an error no contract names, and `restore-staging/` is gone or
 *   something sits at `data/`, or neither can be looked up.
 *
 * **Logs:** only fixed names through `report`, as `run-restore.ts`. Pure over injected dependencies;
 * `expo-restore-without-data.ts` wires the device. No screen calls it yet (#518).
 */
import { isAtLatestSchema, setUpConnection } from '@nordbrise/home-core';

import { RestoredConnectionNotClosedError } from '../database/close-confirmed';
import { lockForRestoreRecovery } from '../database/hold-restore-recovery-failed';
import { heldDatabase, type SlotScope } from '../database/live-database-slot';
import { DATABASE_FILE, joinPath } from '../database/paths';
import { requiresRestart, startDatabaseAfterRestore } from '../database/start-after-restore';
import type { StartedDatabase, SyncDatabase } from '../database/start-database';
import {
  includeStagingInDeviceBackup,
  type BackupExclusion,
  type IsUnavailable,
} from '../files/backup-exclusion';
import { reportingThatNeverThrows } from '../report-safely';
import { CANCELLED, type ReportBackup } from './backup-service';
import type { LeftoverFiles } from './leftover-cleanup';
import { isDataMissing } from './missing-data-look';
import { leaveNameForReload } from './name-for-reload';
import { MARKER_NOT_WRITTEN } from './restore-commit';
import { takeRestoreLatch, type RestoreLatch } from './restore-latch';
import { readRestoreNumber } from './restore-number';
import type { RestorePreparationOutcome } from './restore-preparation';
import type { RestoreRecoveryFiles } from './restore-recovery';
import { databaseStartReport, loggableRecoveryReport } from './restore-recovery-log';
import { rememberFinishedRestore, type RestoreRecoveryScope } from './restore-recovery-slot';
import { removeRestoreStaging } from './restore-staging';
import { beginRestoreWithoutData, type BeginRestoreWithoutDataOptions } from './restore-start';
import {
  confirmingEntries,
  confirmStoredFile,
  isDatabaseLogEmpty,
  nameOf,
  restorePaths,
  STEP_FAILED_CODE,
  surelyHasNoNumber,
  type ConfirmingEntries,
  type RestorePaths,
} from './restore-steps';
import type { RestoreCheckFailure, RestoredDatabase } from './restore-swap';
import type { RestoreProtection, RestoreToMarkerOptions } from './restore-to-marker';
import type { RestoreOutcome, RestoreStopCause } from './run-restore';
import { STORED_FILES_FOLDER } from './snapshot-files';

/** What `runRestoreWithoutData` needs. */
export interface RunRestoreWithoutDataOptions<Connection> {
  /** R0; its files, signal and scope are the run's. */
  readonly start: Omit<
    BeginRestoreWithoutDataOptions,
    'files' | 'signal' | 'scope' | 'reportError'
  >;
  /** R1–R7: `prepareRestore`, bound to the picked file, without a live database. */
  readonly prepare: RestoreToMarkerOptions<never>['prepare'];
  readonly files: RestoreRecoveryFiles;
  /** Deletes the `restore-staging/` of this run, never through a link (`createExpoLeftoverFiles`). */
  readonly cleanupFiles: Pick<LeftoverFiles, 'kind' | 'removeDirectory'>;
  /** The instance R2 of this restore uses, never a new one (ADR-0039 §3). */
  readonly backupExclusion: BackupExclusion;
  readonly isExclusionUnavailable: IsUnavailable;
  /** Loads the native module and returns its latch (`loadRestoreLatch`). May throw. */
  readonly loadLatch: () => RestoreLatch;
  /** The time in ms UTC: the number. */
  readonly now: () => number;
  /** The port of R12 over `restore-staging/home.db`, set up with `setUpStagedDatabase`. */
  readonly database: RestoredDatabase<Connection>;
  /** Runs the normal database start, once after the rename (`startDatabase`). */
  readonly startDatabase: () => StartedDatabase;
  /** Ends the note of a blocked restore: it speaks of data that is gone. */
  readonly endBlockedNote: () => void;
  /** Resets the counters that speak of the lost data (`resetCountersOfReplacedData`). */
  readonly resetCountersOfReplacedData: () => void;
  /** Hands the screens the data access over what the slot holds now (`renewLiveDataAccess`). */
  readonly renewDataAccess: () => void;
  /** Cancels the run until `onCommitting`, also while it waits for a save or for the data lock. */
  readonly signal: BeginRestoreWithoutDataOptions['signal'];
  /** A check hangs for good: the run never settles, and the lock stays held. */
  readonly onStuck: () => void;
  /** Called at most once, right before the number is written. What it throws is dropped. */
  readonly onCommitting: () => void;
  readonly report: ReportBackup;
  /** Where the slots of the database and of the repair live; `globalThis` in the app. */
  readonly scope?: SlotScope & RestoreRecoveryScope;
}

/** The staged database is not at the app's latest schema, although R5 migrated it. */
export class StagedSchemaNotLatestError extends Error {
  override readonly name = 'StagedSchemaNotLatestError';
  readonly code = 'stagedSchemaNotLatest';

  constructor() {
    super('the staged database is not at the latest schema');
  }
}

/** The state of the device is not, or not any more, the one this restore runs in. */
export class DataNotMissingError extends Error {
  override readonly name = 'DataNotMissingError';
  readonly code = 'dataNotMissing';

  constructor() {
    super('the document directory is not in the state of a restore without existing data');
  }
}

/** The number was written without an error, but the closed file does not show it, or has a log. */
export class NumberNotInFileError extends Error {
  override readonly name = 'NumberNotInFileError';
  readonly code = 'numberNotInFile';

  constructor() {
    super('the staged database file does not hold the number that was written');
  }
}

/**
 * `setUp` of the connection to `restore-staging/home.db`: the normal setup, and the check that the schema
 * is the app's latest. Migrates nothing.
 *
 * @throws {StagedSchemaNotLatestError} if a migration is pending.
 * @throws whatever `setUpConnection` and `isAtLatestSchema` throw.
 */
export function setUpStagedDatabase(database: SyncDatabase): void {
  setUpConnection(database);
  if (!isAtLatestSchema(database)) throw new StagedSchemaNotLatestError();
}

/** There was nothing to back up, so R8 did nothing. */
const NO_PROTECTION: RestoreProtection = Object.freeze({
  missingFiles: null,
  protectedFolders: Object.freeze([]),
  warnings: Object.freeze([]),
});

/** R9 failed: nothing was committed. It has the code of a marker that was not written (ADR-0039 §3). */
const NOT_COMMITTED: RestoreOutcome = Object.freeze({
  status: 'failed',
  step: 'R9',
  failure: MARKER_NOT_WRITTEN,
  protection: NO_PROTECTION,
});

/** Reported if a step threw what no contract names. */
const UNEXPECTED = Object.freeze({
  name: 'RestoreStepUnexpectedError',
  code: 'restoreStepUnexpected',
  step: 'without-data',
});

/** Reported if the slot refused the database start. */
const START_REFUSED = Object.freeze({
  name: 'RestoreStartRefused',
  code: 'restoreStartRefused',
  step: 'without-data',
});

type Prepared = Extract<RestorePreparationOutcome, { readonly status: 'prepared' }>;

/** The state of one run under the data lock. */
interface Run<Connection> {
  readonly options: RunRestoreWithoutDataOptions<Connection>;
  readonly scope: SlotScope & RestoreRecoveryScope;
  readonly paths: RestorePaths;
  readonly entries: ConfirmingEntries;
  /** Never throws, and lets only fixed names through. */
  readonly report: ReportBackup;
  /** The latch while this run holds it; null before, and once it was released. */
  latch: RestoreLatch | null;
  /** The connection to `restore-staging/home.db` while it is open; null before and after. */
  connection: Connection | null;
  /** True once a connection could not be shown closed: nothing is renamed or deleted any more. */
  mayBeOpen: boolean;
  /** True once the number was written: the restored data is final. */
  isFinal: boolean;
}

/**
 * Runs a restore without existing data; see the module comment. The outcomes are those of `runRestore`:
 * - `undone` (the check failed), `failed` and `cancelled`: the device is as before, still without
 *   `data/`, and another restore may start at once. `started` is then the unchanged start,
 *   `data-folder-unexpected`;
 * - `restart-required` as there. `cause` is `R11-staging` for everything between the close and the rename.
 *
 * Rejects only for a wiring error before anything was changed.
 */
export async function runRestoreWithoutData<Connection>(
  options: RunRestoreWithoutDataOptions<Connection>,
): Promise<RestoreOutcome> {
  const { files, signal } = options;
  const scope = options.scope ?? globalThis;
  const report: ReportBackup = (entry) =>
    reportingThatNeverThrows(() => options.report(loggableRecoveryReport(entry)))(entry);
  const run: Run<Connection> = {
    options,
    scope,
    paths: restorePaths(files.documentDirectory),
    entries: confirmingEntries(files),
    report,
    latch: null,
    connection: null,
    mayBeOpen: false,
    isFinal: false,
  };
  const reportError = (error: unknown): void => reportStep(run, 'R0-look', error);
  const begun = await beginRestoreWithoutData(
    { ...options.start, files, signal, scope, reportError },
    async (started) => {
      const outcome = await runOrLock(run, started);
      renewScreens(run, started);
      return outcome;
    },
  );
  return begun.status === 'done' ? begun.value : begun;
}

/** The steps, or the locked slot after an error no contract names. Never rejects. */
async function runOrLock<Connection>(
  run: Run<Connection>,
  started: StartedDatabase,
): Promise<RestoreOutcome> {
  try {
    return await runSteps(run, started);
  } catch {
    // Nobody knows how far it came or what is open: nothing more is deleted, and the latch stays held.
    run.report(UNEXPECTED);
    run.mayBeOpen = true;
    return restartRequired(run, 'unexpected');
  }
}

/** Once the slot holds another start than before, and still under the lock. Errors are only reported. */
function renewScreens<Connection>(run: Run<Connection>, before: StartedDatabase): void {
  const { options, report } = run;
  const attempt = (step: string, action: () => void): void => {
    try {
      action();
    } catch (error) {
      report({ ...databaseStartReport(error), step });
    }
  };
  if (run.isFinal) {
    attempt('end-blocked-note', options.endBlockedNote);
    attempt('reset-counters', options.resetCountersOfReplacedData);
  }
  if (heldDatabase(run.scope) !== before) attempt('renew-data-access', options.renewDataAccess);
}

async function runSteps<Connection>(
  run: Run<Connection>,
  started: StartedDatabase,
): Promise<RestoreOutcome> {
  const { options, paths } = run;
  const { signal, onStuck } = options;

  const prepared = await options.prepare({ signal, onStuck });
  if (prepared.status !== 'prepared') {
    // R1–R7 deleted their staging themselves, unless a connection may be open on it.
    if (prepared.connectionMayBeOpen) {
      run.mayBeOpen = true;
      return { ...restartRequired(run, 'check-connection'), protection: null };
    }
    if (prepared.status === 'cancelled') return CANCELLED;
    return { status: 'failed', step: 'R1-R7', failure: prepared.failure };
  }
  // From here on `restore-staging/` is this run's to delete.
  if (signal.aborted) return undo(run, CANCELLED);

  const stopped = prepareCommit(run);
  if (stopped !== null) return stopped;

  const failure = await checkStaged(run, prepared);
  if (failure !== null) {
    // A cancel wins over a failure that settles after it.
    if (signal.aborted) return undo(run, CANCELLED);
    return undo(run, undone(failure, started));
  }
  if (!showsMissingData(run)) return undo(run, NOT_COMMITTED);

  // No `await` from this look at the signal to the number: a cancel after it does nothing.
  if (signal.aborted) return undo(run, CANCELLED);
  reportingThatNeverThrows(() => options.onCommitting())(undefined);
  const number = options.now();
  const { connection } = run;
  if (connection === null) throw new Error('the check passed without a connection');
  try {
    options.database.writeNumber(connection, number);
  } catch (error) {
    return afterFailedNumber(run, error, started);
  }
  run.isFinal = true;
  if (!closeConnection(run)) return restartRequired(run, 'rollback-close');

  try {
    await confirmNumber(run, number);
    if (!isDataMissing(options.files, 'own')) throw new DataNotMissingError();
    run.entries.rename(paths.staging, paths.data, 'directory');
  } catch (error) {
    reportStep(run, 'R11-staging', error);
    return restartRequired(run, 'R11-staging');
  }
  return startRestored(run, prepared);
}

const undone = (check: RestoreCheckFailure, started: StartedDatabase): RestoreOutcome => ({
  status: 'undone',
  check,
  started,
  protection: NO_PROTECTION,
});

/** R9: attribute, latch, second look. Null once all three passed; else how the restore ended. */
function prepareCommit<Connection>(run: Run<Connection>): RestoreOutcome | null {
  const { options, report } = run;
  const { documentDirectory } = options.files;
  const reportNotCommitted = (step: string): void =>
    report({ ...MARKER_NOT_WRITTEN, step: `R9-${step}` });
  try {
    includeStagingInDeviceBackup(
      { documentDirectory, exclusion: options.backupExclusion },
      options.isExclusionUnavailable,
      report,
    );
  } catch {
    reportNotCommitted('include-staging');
    return undo(run, NOT_COMMITTED);
  }
  const latch = takeRestoreLatch(options.loadLatch);
  if (typeof latch === 'string') {
    reportNotCommitted(latch);
    const ended = undo(run, NOT_COMMITTED);
    if (latch !== 'latch-held') return ended;
    lockForRestoreRecovery({ restartRequired: true, scope: run.scope });
    return stopped('earlier-restore', false, false);
  }
  run.latch = latch;
  return showsMissingData(run) ? null : undo(run, NOT_COMMITTED);
}

/** The look of `isDataMissing` with the staging of this run; a failed look and another state are reported. */
function showsMissingData<Connection>(run: Run<Connection>): boolean {
  try {
    if (!isDataMissing(run.options.files, 'own')) throw new DataNotMissingError();
    return true;
  } catch (error) {
    reportStep(run, 'R9-look', error);
    return false;
  }
}

/** R12 on `restore-staging/`. Null if it passed, with the connection open in `run`. */
async function checkStaged<Connection>(
  run: Run<Connection>,
  { files }: Prepared,
): Promise<RestoreCheckFailure | null> {
  const { paths, entries } = run;
  const { database } = run.options;
  let reason: RestoreCheckFailure = 'database';
  let failed: unknown = null;
  try {
    entries.confirm(joinPath(paths.staging, DATABASE_FILE), 'file');
    reason = 'open';
    const connection = await database.open();
    run.connection = connection;
    reason = 'quick-check';
    if (await database.quickCheck(connection)) {
      reason = 'files';
      const storedFiles = joinPath(paths.staging, STORED_FILES_FOLDER);
      for (const file of files) confirmStoredFile(entries, storedFiles, file);
      return null;
    }
  } catch (error) {
    if (error instanceof RestoredConnectionNotClosedError) run.mayBeOpen = true;
    failed = error;
  }
  const name = failed === null ? 'RestoreCheckFailure' : nameOf(failed);
  run.report({ name, code: reason, step: 'R12' });
  return reason;
}

/**
 * After `writeNumber` threw, its commit may have landed all the same (ADR-0055 §1). So the connection is
 * closed first, then the file is read: only without a number in it and without a log is the restore undone.
 */
async function afterFailedNumber<Connection>(
  run: Run<Connection>,
  error: unknown,
  started: StartedDatabase,
): Promise<RestoreOutcome> {
  reportStep(run, 'R12-number', error);
  if (!closeConnection(run)) return restartRequired(run, 'R12-number');
  try {
    if (await surelyHasNoNumber(run.options.files, run.entries, run.paths.staging)) {
      return undo(run, undone('number', started));
    }
  } catch (readError) {
    reportStep(run, 'R12-read-number', readError);
  }
  return restartRequired(run, 'R12-number');
}

/** Throws unless the closed file surely holds `number`, and the log nothing. */
async function confirmNumber<Connection>(run: Run<Connection>, number: number): Promise<void> {
  const { paths, entries } = run;
  const reading = await readRestoreNumber(run.options.files, paths.staging);
  if (reading.status === 'failed') throw reading.error;
  const isThere = reading.status === 'number' && reading.number === number;
  if (!isThere) run.isFinal = false;
  if (!isThere || !isDatabaseLogEmpty(entries, paths.staging)) throw new NumberNotInFileError();
}

/** The normal database start on the new `data/`. If it fails, that is the normal safe mode. */
function startRestored<Connection>(
  run: Run<Connection>,
  { missingFiles }: Prepared,
): RestoreOutcome {
  const { options, scope, report } = run;
  const { outcome, started, strayConnection } = startDatabaseAfterRestore({
    start: options.startDatabase,
    reportError: (error) => report(databaseStartReport(error)),
    scope,
  });
  if (outcome === 'refused') {
    // Whatever sits in the slot was opened next to this restore.
    lockForRestoreRecovery({ restartRequired: true, scope });
    report(START_REFUSED);
  }
  if (outcome === 'refused' || strayConnection) leaveNameForReload(options.files, report);
  else releaseLatch(run);
  if (outcome === 'refused') return stopped('start-refused', true, false);
  return {
    status: 'restored',
    missingFiles: missingFiles.length,
    started,
    protection: NO_PROTECTION,
  };
}

/**
 * Takes back what this run made and returns `ended`: closes the connection, deletes its
 * `restore-staging/`, releases the latch. Only without a number. If the connection cannot be shown
 * closed, nothing is deleted and only a restart goes on. A folder that cannot be deleted is only reported:
 * the next start sets it aside.
 */
function undo<Connection>(run: Run<Connection>, ended: RestoreOutcome): RestoreOutcome {
  if (!closeConnection(run)) return restartRequired(run, 'rollback-close');
  removeRestoreStaging(run.options.cleanupFiles, run.paths.staging, run.report);
  releaseLatch(run);
  return ended;
}

/** Closes the connection if it is open. False if it, or one a failed open left, may still be open. */
function closeConnection<Connection>(run: Run<Connection>): boolean {
  const { connection } = run;
  run.connection = null;
  if (connection !== null) {
    try {
      run.options.database.close(connection);
    } catch (error) {
      run.mayBeOpen = true;
      reportStep(run, 'close-before-restart', error);
    }
  }
  return !run.mayBeOpen;
}

/** Locks the slot. The start repair may go on in this process if no connection can be open. */
function restartRequired<Connection>(
  run: Run<Connection>,
  cause: RestoreStopCause,
): Extract<RestoreOutcome, { readonly status: 'restart-required' }> {
  const { scope, isFinal, mayBeOpen } = run;
  const locked = lockForRestoreRecovery({ restartRequired: mayBeOpen, scope });
  if (isFinal) rememberFinishedRestore(scope);
  const repairCanGoOn = !requiresRestart(locked);
  if (repairCanGoOn) releaseLatch(run);
  else if (run.latch !== null && !hasNameForReload(run)) {
    leaveNameForReload(run.options.files, run.report);
  }
  return stopped(cause, isFinal, repairCanGoOn);
}

/** Whether `restore-staging/` without `data/` leads the next runtime to the latch. False in doubt. */
function hasNameForReload<Connection>({ entries, paths }: Run<Connection>): boolean {
  try {
    return !entries.isFree(paths.staging) && entries.isFree(paths.data);
  } catch {
    // One name more only costs one more look of the repair.
    return false;
  }
}

const stopped = (
  cause: RestoreStopCause,
  restored: boolean,
  repairCanGoOn: boolean,
): Extract<RestoreOutcome, { readonly status: 'restart-required' }> => ({
  status: 'restart-required',
  cause,
  restored,
  repairCanGoOn,
  protection: NO_PROTECTION,
});

/** A failure is only reported: a later run in this process then asks for a restart. */
function releaseLatch<Connection>(run: Run<Connection>): void {
  const { latch } = run;
  run.latch = null;
  try {
    latch?.release();
  } catch (error) {
    reportStep(run, 'release-latch', error);
  }
}

function reportStep<Connection>(
  { report }: Pick<Run<Connection>, 'report'>,
  step: string,
  error: unknown,
): void {
  report({ name: nameOf(error), code: STEP_FAILED_CODE, step });
}
