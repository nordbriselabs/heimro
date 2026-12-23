/**
 * What the runs of the start repair share within one JavaScript runtime (ADR-0046 §4 and §6): the
 * run in progress, so calls at the same time start one repair, whether a failed run had already
 * finished the restore, and whether a run undid it.
 *
 * It lives in a `globalThis` slot, like the database handle (`live-database-slot.ts`): Fast Refresh
 * re-imports modules and would reset a module variable. A JavaScript reload empties it; for that
 * there is the restart latch (ADR-0046 §5).
 */
import type { RestoreRecoveryRunResult } from './run-restore-recovery';

/** The state of the start repair in one runtime. */
interface RestoreRecoverySlot {
  /** The run in progress, automatic or requested; null while none is. */
  running: Promise<RestoreRecoveryRunResult> | null;
  /**
   * True from a run that failed in P3 until a run succeeds, or ends as `database-in-use` or
   * `start-refused`, or a new restore starts; see `resultInRuntime`.
   */
  failedInLastStep: boolean;
  /** True once a run ended as `undone`, until the runtime ends; see `undoneInRuntime`. */
  undone: boolean;
}

/** The `globalThis` property of the slot. Named for the app, so no library can collide with it. */
const SLOT_PROPERTY = '__nordbriseHeimroRestoreRecovery';

declare global {
  /** The start repair of this JavaScript runtime; see `restore-recovery-slot.ts`. */
  var __nordbriseHeimroRestoreRecovery: RestoreRecoverySlot | undefined;
}

/** Where the slot lives: `globalThis` in the app, a plain object in tests. */
export type RestoreRecoveryScope = Partial<Pick<typeof globalThis, typeof SLOT_PROPERTY>>;

/** The run in progress in this runtime, or null. */
export function runningRecovery(
  scope: RestoreRecoveryScope,
): Promise<RestoreRecoveryRunResult> | null {
  return scope[SLOT_PROPERTY]?.running ?? null;
}

/**
 * Whether a run of this runtime undid a restore. It can leave `restore-staging/`, which the start
 * cleanup must then not take for a restore the user was not told about (ADR-0046 §6).
 */
export function undoneInRuntime(scope: RestoreRecoveryScope): boolean {
  return scope[SLOT_PROPERTY]?.undone ?? false;
}

/**
 * Forgets that a run failed in P3. A new restore calls it when it starts: the finished restore that
 * memory speaks of is then no longer the one a later run would report (`resultInRuntime`).
 */
export function forgetFailedLastStep(scope: RestoreRecoveryScope): void {
  const slot = scope[SLOT_PROPERTY];
  if (slot !== undefined) slot.failedInLastStep = false;
}

/**
 * Returns the run in progress, or calls `start` and keeps its run until it settles. Every caller
 * gets the same promise, so the same result. The promise of `start` should never reject; if it does
 * all the same, its callers get the rejection, and the next call starts a new run.
 */
export function joinOrStartRecovery(
  start: () => Promise<RestoreRecoveryRunResult>,
  scope: RestoreRecoveryScope,
): Promise<RestoreRecoveryRunResult> {
  const slot = (scope[SLOT_PROPERTY] ??= {
    running: null,
    failedInLastStep: false,
    undone: false,
  });
  if (slot.running !== null) return slot.running;
  const run = start().then(
    (result) => {
      slot.running = null;
      return resultInRuntime(slot, result);
    },
    (error: unknown) => {
      slot.running = null;
      throw error;
    },
  );
  slot.running = run;
  return run;
}

/**
 * `result`, seen together with the failed runs before it (ADR-0046 §6): P3 deletes the marker and
 * then `restore-check.started`. If only the second delete failed, the restored data is final and
 * the next run finds nothing to do. It then reports `restored`, not `not-needed`: the user was told
 * that the restore had not finished.
 *
 * Failures in between change nothing. The memory ends with the first run that succeeds, and with a
 * run that found the slot in use: from then on the database is another start's.
 */
function resultInRuntime(
  slot: RestoreRecoverySlot,
  result: RestoreRecoveryRunResult,
): RestoreRecoveryRunResult {
  if (result.status === 'failed') {
    if (result.failure === 'P3') slot.failedInLastStep = true;
    if (result.failure === 'database-in-use' || result.failure === 'start-refused') {
      slot.failedInLastStep = false;
    }
    return result;
  }
  const finishedBefore = slot.failedInLastStep;
  slot.failedInLastStep = false;
  if (result.status === 'undone') slot.undone = true;
  return result.status === 'not-needed' && finishedBefore
    ? { ...result, status: 'restored' }
    : result;
}
