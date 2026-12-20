/**
 * The three ways trash groups are deleted for good, all built on `purgeGroup` (ADR-0026, point 3;
 * #338): the automatic purge of due groups on start, behind the clock guard, "Papierkorb leeren",
 * and "Endgültig löschen" of one group (#165); the user starts and confirms the last two. Each
 * group runs in its own write transaction, so a blocked or failing group stops no other.
 *
 * All run only in normal mode, under the app-wide data lock (ADR-0012 B1, R0), and never while
 * `restore.json` or `restore-rollback.json` exists (ADR-0026, point 3). home-core has neither the
 * lock nor the files, so it cannot check that itself; the caller must. `runAutomaticPurge` is in
 * the public API (`src/index.ts`, #112) for the app's housekeeping round, which holds the lock and
 * checks the mode and the files first (`apps/heimro/services/housekeeping/`). `purgeTrashGroup` is
 * in it too (#165), for the app's manual purge, which does the same checks
 * (`apps/heimro/services/trash/`), and so is `emptyTrash` (#166), for the app's "Papierkorb leeren",
 * which does the same checks (`apps/heimro/services/trash/empty-trash.ts`). `purgeGroup` stays out
 * of it.
 *
 * Deleting the purged rows' files (point 4) is the caller's next step: each returns the candidate
 * paths of every purged group, and the file step checks them again with
 * `selectPurgedFilesToDelete` (`src/backup/purged-files.ts`, D1's conditions).
 *
 * A run that purged at least one group runs the WAL checkpoint once, after its last `COMMIT` and
 * before it returns (ADR-0028 §2 "After a purge"), so the purged bytes leave `home.db` and `-wal`
 * before the file step. The checkpoint never fails or undoes the purge: its throw is caught and
 * reported as `walCheckpoint: 'failed'`.
 */
import { DatabaseError } from '../database/errors';
import { checkpointWal, type WalCheckpointOutcome } from '../database/wal-checkpoint';
import type { SyncDatabase } from '../database/types';
import type { Timestamp } from '../sync';
import { truncateChangeLog } from './change-log-truncation';
import {
  clockGuardVerdict,
  earlierStoredTime,
  readNewestStoredTime,
  type NewestStoredTime,
  type PurgeSkipCounter,
  type PurgeSkipReason,
} from './purge-clock-guard';
import {
  purgeGroup,
  type ConfirmedGroupState,
  type PurgeGroupOutcome,
  type PurgeGroupRoot,
} from './purge-group';
import { dueTrashGroups, listTrashGroups, type TrashGroup } from './trash-groups';
import { readWriteTime, type WriteContext } from './transaction';

/** A group `purgeGroup` refused with `purge-blocked`; nothing of it was written. */
export interface BlockedTrashGroup {
  readonly group: TrashGroup;
  /** The `purge-blocked` error, which names the blocking row for the app's dialog. */
  readonly error: DatabaseError;
}

/** A group whose purge failed with another `DatabaseError`; it rolled back. */
export interface FailedTrashGroup {
  readonly group: TrashGroup;
  /** E.g. `write-failed`, or `entity-not-found` if the group changed since it was listed. */
  readonly error: DatabaseError;
}

/**
 * The WAL checkpoint after a purge run (ADR-0028 §2): an outcome of `checkpointWal`, `failed` if
 * it threw, or `skipped` if the run purged no group and so ran none.
 */
export type PurgeWalCheckpoint = WalCheckpointOutcome | 'failed' | 'skipped';

/** What a purge run did with the groups it tried. */
export interface TrashPurgeResult {
  /** How many groups were deleted for good. */
  readonly purgedGroups: number;
  /** How many rows those groups held. */
  readonly purgedRows: number;
  /**
   * The file paths of every purged group (`PurgeGroupOutcome.filePaths`), each once, sorted:
   * candidates for the file step (ADR-0026, point 4). Never logged.
   */
  readonly filePaths: readonly string[];
  /** The groups still blocked at the end, oldest first. */
  readonly blocked: readonly BlockedTrashGroup[];
  /** The groups whose purge failed, in the order they were tried. */
  readonly failed: readonly FailedTrashGroup[];
  /**
   * True if a `rollback-failed` ended the run before every group was tried: the connection's
   * state is unknown then, so no further transaction is started. Groups purged before it stay
   * purged.
   */
  readonly stopped: boolean;
  /**
   * The checkpoint run once after the run's last `COMMIT` (ADR-0028 §2), also after a stop, when
   * at least one group was purged; `skipped` otherwise. Whatever it is, the purged groups stay
   * purged and every other field means the same; the app shows nothing of it.
   */
  readonly walCheckpoint: PurgeWalCheckpoint;
}

/** A `TrashPurgeResult` before the checkpoint ran. */
type GroupsResult = Omit<TrashPurgeResult, 'walCheckpoint'>;

/** What the automatic purge needs besides the write context. */
export interface AutomaticPurgeOptions {
  /** Where a skip of the clock guard is counted. */
  readonly skipCounter: PurgeSkipCounter;
  /**
   * The newest stored time read earlier with `readNewestStoredTime`, before anything of this start
   * could write a synced row (#192: when the app requests the round, before the first screen).
   * The guard then checks against the earlier of it and the value read in step 1, so an edit
   * between that read and the run, stamped by a clock jumped forward, cannot lift the guard. If it
   * is unreadable, the run skips as `unreadable`. Without it only the value of step 1 counts.
   */
  readonly newestStoredTimeAtStart?: NewestStoredTime;
}

/** What one automatic purge run did. */
export type AutomaticPurgeOutcome =
  | {
      /** The clock guard skipped the run: nothing was purged, and the truncation did not run. */
      readonly kind: 'skipped';
      readonly reason: PurgeSkipReason;
      /** The driver's error if reading the newest stored time failed; dev-build logs only. */
      readonly cause: unknown;
    }
  | {
      readonly kind: 'ran';
      readonly purge: TrashPurgeResult;
      /** Whether the 90-day `change_log` truncation committed. False when the run stopped. */
      readonly changeLogTruncated: boolean;
      /** The truncation's error, or null. The purged groups stay purged either way. */
      readonly truncationError: DatabaseError | null;
    };

/**
 * The automatic purge of the housekeeping round on start (ADR-0026, point 3):
 *
 * 1. Read the run's `now` from the clock, then the newest stored time, before anything is
 *    written – so the run cannot lift its own guard.
 * 2. Clock guard: if that time is unreadable, or `now` lies more than 14 days after it, count the
 *    skip in `skipCounter` and return. Nothing is purged and the `change_log` is not truncated.
 * 3. List the trash groups and keep the due ones, oldest first, as of `now`.
 * 4. Purge each in its own transaction. A blocked group is skipped and tried again on the next
 *    run; a failed one rolled back and is tried again too. A `rollback-failed` stops the run.
 * 5. Truncate the `change_log` (90 days, #308), unless the run stopped.
 * 6. If at least one group was purged, run the WAL checkpoint once (ADR-0028 §2), after the
 *    truncation's `COMMIT`; its outcome goes into `purge.walCheckpoint`, a throw as `failed`.
 *
 * The caller writes no synced row and no `change_log` entry on start before this function has
 * returned from step 1 – in practice: before it runs – or, where it cannot hold off every write
 * that long, reads the newest stored time before the first one could happen and passes it as
 * `newestStoredTimeAtStart`; step 2 then checks against the earlier of the two values.
 *
 * @throws {DatabaseError} `read-failed` if listing the groups fails, with nothing written.
 * @throws {InvalidWriteTimeError} (internal) if the clock returns a time out of range, before
 *   anything is read.
 * @throws {InvalidWriteDeviceIdError} (internal) and other programmer errors from `purgeGroup` or
 *   the truncation, unchanged. Groups purged before stay purged; their files are left to the
 *   orphan cleanup (point 5).
 */
export function runAutomaticPurge(
  context: WriteContext,
  { skipCounter, newestStoredTimeAtStart }: AutomaticPurgeOptions,
): AutomaticPurgeOutcome {
  const now = readWriteTime(context.clock);
  const stored = earlierStoredTime(readNewestStoredTime(context.db), newestStoredTimeAtStart);
  const verdict = clockGuardVerdict(now, stored);
  if (!verdict.purge) {
    skipCounter.record(verdict.reason, now);
    return {
      kind: 'skipped',
      reason: verdict.reason,
      cause: stored.readable ? undefined : stored.cause,
    };
  }
  const groups = purgeDueGroups(context, now);
  const truncationError = groups.stopped ? null : truncateAfterPurge(context);
  const purge = { ...groups, walCheckpoint: checkpointAfterPurge(context.db, groups) };
  return {
    kind: 'ran',
    purge,
    changeLogTruncated: !groups.stopped && truncationError === null,
    truncationError,
  };
}

/** What "Endgültig löschen" of one group did (`purgeTrashGroup`). Counts and paths only. */
export interface TrashGroupPurgeResult extends PurgeGroupOutcome {
  /** The checkpoint after the group's `COMMIT` (ADR-0028 §2); the group stays purged whatever it is. */
  readonly walCheckpoint: PurgeWalCheckpoint;
}

/**
 * "Endgültig löschen" of one trash group (ADR-0026, point 3, "Manual purge"; #165), after the
 * user confirmed it: `purgeGroup` for `root`, without the due check and without the clock guard,
 * in one write transaction. After its `COMMIT` the WAL checkpoint runs once (ADR-0028 §2), like
 * after `emptyTrash`; its throw is caught and reported as `walCheckpoint: 'failed'`. The caller
 * then hands `filePaths` to the file step (point 4).
 *
 * `confirmed` is what the confirmation showed: the `TrashGroupSummary` the app read for it. The
 * purge checks it inside its transaction, before anything is written, and refuses a group that
 * changed since – restored and trashed again, or with a cascade that grew or shrank – so it never
 * deletes more than the user saw. The app always passes it; without it the group is purged as it
 * is at that moment.
 *
 * The caller holds the data lock, runs it only in normal mode and never while `restore.json` or
 * `restore-rollback.json` exists (see the module comment).
 *
 * @throws {DatabaseError} as `purgeGroup`: `purge-blocked` (the app shows the dialog of point 2,
 *   never an offer to purge the blocking group), `entity-not-found` (also for a group that differs
 *   from `confirmed`), `write-failed`, `rollback-failed`. No checkpoint runs. Each leaves the group
 *   whole in the trash, except `rollback-failed` and `write-failed` at step `commit`: after those
 *   the outcome is uncertain: the group may be purged or still in the trash.
 * @throws {EntityWriteRejectedError} (internal) / {Error} before any statement, as `purgeGroup`.
 */
export function purgeTrashGroup(
  context: WriteContext,
  root: PurgeGroupRoot,
  confirmed?: ConfirmedGroupState,
): TrashGroupPurgeResult {
  const outcome = purgeGroup(context, root, confirmed);
  return { ...outcome, walCheckpoint: checkpointAfterPurge(context.db, { purgedGroups: 1 }) };
}

/** Progress of "Papierkorb leeren", reported after each group it tried. */
export interface EmptyTrashProgress {
  /** The pass, from 1: the first takes every group, later ones only the still blocked. */
  readonly pass: number;
  /** How many groups of this pass have been tried. */
  readonly triedInPass: number;
  /** How many groups this pass tries. */
  readonly groupsInPass: number;
  /** How many groups have been purged so far, over all passes. */
  readonly purgedGroups: number;
}

/**
 * One group the user confirmed for "Papierkorb leeren": its root and its state as the confirmation
 * read it. `TrashGroupSummary` and the trash screen's `TrashGroupListItem` are one.
 */
export interface ConfirmedTrashGroup extends ConfirmedGroupState {
  readonly root: PurgeGroupRoot;
}

/** What "Papierkorb leeren" needs besides the write context. */
export interface EmptyTrashOptions {
  /**
   * The groups the confirmation showed (#166). With it, the run tries only these groups, and each
   * only as it was confirmed: `purgeGroup` checks the root's `deleted_at` and the members per table
   * inside the group's transaction, in every pass. A group trashed after the confirmation stays in
   * the trash; a confirmed group that changed since (restored and trashed again, a cascade that grew
   * or shrank) fails with `entity-not-found` and stays whole; one no longer in the trash is
   * skipped. So the run never deletes more than the user saw. The app always passes it; without it
   * every group is purged as it is at that moment.
   */
  readonly confirmed?: readonly ConfirmedTrashGroup[];
  /**
   * Called after each group. It may return a promise, which is awaited before the next group, so
   * the app can let the screen draw its progress between the transactions; no transaction is
   * open while it runs. What it throws is rethrown and ends the run; purged groups stay purged.
   */
  readonly onProgress?: (progress: EmptyTrashProgress) => void | Promise<void>;
}

/**
 * "Papierkorb leeren" (ADR-0026, point 3, "Manual purge" and "Empty trash"), after the user
 * confirmed it: every trash group – with `confirmed`, every confirmed group as it was confirmed –
 * without the due check and without the clock guard, oldest first, each in its own transaction.
 * A group blocked by another trashed group may be freed once that one is purged, so it repeats
 * passes over the still blocked groups until a pass purges nothing. It returns only the groups
 * still blocked then (e.g. by an active row), for the dialog of point 2, which never offers to
 * purge the blocking group.
 *
 * A failed group (`write-failed`, …) is not tried again in this run. A `rollback-failed` stops
 * it. The `change_log` is not truncated: that belongs to the housekeeping round.
 *
 * If at least one group was purged, the WAL checkpoint runs once at the end (ADR-0028 §2), after
 * the last `COMMIT`: its outcome goes into `walCheckpoint`, a throw as `failed`. It runs too when
 * the run ends with a throw below, before that is rethrown, and its own outcome is then dropped.
 *
 * @throws {DatabaseError} `read-failed` if listing the groups fails, with nothing written.
 * @throws whatever `onProgress` throws, and programmer errors from `purgeGroup`, unchanged.
 *   Groups purged before stay purged; their files are left to the orphan cleanup (point 5).
 */
export async function emptyTrash(
  context: WriteContext,
  options: EmptyTrashOptions = {},
): Promise<TrashPurgeResult> {
  const tally = createTally();
  let groups: GroupsResult;
  try {
    groups = await purgeEveryGroup(context, tally, options);
  } catch (error) {
    checkpointAfterPurge(context.db, { purgedGroups: tally.purgedGroups() });
    throw error;
  }
  return { ...groups, walCheckpoint: checkpointAfterPurge(context.db, groups) };
}

/** The passes of `emptyTrash`, before its checkpoint. */
async function purgeEveryGroup(
  context: WriteContext,
  tally: Tally,
  { confirmed, onProgress }: EmptyTrashOptions,
): Promise<GroupsResult> {
  const confirmedStates = confirmedByRoot(confirmed);
  const stateOf = (group: TrashGroup): ConfirmedGroupState | undefined =>
    confirmedStates?.get(rootKey(group));
  let pending = listTrashGroups(context.db);
  if (confirmedStates !== undefined) {
    pending = pending.filter((group) => confirmedStates.has(rootKey(group)));
  }
  for (let pass = 1; pending.length > 0; pass += 1) {
    const purgedBefore = tally.purgedGroups();
    const stillBlocked: BlockedTrashGroup[] = [];
    for (const [index, group] of pending.entries()) {
      const attempt = attemptPurge(context, group, stateOf(group));
      if (attempt.kind === 'blocked') stillBlocked.push(attempt);
      else tally.add(attempt);
      if (stopsRun(attempt)) return tally.result(stillBlocked, true);
      await onProgress?.({
        pass,
        triedInPass: index + 1,
        groupsInPass: pending.length,
        purgedGroups: tally.purgedGroups(),
      });
    }
    if (tally.purgedGroups() === purgedBefore) return tally.result(stillBlocked, false);
    pending = stillBlocked.map((blocked) => blocked.group);
  }
  return tally.result([], false);
}

/** A key that tells group roots apart: table and `id`. */
function rootKey({ entity, id }: PurgeGroupRoot): string {
  return JSON.stringify([entity, id]);
}

/** The confirmed states by root, or undefined without a confirmation. */
function confirmedByRoot(
  confirmed: readonly ConfirmedTrashGroup[] | undefined,
): ReadonlyMap<string, ConfirmedGroupState> | undefined {
  if (confirmed === undefined) return undefined;
  return new Map(
    confirmed.map(({ root, deletedAt, counts }) => [rootKey(root), { deletedAt, counts }]),
  );
}

/**
 * The checkpoint after a purge run (ADR-0028 §2): `skipped` without a purged group, else the
 * outcome of `checkpointWal`, or `failed` for any throw. It never throws: the purge is committed.
 */
function checkpointAfterPurge(
  db: SyncDatabase,
  { purgedGroups }: Pick<GroupsResult, 'purgedGroups'>,
): PurgeWalCheckpoint {
  if (purgedGroups === 0) return 'skipped';
  try {
    return checkpointWal(db);
  } catch {
    return 'failed';
  }
}

/** Steps 3 and 4 of `runAutomaticPurge`. */
function purgeDueGroups(context: WriteContext, now: Timestamp): GroupsResult {
  const tally = createTally();
  const blocked: BlockedTrashGroup[] = [];
  for (const group of dueTrashGroups(listTrashGroups(context.db), now)) {
    const attempt = attemptPurge(context, group);
    if (attempt.kind === 'blocked') blocked.push(attempt);
    else tally.add(attempt);
    if (stopsRun(attempt)) return tally.result(blocked, true);
  }
  return tally.result(blocked, false);
}

/** Step 5 of `runAutomaticPurge`: the truncation's `DatabaseError`, or null once it committed. */
function truncateAfterPurge(context: WriteContext): DatabaseError | null {
  try {
    truncateChangeLog(context);
    return null;
  } catch (error) {
    if (error instanceof DatabaseError) return error;
    throw error;
  }
}

/** What purging one group came to. */
type PurgeAttempt =
  | { readonly kind: 'purged'; readonly group: TrashGroup; readonly outcome: PurgeGroupOutcome }
  | ({ readonly kind: 'blocked' } & BlockedTrashGroup)
  | ({ readonly kind: 'failed' } & FailedTrashGroup);

/**
 * Purges `group` in its own transaction. Every `DatabaseError` becomes an attempt, so the next
 * group still runs; any other error is a programmer error and is rethrown.
 */
function attemptPurge(
  context: WriteContext,
  group: TrashGroup,
  confirmed?: ConfirmedGroupState,
): PurgeAttempt {
  try {
    const outcome = purgeGroup(context, { entity: group.entity, id: group.id }, confirmed);
    return { kind: 'purged', group, outcome };
  } catch (error) {
    if (!(error instanceof DatabaseError)) throw error;
    const kind = error.detail.code === 'purge-blocked' ? 'blocked' : 'failed';
    return { kind, group, error };
  }
}

/** Whether `attempt` ends the run: after `rollback-failed` the connection's state is unknown. */
function stopsRun(attempt: PurgeAttempt): boolean {
  return attempt.kind === 'failed' && attempt.error.detail.code === 'rollback-failed';
}

/** Collects the purged and failed groups of one run. */
interface Tally {
  add(attempt: Exclude<PurgeAttempt, { kind: 'blocked' }>): void;
  purgedGroups(): number;
  result(blocked: readonly BlockedTrashGroup[], stopped: boolean): GroupsResult;
}

function createTally(): Tally {
  const purged: PurgeGroupOutcome[] = [];
  const failed: FailedTrashGroup[] = [];
  return {
    add(attempt) {
      if (attempt.kind === 'purged') purged.push(attempt.outcome);
      else failed.push({ group: attempt.group, error: attempt.error });
    },
    purgedGroups: () => purged.length,
    result: (blocked, stopped) => ({
      purgedGroups: purged.length,
      purgedRows: purged.reduce((sum, outcome) => sum + outcome.purgedRows, 0),
      filePaths: [...new Set(purged.flatMap((outcome) => outcome.filePaths))].sort(),
      blocked: blocked.map(({ group, error }) => ({ group, error })),
      failed: [...failed],
      stopped,
    }),
  };
}
