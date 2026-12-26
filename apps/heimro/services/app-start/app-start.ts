/**
 * The order of the app start (#304; ADR-0012 §5, ADR-0046 §1 and §2): first whether an interrupted
 * restore has to be repaired, then the repair behind its notice, then the database, the start
 * cleanup and the housekeeping round, and only then the screens. Pure over injected dependencies;
 * `live-app-start.ts` wires the real ones.
 *
 * What the root layout shows lives in a `globalThis` slot, like the other start states: Fast Refresh
 * re-runs modules and would reset a module variable. The screens read their data below that, so
 * nothing about the repair is lost when they are built anew.
 */
import { raiseInterruptedRestoreNotice, type RestoreNoticeScope } from '../backup/restore-notice';
import type {
  RestoreRecoveryRetryResult,
  RestoreRecoveryRunFailure,
  RestoreRecoveryRunResult,
} from '../backup/run-restore-recovery';
import type { RestoreRecoveryNeed } from '../database/restore-recovery-need';
import type { DatabaseStatus } from '../database/start-database';

/** What the root layout shows. */
export type AppStartPhase =
  /** Only the notice about the repair: no screen, no input. */
  | {
      readonly kind: 'repairing';
      /** The notice calls it once it is drawn; the repair waits for that. */
      readonly noticeDrawn: () => void;
    }
  /** The screens. The database slot holds a start, `ready` or failed. */
  | { readonly kind: 'started' };

/** What the app start needs. None of these throws, and no promise rejects. */
export interface AppStartDeps {
  /** Whether a repair has to run first (`restoreRecoveryNeed`). */
  readonly recoveryNeed: () => RestoreRecoveryNeed;
  /**
   * Puts a failed start into the empty database slot without opening anything, so no later call
   * opens `data/home.db` either.
   */
  readonly holdUnopenedStart: () => void;
  /**
   * Runs the repair (`runLiveRestoreRecovery`). Locks the database slot before it returns, so
   * nothing opens `data/home.db` meanwhile.
   */
  readonly runRepair: (noticeDrawn: Promise<void>) => Promise<RestoreRecoveryRunResult>;
  /** Runs a failed repair again because the user asked for it (`retryLiveRestoreRecovery`). */
  readonly retryRepair: (noticeDrawn: Promise<void>) => Promise<RestoreRecoveryRetryResult>;
  /** Resets the counters that speak of the data a restore replaced (`resetCountersOfReplacedData`). */
  readonly resetCountersOfReplacedData: () => void;
  /**
   * Hands the screens the data access over what the database slot holds, and starts the database if
   * the slot is empty (`renewLiveDataAccess`).
   */
  readonly renewDataAccess: () => void;
  /** Requests the start cleanup, once per runtime (`requestStartCleanup`). */
  readonly requestStartCleanup: () => void;
  /**
   * Requests the housekeeping round, once per runtime (`requestStartHousekeeping`). It checks for a
   * normal start and reads the newest stored time right away.
   */
  readonly requestStartHousekeeping: () => void;
}

/**
 * Why the app shows a message about the repair instead of the data (#305). `failure` is the step the
 * last run failed at, a fixed identifier for the support draft; null if none is known.
 */
export interface RepairProblem {
  /**
   * `failed`: trying again may help. `restart-required`: only closing the app completely does. The
   * restore need not have failed then, so the message must not say so.
   */
  readonly kind: 'failed' | 'restart-required';
  readonly failure: RestoreRecoveryRunFailure | null;
}

/**
 * What a repair that ended well did with the data; the app tells the user once (#305). Each is a key
 * below `repairResult` in `i18n/de.ts`.
 */
export type RepairResult =
  | 'restored'
  | 'undone'
  /** Undone, but data that was set aside may hold newer entries (ADR-0055, remaining risk 2). */
  | 'undoneEntriesAside'
  /** Undone, and the restore had no data to replace: none is there now either (ADR-0057 §3). */
  | 'undoneNoEarlierData'
  /** The same, but what was set aside may hold newer entries. */
  | 'undoneNoEarlierDataEntriesAside';

/** The results that speak of no data in the app: they are told without an open database. */
const TOLD_WITHOUT_DATA: ReadonlySet<RepairResult> = new Set([
  'undoneNoEarlierData',
  'undoneNoEarlierDataEntriesAside',
]);

/** The results that name entries which were set aside. */
const NAMES_ENTRIES_ASIDE: ReadonlySet<RepairResult | null> = new Set([
  'undoneEntriesAside',
  'undoneNoEarlierDataEntriesAside',
]);

/** The app start of one runtime. */
interface AppStartSlot {
  begun: boolean;
  phase: AppStartPhase;
  /** The repair whose notice is shown; null while none runs. */
  repair: Promise<RestoreRecoveryRetryResult> | null;
  /** The step the last repair failed at; null if it did not fail or none ran. */
  repairFailure: RestoreRecoveryRunFailure | null;
  /** The result the user was not told yet (`showRepairResult`); null if there is none. */
  repairResult: RepairResult | null;
  /** True if a restore in the running app started after `repairResult` was set (`noteRestoreStarted`). */
  restoreSinceResult: boolean;
  /**
   * True once a repair said that only a restart helps, until the runtime ends: the database slot
   * does not always say so (`start-refused`), nor does the result of a later call.
   */
  restartRequired: boolean;
  readonly listeners: Set<() => void>;
}

/** The `globalThis` property of the slot. Named for the app, so no library can collide with it. */
const SLOT_PROPERTY = '__nordbriseHeimroAppStart';

declare global {
  /** The app start of this JavaScript runtime; see `app-start.ts`. */
  var __nordbriseHeimroAppStart: AppStartSlot | undefined;
}

/** Where the slot lives: `globalThis` in the app, a plain object in tests. */
export type AppStartScope = Partial<Pick<typeof globalThis, typeof SLOT_PROPERTY>> &
  RestoreNoticeScope;

const STARTED: AppStartPhase = Object.freeze({ kind: 'started' });

/** The slot of this runtime, created on first use. */
function appStartSlot(scope: AppStartScope): AppStartSlot {
  return (scope[SLOT_PROPERTY] ??= {
    begun: false,
    phase: STARTED,
    repair: null,
    repairFailure: null,
    repairResult: null,
    restoreSinceResult: false,
    restartRequired: false,
    listeners: new Set(),
  });
}

/** What the root layout shows now: the same object until the phase changes. */
export function appStartPhase(scope: AppStartScope = globalThis): AppStartPhase {
  return appStartSlot(scope).phase;
}

/**
 * Calls `listener` after every change of the phase; it reads the new one with `appStartPhase`.
 *
 * @returns the unsubscribe function.
 */
export function onAppStartPhaseChanged(
  listener: () => void,
  scope: AppStartScope = globalThis,
): () => void {
  const { listeners } = appStartSlot(scope);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * What the app has to say about the repair, or null if nothing. `held` is the status in the database
 * slot; it is asked as well as the results of the repairs, since either can know what the other does
 * not.
 */
export function repairProblem(
  held: DatabaseStatus | undefined,
  scope: AppStartScope = globalThis,
): RepairProblem | null {
  const { repairFailure: failure, restartRequired } = appStartSlot(scope);
  if (restartRequired) return { kind: 'restart-required', failure };
  if (held?.kind !== 'failed' || held.reason !== 'restore-recovery-failed') return null;
  return { kind: held.restartRequired ? 'restart-required' : 'failed', failure };
}

/** What `showRepairResult` calls, in this order and in one synchronous step. */
export interface ShowRepairResultActions {
  /** Tells the user. If it throws, nothing is recorded. */
  readonly show: (result: RepairResult) => void;
  /** Keeps the notice about an interrupted restore away on later starts (ADR-0046 §6). */
  readonly recordShown: () => void;
}

/**
 * Tells the user the result of the repair, once. `held` is the status in the database slot: only an
 * open database shows the data the message speaks of. Until then the result waits, so a retry of the
 * start that succeeds in this runtime still brings it; call this after every new start.
 *
 * A restore that had no data to replace leaves none when it is undone (ADR-0057 §3). The start then
 * ends as `data-folder-unexpected`, and its result is told over that state: no later start of this
 * runtime could open a database.
 */
export function showRepairResult(
  held: DatabaseStatus | undefined,
  { show, recordShown }: ShowRepairResultActions,
  scope: AppStartScope = globalThis,
): void {
  const slot = appStartSlot(scope);
  const result = slot.repairResult;
  if (result === null || repairProblem(held, scope) !== null) return;
  const showsItsState =
    held?.kind === 'ready' ||
    (TOLD_WITHOUT_DATA.has(result) &&
      held?.kind === 'failed' &&
      held.reason === 'data-folder-unexpected');
  if (!showsItsState) return;
  // Cleared before showing, so a second call cannot show it twice.
  slot.repairResult = null;
  show(result);
  recordShown();
}

/**
 * Drops a result the user was not told yet. A restore in the running app calls it once its data
 * replaced the data that result speaks of (#367). Entries set aside are still told (`replaceResult`).
 */
export function forgetRepairResult(scope: AppStartScope = globalThis): void {
  replaceResult(scope, null);
}

/**
 * A restore in the running app starts (#367). A "restored" that nobody was told yet is dropped, however
 * the new restore ends: the user would take it for the backup just picked, and might delete that file.
 * An "undone" stays: it is still true if the new restore changes nothing (see `rememberEnd`).
 */
export function noteRestoreStarted(scope: AppStartScope = globalThis): void {
  const slot = appStartSlot(scope);
  if (slot.repairResult === 'restored') slot.repairResult = null;
  slot.restoreSinceResult = true;
}

/**
 * Puts `next` in place of a result the user was not told yet. Entries that the old one names stay set
 * aside whatever came after, so unless `next` names some as well, the notice tells of them.
 */
function replaceResult(scope: AppStartScope, next: RepairResult | null): void {
  const slot = appStartSlot(scope);
  if (NAMES_ENTRIES_ASIDE.has(slot.repairResult) && !NAMES_ENTRIES_ASIDE.has(next)) {
    raiseInterruptedRestoreNotice('earlier-entries-aside', scope);
  }
  slot.repairResult = next;
  slot.restoreSinceResult = false;
}

function showPhase(slot: AppStartSlot, phase: AppStartPhase): void {
  slot.phase = phase;
  for (const listener of [...slot.listeners]) listener();
}

/**
 * Starts the app, once per runtime; a later call, also from a module that Fast Refresh re-ran, does
 * nothing.
 *
 * - No repair needed: opens the database, then requests the start cleanup and the housekeeping
 *   round, all before this returns.
 * - Repair needed: `repairBehindNotice`, without opening the database before.
 * - Not known, since the document directory could not be listed: opens nothing, now or later in this
 *   runtime; only the retry of safe mode does, after it asked again (`retry-database-start.ts`). The
 *   steps of the start cleanup that every start owes still run.
 */
export function startAppOnce(deps: AppStartDeps, scope: AppStartScope = globalThis): void {
  const slot = appStartSlot(scope);
  if (slot.begun) return;
  slot.begun = true;
  const need = deps.recoveryNeed();
  if (need === 'needed') {
    void repairBehindNotice(deps, scope);
    return;
  }
  if (need === 'unknown') deps.holdUnopenedStart();
  deps.renewDataAccess();
  // Requested behind the database start, in this order: both queue for the data lock.
  deps.requestStartCleanup();
  // Once per runtime, so it is left for the repair that a retry may find necessary.
  if (need !== 'unknown') deps.requestStartHousekeeping();
}

/**
 * Repairs an interrupted restore while only the notice is shown, then hands the screens the data.
 * A call while a repair runs joins it and gets its result.
 *
 * After every end, also a failed one, in one synchronous step and so before any input of the user:
 * 1. The screens get the data access over what the slot holds now. Right before, if the repair
 *    finished a restore, or may have (`repaired`, `entries-aside`), the counters that speak of the
 *    replaced data are reset.
 * 2. The start cleanup is requested, unless the crash guard stopped the repair: it would load the
 *    same native module (ADR-0046 §2). After a failed repair it touches no data folder.
 * 3. The housekeeping round is requested if the database is open. It is requested once per runtime,
 *    so a failed repair must not use that up: a later one may succeed.
 * 4. The screens replace the notice.
 */
export function repairBehindNotice(
  deps: AppStartDeps,
  scope: AppStartScope = globalThis,
): Promise<RestoreRecoveryRetryResult> {
  return behindNotice(deps.runRepair, deps, scope);
}

/**
 * "Erneut versuchen" after a failed repair (ADR-0046 §4): runs it again behind a new notice, with the
 * same steps after it as `repairBehindNotice`. A tap while a repair runs starts nothing and waits for
 * that one. Once only a restart helps, nothing runs.
 */
export async function retryRepairBehindNotice(
  deps: AppStartDeps,
  scope: AppStartScope = globalThis,
): Promise<void> {
  if (appStartSlot(scope).restartRequired) return;
  await behindNotice(deps.retryRepair, deps, scope);
}

function behindNotice(
  run: (noticeDrawn: Promise<void>) => Promise<RestoreRecoveryRetryResult>,
  deps: AppStartDeps,
  scope: AppStartScope,
): Promise<RestoreRecoveryRetryResult> {
  const slot = appStartSlot(scope);
  if (slot.repair !== null) return slot.repair;
  let noticeDrawn: () => void = () => undefined;
  const drawn = new Promise<void>((resolve) => {
    noticeDrawn = resolve;
  });
  slot.repair = run(drawn).then((result) => {
    slot.repair = null;
    rememberEnd(scope, result);
    // A retry can finish a restore that began in this runtime, after the counters counted (#365).
    // The other two too: the restored data can have won without a readable marker. In doubt a hint is
    // lost, but none speaks of replaced data.
    if (['restored', 'repaired', 'entries-aside'].includes(result.status)) {
      deps.resetCountersOfReplacedData();
    }
    // Over an empty slot this would open the database, which no repair has allowed.
    if (result.started !== undefined) deps.renewDataAccess();
    if (mayCleanUpAfter(result)) deps.requestStartCleanup();
    if (result.started?.status.kind === 'ready') deps.requestStartHousekeeping();
    showPhase(slot, STARTED);
    return result;
  });
  showPhase(slot, { kind: 'repairing', noticeDrawn });
  return slot.repair;
}

/**
 * Keeps what `repairProblem` and `showRepairResult` need above the screens: a renewed data access
 * builds them anew.
 */
function rememberEnd(scope: AppStartScope, result: RestoreRecoveryRetryResult): void {
  const slot = appStartSlot(scope);
  if (result.status === 'not-started') {
    // Nothing ran, so the step of the last run still is the one to name.
    if (result.reason === 'restart-required') slot.restartRequired = true;
    return;
  }
  if (result.status === 'failed') {
    slot.repairFailure = result.failure;
    // What an earlier repair did may no longer be true.
    replaceResult(scope, null);
    if (result.restartRequired) slot.restartRequired = true;
    return;
  }
  slot.repairFailure = null;
  // `repaired` and `not-needed` have nothing to tell, so a result that still waits stays. Unless a
  // restore started after it: with `repaired` that one's data can have won, and "undone" would be wrong.
  if (result.status === 'repaired' && slot.restoreSinceResult) replaceResult(scope, null);
  if (result.status === 'restored') replaceResult(scope, 'restored');
  if (result.status === 'entries-aside') {
    // Restored data may be open, so an "undone" that still waits may be wrong. The notice says nothing of
    // the data shown (ADR-0055, addendum on #500).
    replaceResult(scope, null);
    raiseInterruptedRestoreNotice('earlier-entries-aside', scope);
  }
  if (result.status === 'undone') {
    if (result.noEarlierData) {
      replaceResult(
        scope,
        result.entriesAside ? 'undoneNoEarlierDataEntriesAside' : 'undoneNoEarlierData',
      );
    } else {
      replaceResult(scope, result.entriesAside ? 'undoneEntriesAside' : 'undone');
    }
  }
}

/** Not if the guard stopped the repair. If none started, the run before has decided it already. */
function mayCleanUpAfter(result: RestoreRecoveryRetryResult): boolean {
  if (result.status === 'not-started') return false;
  return result.status !== 'failed' || !result.stoppedByGuard;
}
