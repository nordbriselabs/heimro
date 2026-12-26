/**
 * Wiring: the app start on the device (`app-start.ts`), over the check for an interrupted restore,
 * the start repair, the database start, the start cleanup and the housekeeping round. The root
 * layout calls `startLiveApp` at module scope. Importing this file, and a start without a repair,
 * load no native module of `modules/`.
 */
import { appDataLock } from '../backup/data-lock';
import { retryLiveRestoreRecovery, runLiveRestoreRecovery } from '../backup/expo-restore-recovery';
import { recordRestoreMessageShown, requestStartCleanup } from '../backup/expo-start-cleanup';
import type { RestoreRecoveryRetryResult } from '../backup/run-restore-recovery';
import { shownRestore } from '../backup/shown-restore';
import type { DataAccess } from '../data-access/data-access';
import { renewLiveDataAccess } from '../data-access/live-data-access';
import { createLiveDatabaseStartRetry, liveRestoreRecoveryNeed } from '../database/live-database';
import { heldDatabase, startDatabaseOnce } from '../database/live-database-slot';
import {
  UNEXPECTED_START,
  type DatabaseStartRetry,
  type DatabaseStartRetryOutcome,
} from '../database/retry-database-start';
import { requestStartHousekeeping } from '../housekeeping/expo-start-housekeeping';
import { resetCountersOfReplacedData } from '../housekeeping/replaced-data-counters';
import {
  repairBehindNotice,
  repairProblem,
  retryRepairBehindNotice,
  showRepairResult,
  startAppOnce,
  type AppStartDeps,
  type RepairProblem,
  type RepairResult,
} from './app-start';

const liveDeps: AppStartDeps = {
  recoveryNeed: liveRestoreRecoveryNeed,
  // `unexpected`, not `restore-recovery-failed`: no repair ran, so safe mode offers its own retry,
  // which asks again whether one is needed.
  holdUnopenedStart: () => void startDatabaseOnce(() => UNEXPECTED_START),
  runRepair: runLiveRestoreRecovery,
  retryRepair: retryLiveRestoreRecovery,
  resetCountersOfReplacedData,
  renewDataAccess: () => void renewLiveDataAccess(),
  requestStartCleanup: () => void requestStartCleanup(),
  requestStartHousekeeping: () => void requestStartHousekeeping(),
};

/** Starts the app once per runtime (`startAppOnce`). Never throws. */
export function startLiveApp(): void {
  startAppOnce(liveDeps);
}

/** What the app has to say about the repair now, or null (`repairProblem`). */
export function liveRepairProblem(): RepairProblem | null {
  return repairProblem(heldDatabase()?.status);
}

/**
 * Tells the user the result of the repair once the database is open (`showRepairResult`), and right
 * after it creates `restore-interrupted.noticed` if `restore-staging/` is still there.
 */
export function showLiveRepairResult(show: (result: RepairResult) => void): void {
  showRepairResult(heldDatabase()?.status, { show, recordShown: recordRestoreMessageShown });
}

/**
 * "Erneut versuchen" after a failed repair (`retryRepairBehindNotice`). Does nothing while a restore
 * or its result is shown (#367): the database slot can look like a failed repair then. Never rejects.
 */
export async function retryLiveRepair(): Promise<void> {
  if (shownRestore() !== null) return;
  return retryRepairBehindNotice(liveDeps);
}

/** What a retry from safe mode returns: how it ended and the data access after it. */
export interface LiveStartRetry {
  /** How the retry ended, with the failure safe mode now shows (`safeModeMessageKeys`). */
  readonly outcome: DatabaseStartRetryOutcome;
  /**
   * With the outcome `repair-needed`: how the repair ended that ran instead of the start. Calls at
   * the same time get the same object, so report it once.
   */
  readonly repair: RestoreRecoveryRetryResult | null;
  /** `ready` once the database is open; `unavailable` while safe mode stays. */
  readonly dataAccess: DataAccess;
}

/**
 * The retry of this module. A module variable is enough: after Fast Refresh a new one only loses
 * the joining of a running retry, while the data lock still runs the two one after the other.
 */
let liveStartRetry: DatabaseStartRetry | undefined;

/**
 * "Erneut versuchen" of safe mode: asks again whether an interrupted restore has to be repaired and
 * then retries the database start (`retry-database-start.ts`), or runs the repair behind its notice
 * instead. Every screen gets the data access over what the slot holds afterwards. If that is another
 * start, also another failed one, all screens are built anew, the one with the button included: keep
 * nothing about the retry in their state.
 *
 * Never while `liveRepairProblem` names a problem: a failed repair has `retryLiveRepair`, and once a
 * restart is required nothing may be tried again.
 */
export async function retryLiveStart(): Promise<LiveStartRetry> {
  liveStartRetry ??= createLiveDatabaseStartRetry(appDataLock());
  const outcome = await liveStartRetry();
  const repair = outcome.kind === 'repair-needed' ? await repairBehindNotice(liveDeps) : null;
  return { outcome, repair, dataAccess: renewLiveDataAccess() };
}
