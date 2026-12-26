/**
 * A run of the start repair (ADR-0046 §2): finishes or undoes an interrupted restore under the data
 * lock, behind the crash guard (§3) and the restart latch (§5), and leaves the outcome in the
 * database slot. The app starts one by itself (`runRestoreRecovery`), the user asks for more with
 * "Erneut versuchen" (`retryRestoreRecovery`, §4); one runs at a time (`restore-recovery-slot.ts`).
 * Pure over injected dependencies; `expo-restore-recovery.ts` wires the real ones.
 *
 * The order is the protection: placeholder in the slot and data lock, wait for the notice, guard
 * file, native module and latch, repair, database start, latch released, guard file deleted. The
 * repair itself opens no database (ADR-0055 §3); the normal database start opens it once after it.
 *
 * What stays behind after each end:
 *
 * | End of the run                             | Latch        | Guard file          |
 * | ------------------------------------------ | ------------ | ------------------- |
 * | slot in use, or build not readable         | not asked    | not touched         |
 * | stopped by the guard                       | not asked    | as the run found it |
 * | latch held by an earlier run               | stays held   | as the run found it |
 * | module or latch call failed                | not released | deleted             |
 * | repair ran, no stray connection            | released     | deleted             |
 * | repair ran, a connection may still be open | stays held   | deleted             |
 *
 * In the last row the run also creates `restore-check.started` if it is gone, so that a start after a
 * JavaScript reload asks the latch before it opens `data/home.db` (`name-for-reload.ts`).
 *
 * A run stopped by the guard, or by a held latch, did no repair step. It proves nothing, so it must
 * not change the count of the runs that crashed (ADR-0046 §3): if the old guard file was deleted
 * but the new one could not be written, the earlier count is put back. The guard never stops a run
 * the user asked for. Such a run counts the same way; at the limit the file stays as it is until
 * the run ends.
 *
 * **Logs.** Only fixed `name`, `code` and `step` through `report`, never a path or native text.
 */
import { lockForRestoreRecovery } from '../database/hold-restore-recovery-failed';
import { heldDatabase, type SlotScope } from '../database/live-database-slot';
import {
  isReplaceable,
  requiresRestart,
  startDatabaseAfterRestore,
} from '../database/start-after-restore';
import type { StartedDatabase } from '../database/start-database';
import { reportingThatNeverThrows, type ReportError } from '../report-safely';
import { settledWithin } from '../settled-within';
import type { ReportBackup } from './backup-service';
import type { DataLock } from './data-lock';
import { leaveNameForReload } from './name-for-reload';
import { takeRestoreLatch, type RestoreLatch } from './restore-latch';
import {
  recoverInterruptedRestore,
  type RestoreRecoveryFailure,
  type RestoreRecoveryNews,
  type RestoreRecoveryOptions,
} from './restore-recovery';
import {
  enterRecoveryGuard,
  leaveRecoveryGuard,
  putBackRecoveryGuard,
  type RecoveryGuardOptions,
  type RecoveryTrigger,
} from './restore-recovery-guard';
import {
  joinOrStartRecovery,
  runningRecovery,
  type RestoreRecoveryScope,
} from './restore-recovery-slot';
import type { GuardFile } from './start-cleanup-guard';

/** How long the run waits for the notice after it got the data lock (ADR-0046 §2 step 2). */
export const NOTICE_WAIT_CAP_MS = 5_000;

/** What the repair itself needs, built only once the latch is taken. */
export type RestoreRepair = Omit<RestoreRecoveryOptions, 'report' | 'unreadableHeader'>;

/** What `runRestoreRecovery` needs. */
export interface RunRestoreRecoveryOptions {
  /** The app's data lock; the run holds it to its end, with writes blocked. */
  readonly lock: Pick<DataLock, 'runExclusive'>;
  /** Settles once the notice about the repair is drawn. */
  readonly noticeDrawn: Promise<void>;
  /** `restore-recovery.started` (`RESTORE_RECOVERY_GUARD_FILE`), without native modules of ours. */
  readonly guardFile: GuardFile;
  /** The identifier of the installed app build, for the guard. May throw. */
  readonly build: () => string;
  /** Loads the native module and returns its latch (`loadRestoreLatch`). May throw. */
  readonly loadLatch: () => RestoreLatch;
  /** Builds the adapters of the repair, which load `FileStat`. Changes nothing itself. May throw. */
  readonly loadRepair: () => RestoreRepair;
  /**
   * Runs the normal database start, once after the repair (`startDatabase`). `markersLeft` are the
   * markers this repair could not delete, and `data.previous` if it could not set that folder aside; that
   * start tolerates them. Usually none.
   */
  readonly startDatabase: (markersLeft: readonly string[]) => StartedDatabase;
  /**
   * Deletes the note of a blocked restore, whatever it holds. Called once the repair finished a
   * restore, or may have: a power loss can have brought the note back, and it speaks of the data that
   * was replaced. So also after `entries-aside`, when restored data may be open. After `undone` the
   * earlier data is back, and the note stays. An error of it is dropped.
   */
  readonly endBlockedNote: () => void;
  /** Receives an error that `startDatabase` throws against its contract. */
  readonly reportDatabaseError: ReportError;
  /** Receives every failure of the run, for logs in development builds only. */
  readonly report: ReportBackup;
  /** Where the slots of the database and of the repair live; `globalThis` in the app. */
  readonly scope?: SlotScope & RestoreRecoveryScope;
}

/** The step a run failed at; a fixed identifier. */
export type RestoreRecoveryRunFailure =
  /** The slot held a connection or required a restart; nothing was touched, the slot neither. */
  | 'database-in-use'
  /** The build could not be read, so no run could be counted; nothing was touched. */
  | 'read-build'
  /** The crash guard stopped the run; nothing was loaded, changed or opened. */
  | 'crash-guard'
  /** The native module could not be loaded; nothing was repaired. */
  | 'load-latch'
  /** Whether the latch is held is not known; nothing was repaired. */
  | 'take-latch'
  /** An earlier runtime or run of this process holds the latch; nothing was repaired. */
  | 'latch-held'
  /** The adapters of the repair could not be built; nothing was repaired. */
  | 'load-repair'
  /** Repair or database start threw, against their contract; a connection may be open. */
  | 'unexpected'
  /** The repair ended, but the slot was in use, so the database start was refused. */
  | 'start-refused'
  /** A step of the repair (`recoverInterruptedRestore`). */
  | RestoreRecoveryFailure;

/** How a run ended. `started` is what the database slot holds now. */
export type RestoreRecoveryRunResult =
  /**
   * What happened to the data, `repaired` and `not-needed` with nothing to tell the user. It does not
   * say that the database opened: `started` can still be a failed start (safe mode), so the app shows
   * its status as well.
   */
  | ((RestoreRecoveryNews | { readonly status: 'repaired' | 'not-needed' }) & {
      readonly started: StartedDatabase;
    })
  | {
      readonly status: 'failed';
      readonly failure: RestoreRecoveryRunFailure;
      /** What the repair did with the data before it failed (`RestoreRecoveryOutcome.news`), if anything. */
      readonly news?: RestoreRecoveryNews;
      /**
       * True if the crash guard stopped the run. The start cleanup must then not be requested on
       * this start: it loads the same native module (ADR-0046 §2).
       */
      readonly stoppedByGuard: boolean;
      /** True if only closing the app completely helps; no repair may run in this process. */
      readonly restartRequired: boolean;
      readonly started: StartedDatabase;
    };

/** What "Erneut versuchen" led to: the result of a run, or why none was started. */
export type RestoreRecoveryRetryResult =
  | RestoreRecoveryRunResult
  | {
      readonly status: 'not-started';
      /**
       * `restart-required`: only closing the app completely helps. `no-failed-repair`: there is
       * nothing to try again, for example because an earlier run succeeded.
       */
      readonly reason: 'restart-required' | 'no-failed-repair';
      /** What the database slot holds, unchanged; undefined before the first start. */
      readonly started: StartedDatabase | undefined;
    };

type FailedRun = Extract<RestoreRecoveryRunResult, { readonly status: 'failed' }>;

/** What a run that took the latch leaves behind. */
interface RepairResult {
  readonly result: RestoreRecoveryRunResult;
  /** True if a connection may be open that is not the app's one usable handle in the slot. */
  readonly strayConnection: boolean;
}

/** Name and code reported for a failure of the run itself; the step tells which. */
const RUN_FAILED = { name: 'RestoreRecoveryRunFailed', code: 'restoreRecoveryRunFailed' } as const;

/**
 * The automatic run at app start. Requests the data lock at once and, in the same synchronous step,
 * puts `restore-recovery-failed` into the slot, so nothing opens `data/home.db` meanwhile. Under
 * the lock it runs the steps of the module comment. The promise never rejects.
 *
 * If the slot holds a connection or requires a restart, nothing runs and nothing is touched. That
 * is checked before the placeholder, which must not replace such a start, and again under the lock,
 * right before the guard.
 *
 * A call while a run is in progress starts nothing and gets that run's result; its `options` are
 * then not used. A call after it is a run of its own: the caller starts one per runtime, and only
 * if `restoreRecoveryNeed` says `needed`.
 */
export function runRestoreRecovery(
  options: RunRestoreRecoveryOptions,
): Promise<RestoreRecoveryRunResult> {
  return joinOrStart(options, 'automatic');
}

/**
 * "Erneut versuchen" (ADR-0046 §4): runs the repair again from the state it finds, also if the
 * crash guard stopped the automatic run or the guard file cannot be written. Unlike the automatic
 * run, it goes on if the header of a database cannot be read (ADR-0055 §3).
 *
 * Starts only if the slot holds `restore-recovery-failed` without `restartRequired`. It reads that
 * from the slot, not from an earlier result: other code can require the restart as well. After a
 * JavaScript reload the slot knows nothing of a connection that may be open; the run then finds the
 * latch held, touches nothing and asks for the restart.
 *
 * A call while a run is in progress, also the automatic one, starts nothing and gets that run's
 * result; its `options` are then not used. The promise never rejects.
 */
export function retryRestoreRecovery(
  options: RunRestoreRecoveryOptions,
): Promise<RestoreRecoveryRetryResult> {
  const scope = options.scope ?? globalThis;
  // Asked first: near its end, a run in progress has already replaced the failed start.
  if (runningRecovery(scope) === null) {
    const started = heldDatabase(scope);
    const reason = whyNoRetry(started);
    if (reason !== null) {
      void settlingAlways(options.noticeDrawn);
      return Promise.resolve({ status: 'not-started', reason, started });
    }
  }
  return joinOrStart(options, 'requested');
}

/** Why "Erneut versuchen" starts nothing with `held` in the slot, or null if it may start. */
function whyNoRetry(
  held: StartedDatabase | undefined,
): 'restart-required' | 'no-failed-repair' | null {
  if (held?.status.kind !== 'failed') return 'no-failed-repair';
  if (held.status.restartRequired) return 'restart-required';
  return held.status.reason === 'restore-recovery-failed' ? null : 'no-failed-repair';
}

/** Joins the run in progress, or starts one. */
function joinOrStart(
  options: RunRestoreRecoveryOptions,
  trigger: RecoveryTrigger,
): Promise<RestoreRecoveryRunResult> {
  // At once, not under the lock: a rejection before that, or of a joining call, is handled too.
  const noticeDrawn = settlingAlways(options.noticeDrawn);
  return joinOrStartRecovery(() => {
    const run = createRun({ ...options, noticeDrawn }, trigger);
    const inUse = run.startInUse();
    if (inUse !== null) return Promise.resolve(run.refused('database-in-use', inUse));
    run.holdFailed(false);
    return options.lock.runExclusive(() => run.underLock(), { blocksWrites: true });
  }, options.scope ?? globalThis);
}

/** A signal that rejects says as little about the notice as one that settles, so it settles. */
function settlingAlways(signal: Promise<void>): Promise<void> {
  return signal.catch(() => undefined);
}

/** The steps of one run over `options`; none of them throws. `noticeDrawn` must never reject. */
function createRun(options: RunRestoreRecoveryOptions, trigger: RecoveryTrigger) {
  const scope = options.scope ?? globalThis;
  const report: ReportBackup = (entry) =>
    reportingThatNeverThrows(() => options.report(entry))(entry);
  const reportStep = (step: string): void => report({ ...RUN_FAILED, step });

  /** What the slot holds if it must not be replaced, or null. */
  function startInUse(): StartedDatabase | null {
    const held = heldDatabase(scope);
    return held === undefined || isReplaceable(held) ? null : held;
  }

  const holdFailed = (restartRequired: boolean): StartedDatabase =>
    lockForRestoreRecovery({ restartRequired, scope });

  /** Ends the run as failed, with `restore-recovery-failed` in the slot. */
  function failed(failure: RestoreRecoveryRunFailure, restartRequired: boolean): FailedRun {
    const started = holdFailed(restartRequired);
    return {
      status: 'failed',
      failure,
      stoppedByGuard: failure === 'crash-guard',
      restartRequired: requiresRestart(started),
      started,
    };
  }

  /** Like `failed`, for a failure that nothing else reported. */
  function failedHere(failure: RestoreRecoveryRunFailure, restartRequired = false): FailedRun {
    const result = failed(failure, restartRequired);
    reportStep(failure);
    return result;
  }

  /** Ends the run as failed and leaves the slot as it is. */
  function refused(
    failure: 'database-in-use' | 'start-refused',
    started: StartedDatabase,
    strayConnection = false,
  ): FailedRun {
    reportStep(failure);
    return {
      status: 'failed',
      failure,
      stoppedByGuard: false,
      restartRequired: strayConnection || requiresRestart(started),
      started,
    };
  }

  async function underLock(): Promise<RestoreRecoveryRunResult> {
    await settledWithin(options.noticeDrawn, NOTICE_WAIT_CAP_MS);

    const inUse = startInUse();
    if (inUse !== null) return refused('database-in-use', inUse);

    let build: string;
    try {
      build = options.build();
    } catch {
      return failedHere('read-build');
    }
    const guard: RecoveryGuardOptions = {
      file: options.guardFile,
      build,
      reportError: ({ name, code, step }) => report({ name, code, step }),
    };
    const entry = enterRecoveryGuard({ ...guard, trigger });
    if (!entry.mayRun) {
      // Never `leaveRecoveryGuard`: it would delete the count at the limit, and the crashes would
      // start again. At the limit the entry changed nothing, so this changes nothing either.
      putBackRecoveryGuard(entry, guard);
      return failedHere('crash-guard');
    }

    const latch = takeRestoreLatch(options.loadLatch);
    if (latch === 'latch-held') {
      const result = failedHere(latch, true);
      putBackRecoveryGuard(entry, guard);
      return result;
    }
    if (latch === 'load-latch' || latch === 'take-latch') {
      const result = failedHere(latch);
      leaveRecoveryGuard(guard);
      return result;
    }

    // From here on this run holds the latch, so it is the one that may release it.
    const { result, strayConnection } = await repairAndStart();
    if (!strayConnection) release(latch);
    leaveRecoveryGuard(guard);
    return result;
  }

  /** A failure is only reported: a later run in this process then asks for a restart. */
  function release(latch: RestoreLatch): void {
    try {
      latch.release();
    } catch {
      reportStep('release-latch');
    }
  }

  /** If the latch has to stay held, the repair may have deleted every name that leads to it. */
  async function repairAndStart(): Promise<RepairResult> {
    let repair: RestoreRepair;
    try {
      repair = options.loadRepair();
    } catch {
      return afterFailure(failedHere('load-repair'));
    }
    const end = await repairWith(repair);
    if (end.strayConnection) leaveNameForReload(repair.files, report);
    return end;
  }

  async function repairWith(repair: RestoreRepair): Promise<RepairResult> {
    try {
      const unreadableHeader = trigger === 'requested' ? 'no-number' : 'refuse';
      const outcome = await recoverInterruptedRestore({ ...repair, unreadableHeader, report });
      // `repaired` too: the restored data can have won without a readable marker. In doubt a note is
      // deleted, which costs the user at most one more restart.
      const ended = outcome.status === 'failed' ? outcome.news?.status : outcome.status;
      if (ended === 'restored' || ended === 'repaired' || ended === 'entries-aside') {
        reportingThatNeverThrows(() => options.endBlockedNote())(undefined);
      }
      if (outcome.status === 'failed') {
        const result = failed(outcome.failure, false);
        return afterFailure(outcome.news === null ? result : { ...result, news: outcome.news });
      }
      const { markersLeft = [], ...told } = outcome;
      const start = startDatabaseAfterRestore({
        start: () => options.startDatabase(markersLeft),
        reportError: options.reportDatabaseError,
        scope,
      });
      const { started, strayConnection } = start;
      // `refused` is no success, whatever `strayConnection` says: the slot holds another start.
      const result =
        start.outcome === 'refused'
          ? refused('start-refused', started, strayConnection)
          : { ...told, started };
      return { result, strayConnection };
    } catch {
      return afterFailure(failedHere('unexpected', true));
    }
  }

  return { startInUse, holdFailed, refused, underLock };
}

/** After a failed repair, `restartRequired` says exactly that a connection may still be open. */
function afterFailure(result: FailedRun): RepairResult {
  return { result, strayConnection: result.restartRequired };
}
