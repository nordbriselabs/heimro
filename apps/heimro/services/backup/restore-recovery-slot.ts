/**
 * What the runs of the start repair share within one JavaScript runtime (ADR-0046 §4 and §6): the
 * run in progress, so calls at the same time start one repair, what a failed run had already done with
 * the data, and whether a run undid a restore.
 *
 * It lives in a `globalThis` slot, like the database handle (`live-database-slot.ts`): Fast Refresh
 * re-imports modules and would reset a module variable. A JavaScript reload empties it; for that
 * there is the restart latch (ADR-0046 §5).
 */
import type { RestoreRecoveryNews } from './restore-recovery';
import type { RestoreRecoveryRunResult } from './run-restore-recovery';

/** The state of the start repair in one runtime. */
interface RestoreRecoverySlot {
  /** The run in progress, automatic or requested; null while none is. */
  running: Promise<RestoreRecoveryRunResult> | null;
  /**
   * What failed runs, or a running restore whose last steps failed (`rememberFinishedRestore`), did
   * with the data, until a run succeeds, or ends as `database-in-use` or `start-refused`, or a new
   * restore starts; see `resultInRuntime`.
   */
  untold: RestoreRecoveryNews | null;
  /** True once a run ended as `undone` or `entries-aside`, until the runtime ends (`undoneInRuntime`). */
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
 * Whether a run of this runtime undid a restore, or told of what one left. The start cleanup must then
 * not take a `restore-staging/` for a restore the user was not told about (ADR-0046 §6).
 */
export function undoneInRuntime(scope: RestoreRecoveryScope): boolean {
  return scope[SLOT_PROPERTY]?.undone ?? false;
}

/**
 * Forgets what failed runs did. A new restore calls it when it starts: the restore that memory speaks
 * of is then no longer the one a later run would report (`resultInRuntime`).
 */
export function forgetUntoldNews(scope: RestoreRecoveryScope): void {
  const slot = scope[SLOT_PROPERTY];
  if (slot !== undefined) slot.untold = null;
}

/**
 * Remembers that a running restore finished with the data, although one of its last steps failed: if
 * only `restore-check.started` is left, the repair finds nothing to do, and says "restored" by this
 * (`resultInRuntime`). The caller holds the data lock.
 */
export function rememberFinishedRestore(scope: RestoreRecoveryScope): void {
  slotOf(scope).untold = { status: 'restored' };
}

/** The slot of this runtime, created on first use. */
function slotOf(scope: RestoreRecoveryScope): RestoreRecoverySlot {
  return (scope[SLOT_PROPERTY] ??= { running: null, untold: null, undone: false });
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
  const slot = slotOf(scope);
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
 * `result`, seen together with the failed runs before it (ADR-0046 §6): if one of them set the
 * restored data aside, or finished the restore up to the last deletes, the run after it finds that
 * done and has nothing to tell by itself. It then reports what the failed run did: the user was told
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
    const inUse = result.failure === 'database-in-use' || result.failure === 'start-refused';
    slot.untold = inUse ? null : newsTogether(slot.untold, result.news ?? null);
    return result;
  }
  const { status } = result;
  const hasNews = status === 'restored' || status === 'undone' || status === 'entries-aside';
  const news = newsTogether(slot.untold, hasNews ? result : null);
  slot.untold = null;
  if (news !== null && news.status !== 'restored') slot.undone = true;
  return news === null ? result : { ...news, started: result.started };
}

/**
 * The later news, but entries that an earlier run set aside stay mentioned. Whether there is earlier
 * data to speak of (`noEarlierData`) is what the later run found.
 */
function newsTogether(
  earlier: RestoreRecoveryNews | null,
  later: RestoreRecoveryNews | null,
): RestoreRecoveryNews | null {
  if (later === null || earlier === null) return later ?? earlier;
  if (later.status !== 'undone' || earlier.status === 'restored') return later;
  const wereNamed = earlier.status === 'entries-aside' || earlier.entriesAside;
  return { ...later, entriesAside: wereNamed || later.entriesAside };
}
