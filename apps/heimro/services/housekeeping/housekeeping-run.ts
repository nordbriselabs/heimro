/**
 * The housekeeping round (ADR-0026, points 3–5; ADR-0028 §2; #112): the automatic purge with its
 * clock guard and `change_log` truncation (in home-core's `runAutomaticPurge`), followed by fixed
 * slots in a fixed order – the purged rows' files (#51), the checkpoint retry (#114) and the
 * orphan cleanup (#50). Pure over injected dependencies, like `start-cleanup.ts`; the file slot is
 * `createPurgedFilesStep` (`purged-files-step.ts`, on the device `createLivePurgedFilesStep`), the
 * checkpoint retry is `createCheckpointRetry`, the orphan cleanup is a placeholder
 * (`PLACEHOLDER_SLOTS`) until #50 fills it. The app start requests the round once per runtime
 * (`start-housekeeping.ts`, on the device `expo-start-housekeeping.ts`; #192).
 *
 * Every WAL checkpoint of the round that misses – the purge's own (`purge.walCheckpoint`) or the
 * retry's – is counted in `checkpointMisses` (ADR-0028 §2 "Counting"): per outcome, with the time
 * of the last one, no ID, no path.
 *
 * It is a round of its own next to the start cleanup run of ADR-0025, never a step of it.
 *
 * Safety rules, all checked inside the data lock, right before anything runs:
 * - Only in normal mode: the database status is `ready`. Safe mode has no migrated database.
 * - Never while `restore.json`, `restore-rollback.json` or `data.previous/` exists (ADR-0026, point 3):
 *   start-up recovery owns such a state. Except one that this start tolerates (`toleratedMarkers`;
 *   ADR-0012, addenda on #430). If the document directory cannot be listed, nothing runs either.
 * - Under the app-wide data lock (ADR-0012 B1, R0), so it never runs beside a backup, a restore or
 *   a support data write; it waits for them in the lock's queue.
 *
 * An error of one step never stops the others. A `rollback-failed` is the exception: the
 * connection's state is unknown then, so the round closes it (`onRollbackFailed`) and skips every
 * later step, since each of them reads or writes the live database.
 */
import {
  checkpointWal,
  DatabaseError,
  runAutomaticPurge,
  type AutomaticPurgeOutcome,
  type Clock,
  type MigratedDatabase,
  type NewestStoredTime,
  type PurgeSkipCounter,
  type RepositoryContext,
  type TrashPurgeResult,
} from '@nordbrise/home-core';

import type { DataLock } from '../backup/data-lock';
import { isStoppedByRestoreMarker } from '../database/data-folder';
import type { DatabaseStatus } from '../database/start-database';
import { isDocumentCopiesError } from '../documents/document-copies';
import { reportingThatNeverThrows, type ReportError } from '../report-safely';
import {
  keptFileCount,
  unremovedCandidateCount,
  type KeptPurgedFilesCounter,
} from './kept-purged-files';
import type { PurgedFilesCounts } from './purged-files-step';
import type { WalCheckpointMissCounter } from './wal-checkpoint-misses';

/** What every slot after the purge gets. */
export interface HousekeepingStepInput {
  /** The write context of the live database the purge ran on. */
  readonly context: RepositoryContext;
  /** What the purge did, or null if it threw (the error went to `reportError`). */
  readonly purge: AutomaticPurgeOutcome | null;
}

/** What the file step gets: only a purge that ran has files to delete. */
export interface PurgedFilesStepInput {
  readonly context: RepositoryContext;
  /** The purge's result; its `filePaths` are the candidates (ADR-0026, point 4). Never logged. */
  readonly purge: TrashPurgeResult;
}

/**
 * The fixed slots after the purge, in the order the round calls them. Each may throw or reject;
 * the round reports the error and goes on with the next slot.
 */
export interface HousekeepingSlots {
  /**
   * Deletes the purged rows' files (ADR-0026, point 4; #51). Called only when the purge ran: not
   * after a clock guard skip (nothing was purged) and not after a failed purge. The step on the
   * device is `createLivePurgedFilesStep`; the round counts its `kept + failed` in `keptFiles`
   * (#167).
   */
  readonly deletePurgedFiles: (
    input: PurgedFilesStepInput,
  ) => PurgedFilesCounts | void | Promise<PurgedFilesCounts | void>;
  /**
   * Retries the WAL checkpoint (ADR-0028 §2 "On start"; #114; `createCheckpointRetry`). Called
   * once per round when the purge ran no checkpoint of its own: after a clock guard skip, a purge
   * that purged no group (`walCheckpoint: 'skipped'`) or a purge that threw. Not called when the
   * purge already ran one, whatever its outcome: one checkpoint per round.
   */
  readonly retryCheckpoint: (input: HousekeepingStepInput) => void | Promise<void>;
  /** The orphan cleanup D1–D6 (ADR-0026, point 5; #50). Called after every purge. */
  readonly cleanUpOrphans: (input: HousekeepingStepInput) => void | Promise<void>;
}

/**
 * The checkpoint retry slot (ADR-0028 §2 "On start"): `checkpointWal` on the round's connection,
 * outside a transaction – the purge has committed or rolled back every one it opened. An outcome
 * other than `truncated` is counted in `misses`; a throw is counted as `failed` and thrown again,
 * so the round reports it (codes only, `describeHousekeepingError`) and goes on with the next slot.
 * A checkpoint loses no committed transaction, so no outcome needs more than the count.
 */
export function createCheckpointRetry(
  misses: WalCheckpointMissCounter,
): HousekeepingSlots['retryCheckpoint'] {
  return ({ context }) => {
    let outcome: string;
    try {
      outcome = checkpointWal(context.db);
    } catch (error) {
      misses.record('failed', timeOf(context.clock));
      throw error;
    }
    misses.record(outcome, timeOf(context.clock));
  };
}

/**
 * Slots that do nothing, for tests. The round at app start (`expo-start-housekeeping.ts`) passes
 * `createLivePurgedFilesStep()` and `createCheckpointRetry` instead and keeps only the orphan
 * cleanup as a no-op until #50.
 */
export const PLACEHOLDER_SLOTS: HousekeepingSlots = Object.freeze({
  deletePurgedFiles: () => undefined,
  retryCheckpoint: () => undefined,
  cleanUpOrphans: () => undefined,
});

/** The name of a slot, as it appears in the outcome and in error reports. */
export type HousekeepingSlotName = 'purged-files' | 'checkpoint-retry' | 'orphan-cleanup';

/**
 * The order of the slots; never changes (ADR-0026 point 5 D3: the cleanup after the purge).
 *
 * The checkpoint after the purge (ADR-0028 §2 "After a purge"; #113) is no slot: it runs inside
 * `runAutomaticPurge`, after the last `COMMIT`, and comes back as `purge.walCheckpoint`. ADR-0028
 * puts it before the file step of ADR-0026 §4, and `purged-files` runs before `checkpoint-retry`
 * here, so a slot could not keep that order.
 */
export const HOUSEKEEPING_SLOT_ORDER: readonly HousekeepingSlotName[] = Object.freeze([
  'purged-files',
  'checkpoint-retry',
  'orphan-cleanup',
]);

/** What became of one slot. */
export interface HousekeepingSlotRecord {
  readonly slot: HousekeepingSlotName;
  /** `skipped`: its precondition did not hold, or a `rollback-failed` before it closed the connection. */
  readonly status: 'done' | 'failed' | 'skipped';
}

/** What the purge step came to. */
export type HousekeepingPurgeRecord =
  | { readonly status: 'done'; readonly outcome: AutomaticPurgeOutcome }
  /** `runAutomaticPurge` threw, e.g. `read-failed` while listing the groups. */
  | { readonly status: 'failed' };

/** How the round ended. Counters and outcomes stay in memory: no ID, no path is kept. */
export type HousekeepingOutcome =
  /** The database is not `ready` (safe mode, or closed after a `rollback-failed`): nothing ran. */
  | { readonly kind: 'not-normal-mode' }
  /** `restore.json`, `restore-rollback.json` or `data.previous/` exists: nothing ran. */
  | { readonly kind: 'restore-marker' }
  /** The database status or the document directory could not be read: nothing ran. */
  | { readonly kind: 'check-failed' }
  | {
      readonly kind: 'ran';
      readonly purge: HousekeepingPurgeRecord;
      /** Every slot, in `HOUSEKEEPING_SLOT_ORDER`. */
      readonly slots: readonly HousekeepingSlotRecord[];
      /** True if a `rollback-failed` made the round close the connection. */
      readonly connectionClosed: boolean;
    };

/** What `runHousekeeping` needs. */
export interface HousekeepingOptions {
  readonly lock: DataLock;
  /** The live database's status, read inside the lock (`heldDatabase`/`startLiveDatabase`). */
  readonly databaseStatus: () => DatabaseStatus;
  /** The app's clock, for the purge's `now` and every timestamp it writes. */
  readonly clock: Clock;
  /** The names in the document directory, for the restore markers. May throw. */
  readonly documentNames: () => readonly string[];
  /**
   * The restore markers and `data.previous/` this start opened next to
   * (`StartedDatabase.toleratedMarkers`), asked inside the lock. Without it each of them stops the round.
   */
  readonly toleratedMarkers?: () => readonly string[];
  /** Where the clock guard counts its skips: in memory for the session (ADR-0026, point 4). */
  readonly skipCounter: PurgeSkipCounter;
  /**
   * The newest stored time read when the round was requested, before the lock
   * (`runHousekeepingAtStart`, #192): the purge's clock guard checks against the earlier of it and
   * the value it reads itself, so a write while the round waits for the lock cannot lift the guard.
   * Passed on to `runAutomaticPurge` as it is.
   */
  readonly newestStoredTimeAtStart?: NewestStoredTime;
  /**
   * Where the purge's own checkpoint counts a miss (`purge.walCheckpoint` other than `truncated`
   * or `skipped`): in memory for the session (`sessionWalCheckpointMisses`). Pass the same counter
   * to `createCheckpointRetry`.
   */
  readonly checkpointMisses: WalCheckpointMissCounter;
  /**
   * Where the files the purge left are counted, also as pending for the calm note the trash and
   * the More tab show once (`sessionKeptPurgedFiles`; ADR-0026 §4; #167).
   */
  readonly keptFiles: KeptPurgedFilesCounter;
  readonly slots: HousekeepingSlots;
  /**
   * Closes `database` after a `rollback-failed` (`closeLiveDatabaseAfterRollbackFailed`), so
   * nothing reads or writes on it again until a restart (#403). Should not throw; if it does, the
   * error is reported.
   */
  readonly onRollbackFailed: (database: MigratedDatabase) => void;
  /** Receives every error, for development logs (`describeHousekeepingError`). */
  readonly reportError: ReportError;
}

/**
 * Requests the data lock at once (without blocking writes, `data-lock.ts`) and, once it holds it:
 * 1. Checks normal mode and the restore markers; returns without running anything if one fails.
 * 2. Runs `runAutomaticPurge`: clock guard, due groups, `change_log` truncation.
 * 3. Runs the slots in `HOUSEKEEPING_SLOT_ORDER`, each on its own, after a `rollback-failed`
 *    none.
 *
 * Writes nothing itself before the purge has read the newest stored time (ADR-0026, point 3): the
 * purge is its first database access under the lock. Other writes may land while it waits, since
 * it does not block them; `newestStoredTimeAtStart` keeps those from lifting the clock guard. The
 * returned promise never rejects.
 */
export function runHousekeeping(options: HousekeepingOptions): Promise<HousekeepingOutcome> {
  // A throwing reporter must not turn a caught error into a rejected round.
  const guarded = { ...options, reportError: reportingThatNeverThrows(options.reportError) };
  return options.lock.runExclusive(() => housekeepUnderLock(guarded), { blocksWrites: false });
}

async function housekeepUnderLock(options: HousekeepingOptions): Promise<HousekeepingOutcome> {
  const check = checkPreconditions(options);
  if (check.kind !== 'context') return check;
  const { context } = check;

  const purge = runPurgeStep(context, options);
  countPurgeCheckpoint(purge.outcome, options);
  let connectionClosed = purge.stopsDatabaseSteps;
  if (connectionClosed) closeConnection(context.db, options);

  const input: HousekeepingStepInput = { context, purge: purge.outcome };
  const slots: HousekeepingSlotRecord[] = [];
  for (const slot of HOUSEKEEPING_SLOT_ORDER) {
    const action = connectionClosed
      ? null
      : slotAction(slot, input, options.slots, options.keptFiles);
    if (action === null) {
      slots.push({ slot, status: 'skipped' });
      continue;
    }
    const result = await runSlot(slot, action, options.reportError);
    slots.push({ slot, status: result.failed ? 'failed' : 'done' });
    if (result.failed && isRollbackFailed(result.error)) {
      connectionClosed = true;
      closeConnection(context.db, options);
    }
  }

  const purgeRecord: HousekeepingPurgeRecord =
    purge.outcome === null ? { status: 'failed' } : { status: 'done', outcome: purge.outcome };
  return { kind: 'ran', purge: purgeRecord, slots, connectionClosed };
}

/** The write context to run on, or the outcome that says why the round does not run. */
type PreconditionCheck =
  | { readonly kind: 'context'; readonly context: RepositoryContext }
  | Exclude<HousekeepingOutcome, { readonly kind: 'ran' }>;

/** Step 1: normal mode and no restore marker. Never throws: a failed read runs nothing. */
function checkPreconditions(options: HousekeepingOptions): PreconditionCheck {
  try {
    const status = options.databaseStatus();
    if (status.kind !== 'ready') return { kind: 'not-normal-mode' };
    if (isStoppedByRestoreMarker(options.documentNames(), options.toleratedMarkers?.())) {
      return { kind: 'restore-marker' };
    }
    return {
      kind: 'context',
      context: { db: status.database, clock: options.clock, deviceId: status.deviceId },
    };
  } catch (error) {
    // In doubt the round does not run: a restore marker may sit where nothing could be read.
    options.reportError(new HousekeepingStepFailedError('preconditions', error));
    return { kind: 'check-failed' };
  }
}

/** What the purge step came to, for the slots. */
interface PurgeStepResult {
  /** Null if `runAutomaticPurge` threw. */
  readonly outcome: AutomaticPurgeOutcome | null;
  /** True after a `rollback-failed`: the connection must be closed and no later step may run. */
  readonly stopsDatabaseSteps: boolean;
}

/**
 * Step 2. Never throws: what `runAutomaticPurge` throws is reported, and so is every error inside
 * its outcome (a failed group, a failed truncation, an unreadable newest time) – codes only, see
 * `describeHousekeepingError`. A blocked group is no error: it is tried again on the next round.
 */
function runPurgeStep(context: RepositoryContext, options: HousekeepingOptions): PurgeStepResult {
  let outcome: AutomaticPurgeOutcome;
  try {
    outcome = runAutomaticPurge(context, {
      skipCounter: options.skipCounter,
      newestStoredTimeAtStart: options.newestStoredTimeAtStart,
    });
  } catch (error) {
    options.reportError(new HousekeepingStepFailedError('purge', error));
    return { outcome: null, stopsDatabaseSteps: isRollbackFailed(error) };
  }
  reportPurgeErrors(outcome, options.reportError);
  return { outcome, stopsDatabaseSteps: purgeEndedWithRollbackFailed(outcome) };
}

/** Counts a miss of the purge's own checkpoint; `truncated` and `skipped` count nothing. */
function countPurgeCheckpoint(
  outcome: AutomaticPurgeOutcome | null,
  options: HousekeepingOptions,
): void {
  if (outcome === null || outcome.kind !== 'ran') return;
  options.checkpointMisses.record(outcome.purge.walCheckpoint, timeOf(options.clock));
}

/** The clock's time in ms UTC, or NaN if it throws: a count never fails the round. */
function timeOf(clock: Clock): number {
  try {
    return clock.now().getTime();
  } catch {
    return Number.NaN;
  }
}

/** Whether the purge ran a checkpoint of its own, whatever its outcome (ADR-0028 §2). */
function purgeCheckpointed(purge: AutomaticPurgeOutcome | null): boolean {
  return purge !== null && purge.kind === 'ran' && purge.purge.walCheckpoint !== 'skipped';
}

function reportPurgeErrors(outcome: AutomaticPurgeOutcome, reportError: ReportError): void {
  if (outcome.kind === 'skipped') {
    // Reported only when a statement failed; a clock skip has no cause and is counted instead.
    if (outcome.cause !== undefined) {
      reportError(new HousekeepingStepFailedError('clock-guard', outcome.cause));
    }
    return;
  }
  for (const failed of outcome.purge.failed) {
    reportError(new HousekeepingStepFailedError('purge', failed.error));
  }
  if (outcome.truncationError !== null) {
    reportError(new HousekeepingStepFailedError('change-log-truncation', outcome.truncationError));
  }
}

/**
 * Whether the purge left the connection in an unknown state: a group's `rollback-failed` stopped
 * it, or the truncation's ROLLBACK failed.
 */
function purgeEndedWithRollbackFailed(outcome: AutomaticPurgeOutcome): boolean {
  if (outcome.kind === 'skipped') return false;
  return outcome.purge.stopped || isRollbackFailed(outcome.truncationError);
}

function isRollbackFailed(error: unknown): boolean {
  return error instanceof DatabaseError && error.detail.code === 'rollback-failed';
}

/**
 * The file slot, counting the files it left (`kept + failed`) as pending for the calm note
 * (ADR-0026 §4; #167). A throw deleted nothing, so every distinct candidate counts, and the error
 * goes on to the round.
 */
async function deletePurgedFiles(
  input: PurgedFilesStepInput,
  slots: HousekeepingSlots,
  keptFiles: KeptPurgedFilesCounter,
): Promise<void> {
  let counts: PurgedFilesCounts | void;
  try {
    counts = await slots.deletePurgedFiles(input);
  } catch (error) {
    keptFiles.recordAutomatic(unremovedCandidateCount(input.purge));
    throw error;
  }
  keptFiles.recordAutomatic(keptFileCount(counts));
}

/** The call of `slot`, or null if its precondition does not hold. */
function slotAction(
  slot: HousekeepingSlotName,
  input: HousekeepingStepInput,
  slots: HousekeepingSlots,
  keptFiles: KeptPurgedFilesCounter,
): (() => unknown) | null {
  switch (slot) {
    case 'purged-files': {
      const { purge } = input;
      if (purge === null || purge.kind !== 'ran') return null;
      return () =>
        deletePurgedFiles({ context: input.context, purge: purge.purge }, slots, keptFiles);
    }
    case 'checkpoint-retry':
      // One checkpoint per round: the purge's own already ran (ADR-0028 §2 "On start").
      if (purgeCheckpointed(input.purge)) return null;
      return () => slots.retryCheckpoint(input);
    case 'orphan-cleanup':
      return () => slots.cleanUpOrphans(input);
  }
}

/** How one slot settled. */
type SlotResult = { readonly failed: false } | { readonly failed: true; readonly error: unknown };

/**
 * Runs one slot and awaits it. Never rejects: an error is reported as a
 * `HousekeepingStepFailedError` and returned, so the round goes on.
 */
async function runSlot(
  slot: HousekeepingSlotName,
  action: () => unknown,
  reportError: ReportError,
): Promise<SlotResult> {
  try {
    await action();
    return { failed: false };
  } catch (error) {
    reportError(new HousekeepingStepFailedError(slot, error));
    return { failed: true, error };
  }
}

/** Closes the connection after a `rollback-failed`. Never throws: an error is reported. */
function closeConnection(database: MigratedDatabase, options: HousekeepingOptions): void {
  try {
    options.onRollbackFailed(database);
  } catch (error) {
    options.reportError(new HousekeepingStepFailedError('close-connection', error));
  }
}

/** A step of the round, as error reports name it. */
export type HousekeepingStep =
  | 'preconditions'
  | 'clock-guard'
  | 'purge'
  | 'change-log-truncation'
  | HousekeepingSlotName
  | 'close-connection'
  /** Requesting the round at app start threw before it ran (`start-housekeeping.ts`). */
  | 'start';

/**
 * A step of the round failed. `message` is fixed and holds no path; the original error is the
 * `cause`, which is never logged (ADR-0026, point 3, "What errors and logs carry").
 */
export class HousekeepingStepFailedError extends Error {
  override readonly name = 'HousekeepingStepFailedError';
  readonly code = 'housekeepingStepFailed';

  constructor(
    readonly step: HousekeepingStep,
    cause: unknown,
  ) {
    super(`housekeeping step failed: ${step}`, { cause });
  }
}

/** The `name` logged for every error that is not the round's own. */
const OTHER_ERROR_NAME = 'Error';

/**
 * The loggable kind of an error of the round: for its own step errors their fixed `name`, `code`
 * and `step`, plus the `DatabaseError` code of the cause if it is one (a fixed identifier); for
 * an error of the emptying of `document-out/` in the file step (ADR-0060 §8) the same three; for any
 * other error the fixed name `'Error'`; for a thrown non-error its `typeof`. Never a path, `message`,
 * `cause`, `stack` or native text.
 */
export function describeHousekeepingError(error: unknown): Readonly<Record<string, string>> {
  if (error instanceof HousekeepingStepFailedError) {
    const description = { name: error.name, code: error.code, step: error.step };
    const { cause } = error;
    if (!(cause instanceof DatabaseError)) return description;
    return { ...description, causeCode: cause.detail.code };
  }
  if (isDocumentCopiesError(error)) {
    return { name: error.name, code: error.code, step: error.step };
  }
  if (error instanceof Error) return { name: OTHER_ERROR_NAME };
  return { name: typeof error };
}
