/**
 * "Endgültig löschen" of one trash group (ADR-0026, point 3, "Manual purge"; #165), after the user
 * confirmed it: home-core's `purgeTrashGroup` under the app-wide data lock, with the same safety
 * rules as the housekeeping round (`../housekeeping/housekeeping-run.ts`), all checked inside the
 * lock, right before the purge:
 *
 * - Only in normal mode: the database status is `ready`.
 * - Only in the database the confirmed group was read from (#354). If a restore replaced the data
 *   while the dialog was open or the purge waited, nothing runs: the restored data can hold the
 *   same group unchanged, so home-core's check of the group would not stop it.
 * - Never while `restore.json`, `restore-rollback.json` or `data.previous/` exists (ADR-0026, point 3),
 *   except one that this start tolerates (`toleratedMarkers`; ADR-0012, addenda on #430). If the document
 *   directory cannot be listed, nothing runs either.
 * - Under the data lock (ADR-0012 B1, R0), so it never runs beside a backup, a restore or a support
 *   data write; it waits for them in the lock's queue. It does not block writes itself: the purge
 *   is one synchronous write transaction.
 *
 * The purge deletes the group in one transaction or nothing; home-core runs the WAL checkpoint
 * after its `COMMIT` (ADR-0028 §2). Then, still under the lock, the purged rows' files go to the
 * file step (ADR-0026, point 4; #51). A failing file step never undoes the purge: the rows are
 * gone, and a file left behind is an orphan for the cleanup (point 5).
 *
 * Pure over injected dependencies, like the housekeeping round. Never rejects: every error comes
 * back in the outcome, and the flow (`features/trash/purge-group.ts`) explains it.
 */
import {
  DatabaseError,
  purgeTrashGroup,
  type Clock,
  type MigratedDatabase,
  type RepositoryContext,
  type TrashGroupPurgeResult,
  type TrashGroupSummary,
} from '@nordbrise/home-core';

import type { DataLock } from '../backup/data-lock';
import { isStoppedByRestoreMarker } from '../database/data-folder';
import type { DatabaseStatus } from '../database/start-database';
import {
  keptFileCount,
  unremovedCandidateCount,
  type KeptPurgedFilesCounter,
} from '../housekeeping/kept-purged-files';
import type { PurgedFilesCounts } from '../housekeeping/purged-files-step';
import type { WalCheckpointMissCounter } from '../housekeeping/wal-checkpoint-misses';
import { reportingThatNeverThrows, type ReportError } from '../report-safely';

/** What the file step gets: the purge's result, whose `filePaths` are the candidates. */
export interface ManualPurgeFilesInput {
  readonly context: RepositoryContext;
  /** Never logged: `filePaths` are stored paths. */
  readonly purge: TrashGroupPurgeResult;
}

/** What `purgeTrashGroupUnderLock` needs. */
export interface ManualPurgeOptions {
  readonly lock: DataLock;
  /** The live database's status, read inside the lock. */
  readonly databaseStatus: () => DatabaseStatus;
  /**
   * Whether `database` is the one the confirmed group was read from; asked inside the lock. The
   * caller binds it to what the confirmation read, never to what is held after the dialog.
   */
  readonly isConfirmedDatabase: (database: MigratedDatabase) => boolean;
  /** The app's clock, for the purge's `updated_at` and `change_log` times. */
  readonly clock: Clock;
  /** The names in the document directory, for the restore markers. May throw. */
  readonly documentNames: () => readonly string[];
  /**
   * The restore markers and `data.previous/` this start opened next to
   * (`StartedDatabase.toleratedMarkers`), asked inside the lock. Without it each of them stops the purge.
   */
  readonly toleratedMarkers?: () => readonly string[];
  /**
   * Deletes the purged rows' files (ADR-0026, point 4; #51), after the purge committed, still under
   * the lock. May throw or reject: the error is reported, and the purge stays done. The step on the
   * device is `createLivePurgedFilesStep`; its `kept + failed` become `keptFiles` (#167).
   */
  readonly deletePurgedFiles: (
    input: ManualPurgeFilesInput,
  ) => PurgedFilesCounts | void | Promise<PurgedFilesCounts | void>;
  /** Where a miss of the purge's checkpoint is counted (ADR-0028 §2 "Counting"). */
  readonly checkpointMisses: WalCheckpointMissCounter;
  /**
   * Where the files the purge left are counted for the support data (`sessionKeptPurgedFiles`;
   * ADR-0026 §4). It adds nothing to the pending note: the screen shows the outcome's count.
   */
  readonly keptFiles: KeptPurgedFilesCounter;
  /** Closes `database` after a `rollback-failed`, so nothing writes on it until a restart. */
  readonly onRollbackFailed: (database: MigratedDatabase) => void;
  /**
   * Receives every error but `purge-blocked`, for development logs; never shown. A logger logs only
   * kinds and codes (as `describeHousekeepingError` does), never a `cause` or message.
   */
  readonly reportError: ReportError;
}

/** How the manual purge ended. Counts only: no ID, no path. */
export type ManualPurgeOutcome =
  /**
   * The group is deleted for good. `filesStep`: whether the file step ran without a throw.
   * `keptFiles`: the purged rows' files that stay on the device for now (`kept + failed` of the
   * step, or every distinct candidate if it threw), for the calm note of #167; 0 shows none.
   */
  | {
      readonly kind: 'purged';
      readonly purgedRows: number;
      readonly filesStep: 'done' | 'failed';
      readonly keptFiles: number;
    }
  /** The database is not `ready` (safe mode, or closed after a `rollback-failed`): nothing ran. */
  | { readonly kind: 'not-normal-mode' }
  /** The app holds other data than the confirmed group was read from: nothing ran (#354). */
  | { readonly kind: 'data-replaced' }
  /** `restore.json`, `restore-rollback.json` or `data.previous/` exists: nothing ran. */
  | { readonly kind: 'restore-marker' }
  /** The database status or the document directory could not be read: nothing ran. */
  | { readonly kind: 'check-failed' }
  /**
   * The purge threw: `purge-blocked`, `entity-not-found` (also when the group is no longer the one
   * the user confirmed), `write-failed`, `rollback-failed`, or a programmer error. The group is
   * still whole in the trash, except after `rollback-failed` or a `write-failed` at step `commit`:
   * then the outcome is uncertain, and the group may be purged or still in the trash.
   */
  | { readonly kind: 'failed'; readonly error: unknown };

/**
 * Requests the data lock and, once it holds it, checks the mode, the database and the restore
 * markers, purges the group of `confirmed.root` and runs the file step. The returned promise never
 * rejects.
 *
 * `confirmed` is the summary the confirmation showed. It was read outside the lock, so home-core
 * checks it again inside the purge's transaction and refuses a group that changed since (restored
 * and trashed again, or a larger or smaller cascade) with `entity-not-found`, deleting nothing.
 */
export function purgeTrashGroupUnderLock(
  confirmed: TrashGroupSummary,
  options: ManualPurgeOptions,
): Promise<ManualPurgeOutcome> {
  const guarded = { ...options, reportError: reportingThatNeverThrows(options.reportError) };
  return options.lock.runExclusive(() => purgeUnderLock(confirmed, guarded), {
    blocksWrites: false,
  });
}

async function purgeUnderLock(
  confirmed: TrashGroupSummary,
  options: ManualPurgeOptions,
): Promise<ManualPurgeOutcome> {
  const check = checkPreconditions(options);
  if (check.kind !== 'context') return check;
  const { context } = check;

  let purge: TrashGroupPurgeResult;
  try {
    purge = purgeTrashGroup(context, confirmed.root, confirmed);
  } catch (error: unknown) {
    // A blocked group is no error to log: the dialog explains it.
    if (!isCode(error, 'purge-blocked')) {
      options.reportError(new ManualPurgeStepFailedError('purge', error));
    }
    if (isCode(error, 'rollback-failed')) closeConnection(context.db, options);
    return { kind: 'failed', error };
  }
  // `truncated` counts nothing; a miss never fails the purge (ADR-0028 §2).
  options.checkpointMisses.record(purge.walCheckpoint, timeOf(options.clock));
  const files = await runFilesStep(
    () => options.deletePurgedFiles({ context, purge }),
    purge,
    options.reportError,
  );
  options.keptFiles.recordManual(files.keptFiles);
  return {
    kind: 'purged',
    purgedRows: purge.purgedRows,
    filesStep: files.status,
    keptFiles: files.keptFiles,
  };
}

/** The write context to purge on, or the outcome that says why nothing runs. */
export type PreconditionCheck =
  | { readonly kind: 'context'; readonly context: RepositoryContext }
  | { readonly kind: 'not-normal-mode' }
  | { readonly kind: 'data-replaced' }
  | { readonly kind: 'restore-marker' }
  | { readonly kind: 'check-failed' };

/**
 * Normal mode, the database of the confirmation and no restore marker. Never throws: in doubt
 * nothing runs. Shared with "Papierkorb leeren" (`empty-trash.ts`), which runs under the same rules.
 */
export function checkPreconditions(
  options: Pick<
    ManualPurgeOptions,
    | 'databaseStatus'
    | 'isConfirmedDatabase'
    | 'documentNames'
    | 'toleratedMarkers'
    | 'clock'
    | 'reportError'
  >,
): PreconditionCheck {
  try {
    const status = options.databaseStatus();
    if (status.kind !== 'ready') return { kind: 'not-normal-mode' };
    // Before the markers: their messages speak of the group as still in this trash.
    if (!options.isConfirmedDatabase(status.database)) return { kind: 'data-replaced' };
    if (isStoppedByRestoreMarker(options.documentNames(), options.toleratedMarkers?.())) {
      return { kind: 'restore-marker' };
    }
    return {
      kind: 'context',
      context: { db: status.database, clock: options.clock, deviceId: status.deviceId },
    };
  } catch (error: unknown) {
    options.reportError(new ManualPurgeStepFailedError('preconditions', error));
    return { kind: 'check-failed' };
  }
}

/**
 * Runs the file step after `purge` committed and counts the files it left; its throw or rejection
 * is reported as `purged-files`, never thrown. A throw deleted nothing (`purged-files-step.ts`),
 * so every distinct candidate stays. Shared with "Papierkorb leeren" (`empty-trash.ts`).
 */
export async function runFilesStep(
  step: () => PurgedFilesCounts | void | Promise<PurgedFilesCounts | void>,
  purge: { readonly filePaths: readonly string[] },
  reportError: ReportError,
): Promise<{ readonly status: 'done' | 'failed'; readonly keptFiles: number }> {
  try {
    const counts = await step();
    return { status: 'done', keptFiles: keptFileCount(counts) };
  } catch (error: unknown) {
    reportError(new ManualPurgeStepFailedError('purged-files', error));
    return { status: 'failed', keptFiles: unremovedCandidateCount(purge) };
  }
}

/**
 * Closes the connection after a `rollback-failed`. Never throws: an error is reported. Shared with
 * "Papierkorb leeren".
 */
export function closeConnection(
  database: MigratedDatabase,
  options: Pick<ManualPurgeOptions, 'onRollbackFailed' | 'reportError'>,
): void {
  try {
    options.onRollbackFailed(database);
  } catch (error: unknown) {
    options.reportError(new ManualPurgeStepFailedError('close-connection', error));
  }
}

/** Whether `error` is a `DatabaseError` with `code`. */
export function isCode(error: unknown, code: DatabaseError['detail']['code']): boolean {
  return error instanceof DatabaseError && error.detail.code === code;
}

/** The clock's time in ms UTC, or NaN if it throws: a count never fails the purge. */
export function timeOf(clock: Clock): number {
  try {
    return clock.now().getTime();
  } catch {
    return Number.NaN;
  }
}

/** A step of the manual purge, as error reports name it. */
export type ManualPurgeStep = 'preconditions' | 'purge' | 'purged-files' | 'close-connection';

/**
 * A step of the manual purge failed. `message` is fixed and holds no path or ID; the original
 * error is the `cause`, which is never logged (ADR-0026, point 3, "What errors and logs carry").
 */
export class ManualPurgeStepFailedError extends Error {
  override readonly name = 'ManualPurgeStepFailedError';
  readonly code = 'manualPurgeStepFailed';

  constructor(
    readonly step: ManualPurgeStep,
    cause: unknown,
  ) {
    super(`manual purge step failed: ${step}`, { cause });
  }
}
