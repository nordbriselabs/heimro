/**
 * The start of a restore: the checks before R0, and R0 itself (ADR-0012 §4, ADR-0035 §1,
 * ADR-0046 §5). `beginRestore` runs the restore only if nothing speaks against it, and gives back
 * every lock on every way out.
 *
 * The order is the protection. Nothing is changed before step 3:
 * 1. The open-save guard: no save of a file is open. It waits for the last step of an ended save.
 * 2. The data lock, with writes blocked. Under it, in one synchronous step with the cleanup:
 *    the database slot, then the data folder if the start could not check it (#390), then the
 *    JavaScript runtimes of this process, then the restart latch. Read here and never earlier, since
 *    the operation before can have changed each of them.
 * 3. The leftover cleanup of R0 (`runDataOperation`), which also refuses a restore marker.
 * 4. The restore.
 *
 * Whether a second connection to `data/home.db` can be open is asked in three places, and none
 * replaces another: the slot knows the connections of this runtime that could not be shown closed;
 * the runtime count, that an earlier runtime existed; the latch, a connection that a repair left
 * open and the slot does not name.
 *
 * Pure over injected dependencies. `restore-to-marker.ts` runs it as its R0. A restore without existing
 * data has its own start here, `beginRestoreWithoutData`.
 */
import { dataFolderIsInPlace } from '../database/data-folder';
import { heldDatabase, type SlotScope } from '../database/live-database-slot';
import { databaseLayout } from '../database/paths';
import { namesNeedRecovery, restoreRecoveryNeed } from '../database/restore-recovery-need';
import type { StartedDatabase } from '../database/start-database';
import type { FileSaveGuard } from '../files/file-save-guard';
import { reportingThatNeverThrows, type ReportError } from '../report-safely';
import { CANCELLED } from './backup-service';
import type { DataLock } from './data-lock';
import { runDataOperation, type DataOperationOutcome } from './data-operation';
import { earlierRuntime, type RuntimeCount } from './earlier-runtime';
import { LeftoverCleanupFailedError, type LeftoverCleanupOptions } from './leftover-cleanup';
import { isDataMissing } from './missing-data-look';
import type { RestoreLatch } from './restore-latch';
import type { RestoreRecoveryFiles } from './restore-recovery';
import { forgetUntoldNews, type RestoreRecoveryScope } from './restore-recovery-slot';

/** What `beginRestore` needs. */
export interface BeginRestoreOptions {
  /** The app's open-save guard (`appFileSaveGuard`). */
  readonly guard: Pick<FileSaveGuard, 'startRestore' | 'finishRestore' | 'whenEndedStepsSettled'>;
  /** The app's data lock (`appDataLock`). */
  readonly lock: DataLock;
  readonly cleanup: LeftoverCleanupOptions;
  /** Loads the native module and returns its count (`loadRuntimeCount`). May throw. */
  readonly loadRuntimeCount: () => RuntimeCount;
  /** Loads the native module and returns its latch (`loadRestoreLatch`). May throw. */
  readonly loadLatch: () => RestoreLatch;
  /**
   * Cancels the start at once, also while it waits for a save or for the data lock. Once the restore
   * itself runs, a cancel is its own.
   */
  readonly signal: Pick<AbortSignal, 'aborted' | 'addEventListener' | 'removeEventListener'>;
  /** Called at most once: the start now waits for the last step of an ended save. */
  readonly onWaitingForSave: () => void;
  /** Where the slots of the database and of the repair live; `globalThis` in the app. */
  readonly scope?: SlotScope & RestoreRecoveryScope;
}

/** Why a restore may not start, each a fixed identifier. */
export type RestoreStartRefusalReason =
  /**
   * A new photo or document is not saved yet: finish or cancel it (ADR-0035 §1). The guard does not
   * say which, so the message must fit both, and name both places where the user finds it (#476).
   */
  | 'photo-save-open'
  /** Another restore runs or is about to start. */
  | 'restore-running'
  /** No database start has run in this runtime, so one could still open `data/home.db`. */
  | 'database-not-started'
  /** The slot requires a full restart: a connection may be open that could not be shown closed. */
  | 'restart-required'
  /** An interrupted restore could not be finished; its repair comes first. */
  | 'restore-recovery-failed'
  /** The data folder is in a state that only the start-up recovery may touch. */
  | 'data-folder-unexpected'
  /**
   * Only `beginRestoreWithoutData`: the slot holds another start than `data-folder-unexpected`, so there
   * is data that only a normal restore may replace.
   */
  | 'data-not-missing'
  /**
   * Remains of an earlier restore are there, a marker included, that the start could not check or that
   * came after it: after a full restart the start-up recovery takes care of them.
   */
  | 'restore-recovery-needed'
  /** Neither the start nor this look could read the data folder, so nobody knows its state. */
  | 'data-folder-unknown'
  /**
   * An earlier runtime of this process may still have `data/home.db` open: a full restart helps. If
   * the answer is the same after one, more restarts do not help either, and nothing here can tell
   * (ADR-0046, addendum), so the message has to name a way out besides the restart.
   */
  | 'earlier-runtime'
  /** The latch is held: a repair of this process may have left a connection open. Restart. */
  | 'second-connection'
  /**
   * The native module could not be loaded or asked, so nobody knows whether a second connection is
   * open. Never "restart needed": after a restart it would usually fail again.
   */
  | 'process-state-unknown'
  /**
   * A restore marker or `data.previous/` exists that this start did not check: after a full restart the
   * start-up recovery finishes that restore.
   */
  | 'restore-marker';

type CleanupFailed = Extract<DataOperationOutcome<unknown>, { readonly status: 'cleanup-failed' }>;

/** The restore did not start, and `data/` is unchanged. */
export type RestoreStartRefusal =
  | { readonly status: 'refused'; readonly reason: RestoreStartRefusalReason }
  /** A leftover could not be removed; `code` and `failedSteps` as in `DataOperationOutcome`. */
  | ({ readonly status: 'refused'; readonly reason: 'cleanup-failed' } & Omit<
      CleanupFailed,
      'status'
    >);

/** How the start ended. */
export type BeginRestoreOutcome<T> =
  /** The restore ran; `value` is its result, whatever it says. */
  | { readonly status: 'done'; readonly value: T }
  /** Cancelled before the restore started; nothing was changed. */
  | typeof CANCELLED
  | RestoreStartRefusal;

/**
 * Runs `restore` if it may start, see the module comment. It gets what the slot held under the lock;
 * with a failed start, `connection` can be null.
 *
 * The data lock stays held, with writes blocked, and no save opens until `restore` settles. An error
 * of `restore` reaches the caller unchanged. `restore` must not call `runDataOperation` itself: the
 * lock is not re-entrant.
 */
export async function beginRestore<T>(
  options: BeginRestoreOptions,
  restore: (started: StartedDatabase) => Promise<T>,
): Promise<BeginRestoreOutcome<T>> {
  return withoutOpenSaves(options, () => runUnderLock(options, restore));
}

/** What `beginRestoreWithoutData` needs: no cleanup, but the files for its look. */
export interface BeginRestoreWithoutDataOptions extends Omit<BeginRestoreOptions, 'cleanup'> {
  readonly files: RestoreRecoveryFiles;
  /** Receives what kept the look from reading the state, for logs in development builds only. */
  readonly reportError: ReportError;
}

/**
 * `beginRestore` for a restore without existing data (ADR-0057 §1 and §2, R0): `restore` runs only if
 * the start ended as `data-folder-unexpected` and the device shows exactly that state now
 * (`isDataMissing`).
 *
 * **No leftover cleanup:** it would delete older backups and rename `pending.zip`. So nothing is changed
 * before `restore` runs. Everything else is as for `beginRestore`: open saves, the data lock with writes
 * blocked, an earlier runtime, and the look at the latch.
 */
export async function beginRestoreWithoutData<T>(
  options: BeginRestoreWithoutDataOptions,
  restore: (started: StartedDatabase) => Promise<T>,
): Promise<BeginRestoreOutcome<T>> {
  const { lock, signal } = options;
  const scope = options.scope ?? globalThis;
  let hasTurn = false;
  const underLock = async (): Promise<BeginRestoreOutcome<T>> => {
    // A start cancelled while it waited still gets its turn; its mark is long released.
    if (signal.aborted) return CANCELLED;
    hasTurn = true;
    const held = heldDatabase(scope);
    if (held === undefined) return refused('database-not-started');
    const reason = whyNotWithoutData(options, held);
    if (reason !== null) return refused(reason);
    forgetUntoldNews(scope);
    return { status: 'done', value: await restore(held) };
  };
  return withoutOpenSaves(options, () =>
    orCancelled(lock.runExclusive(underLock, { blocksWrites: true }), signal, () => !hasTurn),
  );
}

/** The checks of `beginRestoreWithoutData` under the data lock; they change nothing. */
function whyNotWithoutData(
  options: BeginRestoreWithoutDataOptions,
  held: StartedDatabase,
): RestoreStartRefusalReason | null {
  const startReason = whyStartRefusesWithoutData(held);
  if (startReason !== null) return startReason;
  const { files, reportError } = options;
  try {
    if (!isDataMissing(files, 'none')) {
      const needsRepair = namesNeedRecovery(files.list(files.documentDirectory));
      return needsRepair ? 'restore-recovery-needed' : 'data-folder-unexpected';
    }
  } catch (error) {
    reportingThatNeverThrows(reportError)(error);
    return 'data-folder-unknown';
  }
  return whyProcessRefuses(options);
}

/** Runs `run` once no save of a file is open, and lets none open until it settles. */
async function withoutOpenSaves<T>(
  options: Pick<BeginRestoreOptions, 'guard' | 'signal' | 'onWaitingForSave'>,
  run: () => Promise<BeginRestoreOutcome<T>>,
): Promise<BeginRestoreOutcome<T>> {
  const { guard, signal } = options;
  let toldWaiting = false;
  for (;;) {
    if (signal.aborted) return CANCELLED;
    const start = guard.startRestore();
    if (start.started) break;
    if (start.reason === 'save-open') return refused('photo-save-open');
    if (start.reason === 'restore-running') return refused('restore-running');
    if (!toldWaiting) options.onWaitingForSave();
    toldWaiting = true;
    await orCancelled(guard.whenEndedStepsSettled(), signal, () => true);
  }
  // No `await` since `startRestore`, so nothing can throw before the `finally` covers the mark.
  try {
    return await run();
  } finally {
    guard.finishRestore();
  }
}

/** R0 and the restore. The caller marked the restore as running. */
async function runUnderLock<T>(
  options: BeginRestoreOptions,
  restore: (started: StartedDatabase) => Promise<T>,
): Promise<BeginRestoreOutcome<T>> {
  const { lock, cleanup, signal } = options;
  const scope = options.scope ?? globalThis;
  let hasTurn = false;
  const run = runDataOperation(
    {
      kind: 'restore',
      lock,
      cleanup,
      heldStart: () => heldDatabase(scope),
      refuse: () => {
        // A start cancelled while it waited still gets its turn; its mark is long released.
        if (signal.aborted) return CANCELLED;
        hasTurn = true;
        const reason = whyRefused(options, heldDatabase(scope));
        return reason === null ? null : refused(reason);
      },
    },
    () => {
      const started = heldDatabase(scope);
      // `refuse` saw a start in this same synchronous step, so only a wiring error can empty it.
      if (started === undefined)
        throw new Error('the database slot was emptied during the cleanup');
      forgetUntoldNews(scope);
      return restore(started);
    },
  );
  const outcome = await orCancelled(run, signal, () => !hasTurn);
  switch (outcome.status) {
    case 'refused':
      return outcome.refusal;
    case 'restart-required':
      // `refuse` answered every state of the slot, so only a marker or `data.previous/` is left.
      return refused('restore-marker');
    case 'cleanup-failed':
      return { ...outcome, status: 'refused', reason: 'cleanup-failed' };
    default:
      return outcome;
  }
}

/**
 * Why `beginRestore` refuses every restore while the slot holds `started`, or null if the start itself
 * does not speak against one. `beginRestore` can still refuse for a reason outside the start, such as an
 * open save or an earlier runtime. Also asked by `restoreEndMessage`, so no text offers a restore that
 * this start already rules out.
 */
export function whyStartRefuses({ status }: StartedDatabase): RestoreStartRefusalReason | null {
  if (status.kind !== 'failed') return null;
  if (status.restartRequired) return 'restart-required';
  if (status.reason === 'restore-recovery-failed') return status.reason;
  if (status.reason === 'data-folder-unexpected') return status.reason;
  return null;
}

/**
 * `whyStartRefuses` for `beginRestoreWithoutData`. Null says nothing of the device yet: that asks
 * `isDataMissing`. No start passes both, so a restore is always of one kind only.
 */
export function whyStartRefusesWithoutData({
  status,
  connection,
}: StartedDatabase): RestoreStartRefusalReason | null {
  if (status.kind !== 'failed') return 'data-not-missing';
  if (status.restartRequired) return 'restart-required';
  if (status.reason === 'restore-recovery-failed') return status.reason;
  if (status.reason !== 'data-folder-unexpected' || connection !== null) return 'data-not-missing';
  return null;
}

/** The checks under the data lock; they change nothing. The slot first: it needs no native module. */
function whyRefused(
  options: BeginRestoreOptions,
  held: StartedDatabase | undefined,
): RestoreStartRefusalReason | null {
  if (held === undefined) return 'database-not-started';
  const startReason = whyStartRefuses(held);
  if (startReason !== null) return startReason;
  if (held.dataFolder === null) {
    const reason = whyDataFolderRefuses(options.cleanup);
    if (reason !== null) return reason;
  }
  return whyProcessRefuses(options);
}

/**
 * The look at the data folder that the start missed (#390), over the files of the cleanup, so both
 * see the same entries. Only reads. Without it, the cleanup or R9 could meet the remains of an
 * earlier restore that belong to the start-up recovery.
 */
function whyDataFolderRefuses({
  files,
  reportError,
}: LeftoverCleanupOptions): RestoreStartRefusalReason | null {
  const report = (error: unknown): void =>
    reportError(new LeftoverCleanupFailedError('data-folder-check', error));
  const need = restoreRecoveryNeed({ files, reportError: report });
  if (need === 'needed') return 'restore-recovery-needed';
  if (need === 'unknown') return 'data-folder-unknown';
  try {
    const layout = databaseLayout(files.documentDirectory);
    return dataFolderIsInPlace(files, layout) ? null : 'data-folder-unexpected';
  } catch (error) {
    report(error);
    return 'data-folder-unknown';
  }
}

/** Whether something in this process, outside the slot, may have `data/home.db` open. */
function whyProcessRefuses({
  loadRuntimeCount,
  loadLatch,
}: Pick<BeginRestoreOptions, 'loadRuntimeCount' | 'loadLatch'>): RestoreStartRefusalReason | null {
  try {
    // Asked here first, since `earlierRuntime` answers a failure with `possible` as well.
    const count = loadRuntimeCount();
    count.read();
    if (earlierRuntime(() => count) === 'possible') return 'earlier-runtime';
    // Only a look: R9 takes the latch for good. Nothing else runs in between.
    const latch = loadLatch();
    if (!latch.acquire()) return 'second-connection';
    latch.release();
    return null;
  } catch {
    return 'process-state-unknown';
  }
}

function refused(reason: RestoreStartRefusalReason): RestoreStartRefusal {
  return { status: 'refused', reason };
}

/** `work`, or `CANCELLED` as soon as `signal` aborts while `mayCancel` says yes. */
async function orCancelled<T>(
  work: Promise<T>,
  signal: BeginRestoreOptions['signal'],
  mayCancel: () => boolean,
): Promise<T | typeof CANCELLED> {
  let onAbort: () => void = () => undefined;
  const cancelled = new Promise<typeof CANCELLED>((resolve) => {
    onAbort = () => {
      if (mayCancel()) resolve(CANCELLED);
    };
  });
  signal.addEventListener('abort', onAbort);
  // An abort before the listener was there raises no event any more.
  if (signal.aborted) onAbort();
  try {
    return await Promise.race([work, cancelled]);
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}
