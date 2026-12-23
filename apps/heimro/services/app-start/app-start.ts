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
import type { RestoreRecoveryRunResult } from '../backup/run-restore-recovery';
import type { RestoreRecoveryNeed } from '../database/restore-recovery-need';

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

/** The app start of one runtime. */
interface AppStartSlot {
  begun: boolean;
  phase: AppStartPhase;
  /** The repair whose notice is shown; null while none runs. */
  repair: Promise<RestoreRecoveryRunResult> | null;
  readonly listeners: Set<() => void>;
}

/** The `globalThis` property of the slot. Named for the app, so no library can collide with it. */
const SLOT_PROPERTY = '__nordbriseHeimroAppStart';

declare global {
  /** The app start of this JavaScript runtime; see `app-start.ts`. */
  var __nordbriseHeimroAppStart: AppStartSlot | undefined;
}

/** Where the slot lives: `globalThis` in the app, a plain object in tests. */
export type AppStartScope = Partial<Pick<typeof globalThis, typeof SLOT_PROPERTY>>;

const STARTED: AppStartPhase = Object.freeze({ kind: 'started' });

/** The slot of this runtime, created on first use. */
function appStartSlot(scope: AppStartScope): AppStartSlot {
  return (scope[SLOT_PROPERTY] ??= {
    begun: false,
    phase: STARTED,
    repair: null,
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
 * 1. The screens get the data access over what the slot holds now.
 * 2. The start cleanup is requested, unless the crash guard stopped the repair: it would load the
 *    same native module (ADR-0046 §2). After a failed repair it touches no data folder.
 * 3. The housekeeping round is requested if the database is open. It is requested once per runtime,
 *    so a failed repair must not use that up: a later one may succeed.
 * 4. The screens replace the notice.
 */
export function repairBehindNotice(
  deps: AppStartDeps,
  scope: AppStartScope = globalThis,
): Promise<RestoreRecoveryRunResult> {
  const slot = appStartSlot(scope);
  if (slot.repair !== null) return slot.repair;
  let noticeDrawn: () => void = () => undefined;
  const drawn = new Promise<void>((resolve) => {
    noticeDrawn = resolve;
  });
  slot.repair = deps.runRepair(drawn).then((result) => {
    slot.repair = null;
    deps.renewDataAccess();
    if (result.status !== 'failed' || !result.stoppedByGuard) deps.requestStartCleanup();
    if (result.started.status.kind === 'ready') deps.requestStartHousekeeping();
    showPhase(slot, STARTED);
    return result;
  });
  showPhase(slot, { kind: 'repairing', noticeDrawn });
  return slot.repair;
}
