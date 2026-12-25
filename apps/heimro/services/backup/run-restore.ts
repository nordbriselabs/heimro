/**
 * A restore in the running app, from R0 to the open database (ADR-0012 §4). R0 to R9 are
 * `runRestoreToMarker`. This module adds what follows the marker, all under the same data lock with
 * writes blocked, and puts every end into one outcome:
 *
 * 1. **R10** `closeBeforeSwap`: every connection to `data/home.db` closed and shown closed. If one
 *    may still be open, nothing is renamed and `restore.json` stays.
 * 2. **R11, R12** `swapRestoredData`, in the same synchronous step as R10.
 * 3. **The hand-over.** After `restored`, R12's connection becomes the app's one handle
 *    (`createRestoredDatabaseStart`). After `undone`, the copy this restore took in `snapshots/` is
 *    deleted and the normal database start runs once on the old data, whatever undid it: R10 has
 *    closed the connection.
 *
 * What an end after the marker leaves:
 *
 * | End                                    | Slot                      | Latch    | Name on the device      |
 * | -------------------------------------- | ------------------------- | -------- | ----------------------- |
 * | restored, undone                       | the new start             | released | none                    |
 * | the same, its connection not closed    | that start, needs restart | held     | `restore-check.started` |
 * | R10 not shown closed                   | locked, needs restart     | held     | `restore.json`          |
 * | a step of the swap failed              | locked                    | released | what the step left      |
 * | the same, a connection may be open     | locked, needs restart     | held     | `restore-check.started` |
 * | the slot was taken (`refused`)         | locked, needs restart     | held     | `restore-check.started` |
 * | an error no contract names             | locked, needs restart     | held     | `restore-check.started` |
 *
 * With `restore-check.started` a marker is there too if the step that failed left one.
 *
 * "Locked" is `restore-recovery-failed`. Without the need of a restart "Erneut versuchen" may go on
 * with the start repair in this process.
 *
 * **The latch** (ADR-0046 §5) is released once the slot holds the app's one connection or none can be
 * open. It works after a JavaScript reload only if a name on the device leads to a run that asks it. A
 * restore that ended has deleted its markers, and a delete that reported an error can have landed too. So
 * every end after R10 that keeps the latch creates `restore-check.started` again if it is gone: without
 * a marker that name says only that a connection may be open.
 * After a real restart the latch is free, and the leftover cleanup deletes the file.
 *
 * **After the number is written** (`restored: true`) the restored data is final. Then the note of a
 * blocked restore ends, whatever it holds: it speaks of the data that was replaced, and a power loss
 * can have brought it back since R9. If a last step failed, the slot of the repair remembers that the
 * restore is finished, so a repair that finds nothing left to do still says "restored".
 *
 * **The screens** (#365). After every end from R10 on, once the slot holds the result and still under the
 * data lock, `renewDataAccess` runs once: the repositories of the closed connection refuse every call,
 * so without it the open screens would stay dead. If the restored data is final, the counters that speak
 * of the replaced data are reset right before; otherwise they stay, for the data are the same. An end
 * before R10 renews nothing, so no screen loses its input.
 *
 * Nothing after the marker rejects: an error of a step can carry a path in its `name` or `message`, so
 * only fixed names get out (`loggableRecoveryReport`).
 *
 * Pure over injected dependencies. **Not wired on the device, and nothing calls it** (#366, #289).
 */
import { closeBeforeSwap } from '../database/close-before-swap';
import { lockForRestoreRecovery } from '../database/hold-restore-recovery-failed';
import type { SlotScope } from '../database/live-database-slot';
import {
  createRestoredDatabaseStart,
  requiresRestart,
  startDatabaseAfterRestore,
  type RestoredDatabaseStart,
  type RestoredDatabaseStartDeps,
  type StartAfterRestoreResult,
} from '../database/start-after-restore';
import type { OpenedDatabase, StartedDatabase, SyncDatabase } from '../database/start-database';
import { reportingThatNeverThrows, type ReportError } from '../report-safely';
import type { ReportBackup } from './backup-service';
import { databaseStartReport, loggableRecoveryReport } from './restore-recovery-log';
import { rememberFinishedRestore, type RestoreRecoveryScope } from './restore-recovery-slot';
import type { BlockedNotePort } from './restore-safety-backup';
import { restorePaths, type RestoreSwapFiles } from './restore-steps';
import {
  swapRestoredData,
  type RestoreCheckFailure,
  type RestoredDatabase,
  type RestoreSource,
  type RestoreSwapStep,
} from './restore-swap';
import {
  runRestoreToMarker,
  type RestartCause,
  type RestoreProtection,
  type RestoreToMarkerOptions,
  type RestoreToMarkerOutcome,
  type WrittenMarker,
} from './restore-to-marker';

/** What R10 to R12 and the hand-over need. */
export interface RestoreSwapOptions<Connection> {
  readonly files: RestoreSwapFiles;
  /** What the user restores from, see `SwapRestoredDataOptions.source`. */
  readonly source: RestoreSource;
  /**
   * R12's database over `setUp`, which belongs to this run: the hand-over knows only connections that
   * went through it (`createExpoRestoredDatabase`). Opens nothing. Called before R0.
   */
  readonly createDatabase: (
    setUp: (database: SyncDatabase) => void,
  ) => RestoredDatabase<Connection>;
  /** R12's connection as the slot holds it, with the confirmed close (`asOpenedDatabase`). */
  readonly asOpenedDatabase: (connection: Connection) => OpenedDatabase;
  /** The files, clock and ID generator of the normal start (`createHomeDatabaseStart`). */
  readonly startDeps: Pick<RestoredDatabaseStartDeps, 'files' | 'syncDeps'>;
  /** Runs the normal database start, once after `undone` (`startDatabase`). */
  readonly startDatabase: () => StartedDatabase;
}

/** What `runRestore` needs. */
export interface RunRestoreOptions<Connection> extends Omit<
  RestoreToMarkerOptions<never>,
  'afterMarker' | 'blockedNote'
> {
  /** The note of a blocked restore; also ended once the restored data is final. */
  readonly blockedNote: Omit<BlockedNotePort, 'take'>;
  readonly swap: RestoreSwapOptions<Connection>;
  /** Resets the counters that speak of the replaced data (`resetCountersOfReplacedData`). */
  readonly resetCountersOfReplacedData: () => void;
  /** Hands the screens the data access over what the slot holds now (`renewLiveDataAccess`). */
  readonly renewDataAccess: () => void;
}

/** Where a restore that needs a restart or the start repair stopped; a fixed identifier. */
export type RestoreStopCause =
  /** Before the marker, or an error that no contract names (`unexpected`). */
  | RestartCause
  /** R10: a connection to `data/home.db` could not be shown closed. Nothing was renamed. */
  | 'live-connection'
  /** This step of R11 to P3, of the rollback or of the undo failed. */
  | RestoreSwapStep
  /** The slot held another start when the database was handed over or started. Never a success. */
  | 'start-refused';

/** How a restore ended; the data on the device is complete in every case. */
export type RestoreOutcome =
  /** Refused, cancelled, failed with its code, or the offer of the folder fallback was declined. */
  | Exclude<
      RestoreToMarkerOutcome<never>,
      { readonly status: 'marker-written' | 'restart-required' }
    >
  /** The restored data is in place. */
  | {
      readonly status: 'restored';
      /** How many files the backup already missed (the marker's `missing_files`). */
      readonly missingFiles: number;
      /** What the slot holds: only with `started.status.kind` `ready` is the database open. */
      readonly started: StartedDatabase;
      readonly protection: RestoreProtection;
    }
  /** The old data is in place, unchanged. */
  | {
      readonly status: 'undone';
      /**
       * Why the check of the restored data failed; null if a folder could not be renamed: the cause is
       * on the device then, so another backup does not help.
       */
      readonly check: RestoreCheckFailure | null;
      /** As for `restored`. */
      readonly started: StartedDatabase;
      readonly protection: RestoreProtection;
    }
  /** The app has to be closed completely, or, with `repairCanGoOn`, the start repair can finish. */
  | {
      readonly status: 'restart-required';
      readonly cause: RestoreStopCause;
      /**
       * True if the restored data is final, also if an `unexpected` error came after that. If false, the
       * old data stays, unless the start repair finds that the number landed after all; after
       * `live-connection` the next start undoes the restore.
       */
      readonly restored: boolean;
      /** True if no connection is open, so "Erneut versuchen" may run in this process. */
      readonly repairCanGoOn: boolean;
      /** Null if the run ended before R8 did anything of it. */
      readonly protection: RestoreProtection | null;
    };

/** Reported if a step after the marker threw what no contract names. */
const UNEXPECTED = Object.freeze({
  name: 'RestoreStepUnexpectedError',
  code: 'restoreStepUnexpected',
  step: 'R10-R12',
});

/** Reported if the slot refused the hand-over or the normal start. */
const START_REFUSED = Object.freeze({
  name: 'RestoreStartRefused',
  code: 'restoreStartRefused',
  step: 'hand-over',
});

/** What the steps after the marker work with. */
interface Run<Connection> {
  readonly options: RunRestoreOptions<Connection>;
  readonly scope: SlotScope & RestoreRecoveryScope;
  readonly start: RestoredDatabaseStart;
  readonly database: RestoredDatabase<Connection>;
  /** Never throws, and lets only fixed names through. */
  readonly report: ReportBackup;
  readonly reportDatabaseError: ReportError;
  /** True once the swap ended with the restored data final; an error after that changes nothing of it. */
  isFinal: boolean;
}

/**
 * Runs a restore; see the module comment.
 *
 * @throws what `swap.createDatabase` and `beginRestore` throw for a wiring error, before anything was
 *   changed.
 */
export async function runRestore<Connection>(
  options: RunRestoreOptions<Connection>,
): Promise<RestoreOutcome> {
  const { swap, ...toMarker } = options;
  const scope = options.scope ?? globalThis;
  const report: ReportBackup = (entry) =>
    reportingThatNeverThrows(() => options.report(loggableRecoveryReport(entry)))(entry);
  const reportDatabaseError: ReportError = (error) => report(databaseStartReport(error));
  const start = createRestoredDatabaseStart({
    ...swap.startDeps,
    reportError: reportDatabaseError,
    scope,
  });
  const database = swap.createDatabase((opened) => start.setUp(opened));
  const run: Run<Connection> = {
    options,
    scope,
    start,
    database,
    report,
    reportDatabaseError,
    isFinal: false,
  };

  const outcome = await runRestoreToMarker<RestoreOutcome>({
    ...toMarker,
    afterMarker: (written) => afterMarker(run, written),
  });
  if (outcome.status === 'marker-written') return outcome.value;
  if (outcome.status !== 'restart-required') return outcome;
  return { ...outcome, restored: false, repairCanGoOn: false };
}

/** R10 to the open database and the renewed screens. Never rejects. */
async function afterMarker<Connection>(
  run: Run<Connection>,
  written: WrittenMarker,
): Promise<RestoreOutcome> {
  const outcome = await swapOrLock(run, written);
  renewScreens(run);
  return outcome;
}

/** The counters first: a screen built anew takes the pending note at once. Errors are only reported. */
function renewScreens<Connection>({ options, isFinal, report }: Run<Connection>): void {
  const attempt = (step: string, action: () => void): void => {
    try {
      action();
    } catch (error) {
      report({ ...databaseStartReport(error), step });
    }
  };
  if (isFinal) attempt('reset-counters', options.resetCountersOfReplacedData);
  attempt('renew-data-access', options.renewDataAccess);
}

/** R10 to the open database, or the locked slot after an error no contract names. Never rejects. */
async function swapOrLock<Connection>(
  run: Run<Connection>,
  written: WrittenMarker,
): Promise<RestoreOutcome> {
  try {
    return await swapAndHandOver(run, written);
  } catch {
    // Nobody knows how far it came, except whether the restored data is final: the slot is locked, the
    // latch stays held, and nothing more is deleted.
    lockForRestoreRecovery({ restartRequired: true, scope: run.scope });
    run.report(UNEXPECTED);
    leaveNameForReload(run);
    return stopped(written, { cause: 'unexpected', restored: run.isFinal, repairCanGoOn: false });
  }
}

/** The steps of the module comment. No `await` between R10 and the renames of R11. */
async function swapAndHandOver<Connection>(
  run: Run<Connection>,
  written: WrittenMarker,
): Promise<RestoreOutcome> {
  const { options, scope, start, database, report, reportDatabaseError } = run;
  const { swap } = options;
  const { marker, protection } = written;

  const closing = closeBeforeSwap({
    safetyBackupConnection: written.safetyBackupConnection,
    reportError: (error) => report({ ...databaseStartReport(error), step: 'R10' }),
    scope,
  });
  if (closing.outcome === 'restart-required') {
    return stopped(written, { cause: 'live-connection', restored: false, repairCanGoOn: false });
  }

  const { files, source } = swap;
  const swapped = await swapRestoredData({ files, database, marker, source, report });
  if (
    swapped.status === 'restored' ||
    (swapped.status === 'restart-required' && swapped.restored)
  ) {
    // At once, before a step that could throw: the catch of `swapOrLock` then finds both done.
    run.isFinal = true;
    endBlockedNote(run);
  }
  switch (swapped.status) {
    case 'restored': {
      const result = start.handOver(swap.asOpenedDatabase(swapped.connection));
      if (!settle(run, written, result)) return refused(written, true);
      const missingFiles = marker.missingFiles.length;
      return { status: 'restored', missingFiles, started: result.started, protection };
    }
    case 'undone': {
      // Before the start, whose own migration would count that copy (`pruneSnapshots`).
      start.deleteCopyAfterUndo();
      const result = startDatabaseAfterRestore({
        start: swap.startDatabase,
        reportError: reportDatabaseError,
        scope,
      });
      if (!settle(run, written, result)) return refused(written, false);
      return { status: 'undone', check: swapped.check, started: result.started, protection };
    }
    case 'restart-required': {
      const { step: cause, restored } = swapped;
      const mayBeOpen = swapped.connectionMayBeOpen === true;
      const locked = lockForRestoreRecovery({ restartRequired: mayBeOpen, scope });
      if (restored) rememberFinishedRestore(scope);
      const repairCanGoOn = !requiresRestart(locked);
      if (repairCanGoOn) releaseLatch(run, written);
      // The step can have deleted the last name and still have reported an error.
      else leaveNameForReload(run);
      return stopped(written, { cause, restored, repairCanGoOn });
    }
  }
}

/**
 * The latch after a hand-over or a normal start. False if the slot refused it: whatever sits there was
 * opened next to this restore and may write into data that was moved away, so the slot is locked.
 */
function settle<Connection>(
  run: Run<Connection>,
  written: WrittenMarker,
  { outcome, strayConnection }: StartAfterRestoreResult,
): boolean {
  const isRefused = outcome === 'refused';
  if (isRefused) {
    lockForRestoreRecovery({ restartRequired: true, scope: run.scope });
    run.report(START_REFUSED);
  }
  if (isRefused || strayConnection) leaveNameForReload(run);
  else releaseLatch(run, written);
  return !isRefused;
}

const refused = (written: WrittenMarker, restored: boolean): RestoreOutcome =>
  stopped(written, { cause: 'start-refused', restored, repairCanGoOn: false });

function stopped(
  { protection }: WrittenMarker,
  end: Pick<
    Extract<RestoreOutcome, { readonly status: 'restart-required' }>,
    'cause' | 'restored' | 'repairCanGoOn'
  >,
): RestoreOutcome {
  return { status: 'restart-required', ...end, protection };
}

/** A failure is only reported: a later run in this process then asks for a restart. */
function releaseLatch<Connection>(run: Run<Connection>, { latch }: WrittenMarker): void {
  try {
    latch.release();
  } catch (error) {
    run.report({ ...databaseStartReport(error), step: 'release-latch' });
  }
}

/**
 * Creates `restore-check.started` if nothing sits there, so that after a JavaScript reload the start
 * asks the latch before it opens `data/home.db` (`restoreRecoveryNeed`). A failure is only reported.
 */
function leaveNameForReload<Connection>({ options, report }: Run<Connection>): void {
  const { files } = options.swap;
  try {
    const { checkStarted } = restorePaths(files.documentDirectory);
    if (files.fileStat.lstat(checkStarted) === null) files.createEmptyFile(checkStarted);
  } catch (error) {
    report({ ...databaseStartReport(error), step: 'name-for-reload' });
  }
}

/** Its contract is not to throw; an error would come after the restored data is final. */
function endBlockedNote<Connection>({ options }: Run<Connection>): void {
  reportingThatNeverThrows(() => void options.blockedNote.end())(undefined);
}
