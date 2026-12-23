/**
 * "Erneut versuchen" of safe mode (ADR-0011 point 7, as amended by ADR-0012 amendment 4): closes
 * the connection the failed start holds, releases the database slot and runs the database start
 * again. Pure over injected dependencies, so Jest runs it with fakes; `live-database.ts` wires
 * the real ones.
 *
 * `home.db` is never open twice (ADR-0012 amendment 1): the retry starts again only after the held
 * connection closed. expo-sqlite keeps a connection whose close failed in its cache and would hand
 * it out again for the same path, so after a failed close only a full restart of the app helps.
 */
import type { DataLock } from '../backup/data-lock';
import { reportingThatNeverThrows, type ReportError } from '../report-safely';
import { CLOSED, tryClose } from './close-connection';
import { holdRestoreRecoveryFailed } from './hold-restore-recovery-failed';
import {
  heldDatabase,
  holdDatabase,
  releaseDatabase,
  replaceHeldDatabase,
  type SlotScope,
} from './live-database-slot';
import type { RestoreRecoveryNeed } from './restore-recovery-need';
import { retryCanHelp, safeModeFailureOf, type SafeModeFailure } from './safe-mode-message';
import type { StartedDatabase } from './start-database';

/**
 * How a retry ended. Every outcome but `repair-needed` and `not-in-safe-mode` carries the failure the
 * slot holds afterwards, so the screen builds its message from it (`safeModeMessageKeys`).
 */
export type DatabaseStartRetryOutcome =
  /**
   * The start ran again. `failure` is null if it reached `ready`, which leaves safe mode;
   * otherwise safe mode stays with the new failure.
   */
  | { readonly kind: 'retried'; readonly failure: SafeModeFailure | null }
  /**
   * Nothing was started: an interrupted restore has to be repaired first (ADR-0046 §1). The held
   * connection is closed, and the slot holds `restore-recovery-failed`, so nothing opens `home.db`
   * before the caller ran the repair (`runLiveRestoreRecovery`).
   */
  | { readonly kind: 'repair-needed' }
  /**
   * Nothing was started; only a full restart of the app helps. `status-requires-restart`: the
   * held status has `restartRequired`: a ROLLBACK failed, an earlier retry could not close the
   * connection, or one may still be open after a restore that could not be finished
   * (`hold-restore-recovery-failed.ts`). `close-failed`: closing the held connection failed, so it
   * may still be open; the slot now holds the status with `restartRequired`, so every later retry
   * is refused too.
   */
  | {
      readonly kind: 'restart-required';
      readonly cause: 'status-requires-restart' | 'close-failed';
      readonly failure: SafeModeFailure;
    }
  /**
   * Nothing was started: a second start cannot fix the held failure (`retryCanHelp`), so the
   * screen offers no retry for it.
   */
  | { readonly kind: 'retry-cannot-help'; readonly failure: SafeModeFailure }
  /**
   * Nothing was started: the slot holds no failed start. Either the database is ready (an
   * earlier retry succeeded), or no start ran yet, which is `startDatabaseOnce`'s job.
   */
  | { readonly kind: 'not-in-safe-mode' };

/** What `createDatabaseStartRetry` needs. */
export interface DatabaseStartRetryDeps {
  /** Runs the database start (`startDatabase` with its platform dependencies). */
  readonly start: () => StartedDatabase;
  /**
   * Whether an interrupted restore has to be repaired first (`restoreRecoveryNeed`), asked anew by
   * every retry. Never throws.
   */
  readonly recoveryNeed: () => RestoreRecoveryNeed;
  /**
   * The app's data lock: the retry waits for a backup, restore, support data write or start
   * cleanup that holds it, and none of them runs while the slot is swapped.
   */
  readonly lock: Pick<DataLock, 'runExclusive'>;
  /** Receives a failed close and an error of `start`, for logs in development builds only. */
  readonly reportError: ReportError;
  /** Where the slot lives; `globalThis` in the app. */
  readonly scope?: SlotScope;
}

/** Retries the database start; see `createDatabaseStartRetry`. */
export type DatabaseStartRetry = () => Promise<DatabaseStartRetryOutcome>;

/**
 * The retry of safe mode. A call while a retry of the same function runs joins it and gets its
 * outcome, so two taps never start the database twice. Each retry runs under the data lock and
 * blocks writes while it holds it: the database is swapped under it.
 *
 * Under the lock, in one synchronous step, so no other code sees the slot empty:
 * 1. Refuse unless the slot holds a failed start (`not-in-safe-mode`), if that status has
 *    `restartRequired`, or if a retry cannot help it (`retryCanHelp`).
 * 2. Close the held connection, if any. If `close()` throws, start nothing and mark the held
 *    status `restartRequired`.
 * 3. Ask whether an interrupted restore has to be repaired. If so, start nothing and lock the slot
 *    for the repair (`repair-needed`). If that is not known, start nothing either and hold a failed
 *    `unexpected` status, so the user can retry.
 * 4. Release the slot, run the start and hold its result. If `start` throws, hold a failed
 *    `unexpected` status without a connection, so the slot never stays empty.
 *
 * The slot is updated before `reportError` runs, and an error `reportError` throws is dropped:
 * a failing logger must never leave the slot empty or unmarked.
 */
export function createDatabaseStartRetry(deps: DatabaseStartRetryDeps): DatabaseStartRetry {
  // Every report of the retry goes through this wrapper, so the steps below may call it directly.
  const guarded = { ...deps, reportError: reportingThatNeverThrows(deps.reportError) };
  let running: Promise<DatabaseStartRetryOutcome> | null = null;
  return () => {
    if (running !== null) return running;
    const retry = deps.lock
      .runExclusive(() => Promise.resolve(retryHeldStart(guarded)), { blocksWrites: true })
      .finally(() => {
        running = null;
      });
    running = retry;
    return retry;
  };
}

/** Steps 1 to 4 of `createDatabaseStartRetry`, synchronous. */
function retryHeldStart(deps: DatabaseStartRetryDeps): DatabaseStartRetryOutcome {
  const scope = deps.scope ?? globalThis;
  const held = heldDatabase(scope);
  const failure = held === undefined ? null : safeModeFailureOf(held);
  if (held === undefined || failure === null) return { kind: 'not-in-safe-mode' };
  if (failure.status.restartRequired) {
    return { kind: 'restart-required', cause: 'status-requires-restart', failure };
  }
  if (!retryCanHelp(failure.status)) return { kind: 'retry-cannot-help', failure };

  const close = held.connection === null ? CLOSED : tryClose(held.connection);
  if (!close.closed) {
    const marked: SafeModeFailure = {
      ...failure,
      status: { ...failure.status, restartRequired: true },
    };
    releaseDatabase(scope);
    holdDatabase({ ...held, status: marked.status }, scope);
    deps.reportError(close.error);
    return { kind: 'restart-required', cause: 'close-failed', failure: marked };
  }
  const need = deps.recoveryNeed();
  releaseDatabase(scope);
  if (need === 'needed') {
    // The slot is empty here, so the lock names no connection and requires no restart.
    holdRestoreRecoveryFailed({ restartRequired: false, scope });
    return { kind: 'repair-needed' };
  }
  if (need === 'unknown') {
    holdDatabase(UNEXPECTED_START, scope);
    return { kind: 'retried', failure: safeModeFailureOf(UNEXPECTED_START) };
  }
  const started = startAndHold(deps, scope);
  return { kind: 'retried', failure: safeModeFailureOf(started) };
}

/**
 * A failed start that opened nothing: what the slot holds if `deps.start` threw, or if nobody knows
 * whether an interrupted restore has to be repaired first. One object, so a retry that ends like the
 * start before it changes nothing for the screens (`renewLiveDataAccess`).
 */
export const UNEXPECTED_START: StartedDatabase = Object.freeze({
  status: Object.freeze({
    kind: 'failed',
    reason: 'unexpected',
    restartRequired: false,
    storageFull: false,
    bytesNeeded: null,
  } as const),
  connection: null,
  dataFolder: null,
});

/**
 * Runs `deps.start` and holds its result in the slot, or `UNEXPECTED_START` if it threw.
 * `startDatabase` never throws, so only its wiring can, before anything was opened.
 *
 * What the slot holds stays there until `start` returned and is then replaced in one step, so the
 * caller makes sure that it names no open connection. `deps.reportError` must never throw.
 */
export function startAndHold(
  deps: Pick<DatabaseStartRetryDeps, 'start' | 'reportError'>,
  scope: SlotScope,
): StartedDatabase {
  let started: StartedDatabase;
  try {
    started = deps.start();
  } catch (error) {
    replaceHeldDatabase(UNEXPECTED_START, scope);
    deps.reportError(error);
    return UNEXPECTED_START;
  }
  replaceHeldDatabase(started, scope);
  return started;
}
