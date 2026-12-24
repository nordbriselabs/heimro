/**
 * "Papierkorb leeren" (ADR-0026, point 3, "Manual purge" and "Empty trash"; #166), after the user
 * confirmed it: home-core's `emptyTrash` under the app-wide data lock, with the same safety rules
 * as "Endgültig löschen" (`manual-purge.ts`), all checked inside the lock, right before the run:
 * only in normal mode, only in the database the confirmed groups were read from (#354), never while
 * `restore.json`, `restore-rollback.json` or `data.previous/` exists, except one that this start
 * tolerates (`toleratedMarkers`; ADR-0012, addenda on #430), and never beside a backup, a restore or a
 * support data write (ADR-0012 B1, R0).
 *
 * home-core purges every confirmed trash group, as it was confirmed, in its own transaction (a
 * group trashed or changed after the confirmation stays in the trash), oldest first, in passes
 * until nothing
 * more is freed. Between two groups it awaits `onProgress`, with no transaction open, so the screen
 * can draw its progress. A group is purged whole or not at all: whatever ends the run (an error, a
 * crash, the app being closed), groups purged before stay purged and every other group stays whole
 * in the trash. After the run's last `COMMIT` home-core runs the WAL checkpoint (ADR-0028 §2);
 * then, still under the lock, the purged rows' files go to the file step (ADR-0026, point 4; #51).
 * A failing file step never undoes the purge: a file left behind is an orphan for the cleanup.
 *
 * If the run throws (listing the groups failed, a programmer error, or `onProgress` threw), the
 * groups purged before stay purged, but their file paths are lost with the throw: those files are
 * left to the orphan cleanup (ADR-0026, point 5), as after a crash.
 *
 * Pure over injected dependencies. Never rejects: every error comes back in the outcome.
 */
import {
  emptyTrash,
  type BlockedTrashGroup,
  type EmptyTrashProgress,
  type FailedTrashGroup,
  type RepositoryContext,
  type TrashGroupSummary,
  type TrashPurgeResult,
} from '@nordbrise/home-core';

import type { PurgedFilesCounts } from '../housekeeping/purged-files-step';
import { reportingThatNeverThrows } from '../report-safely';
import {
  checkPreconditions,
  closeConnection,
  ManualPurgeStepFailedError,
  runFilesStep,
  timeOf,
  type ManualPurgeOptions,
} from './manual-purge';

/** What the file step gets: the run's result, whose `filePaths` are the candidates. */
export interface EmptyTrashFilesInput {
  readonly context: RepositoryContext;
  /** Never logged: `filePaths` are stored paths. */
  readonly purge: TrashPurgeResult;
}

/** What `emptyTrashUnderLock` needs: the options of the manual purge, with its own file step. */
export interface EmptyTrashOptions extends Omit<ManualPurgeOptions, 'deletePurgedFiles'> {
  /**
   * The groups the confirmation showed, as read for it. The run purges only these, each only as it
   * was confirmed (home-core checks it inside each group's transaction): a group trashed or changed
   * while the run waited for the data lock is never deleted unconfirmed (ADR-0026 §2).
   */
  readonly confirmed: readonly TrashGroupSummary[];
  /** Deletes the purged rows' files after the run, still under the lock. May throw or reject. */
  readonly deletePurgedFiles: (
    input: EmptyTrashFilesInput,
  ) => PurgedFilesCounts | void | Promise<PurgedFilesCounts | void>;
  /**
   * Called after each group, with no transaction open; the run awaits it before the next group.
   * What it throws ends the run, which then comes back as `failed`.
   */
  readonly onProgress?: (progress: EmptyTrashProgress) => void | Promise<void>;
}

/**
 * The file step after the run: `done` or `failed` (its throw, reported), or `skipped` when no group
 * was purged or a `rollback-failed` stopped the run.
 */
export type EmptyTrashFilesStep = 'done' | 'failed' | 'skipped';

/** How "Papierkorb leeren" ended. Counts and groups only: no path. */
export type EmptyTrashOutcome =
  /**
   * The run went through every group it could. `blocked`: the groups still blocked at the end,
   * oldest first (for the dialog of ADR-0026 §2). `failed`: groups whose purge failed and rolled
   * back; each is whole in the trash, except after `rollback-failed` or a `write-failed` at
   * `commit`. `stopped`: a `rollback-failed` ended the run early and the connection was closed.
   * `keptFiles`: the purged rows' files that stay on the device for now, counted as for
   * "Endgültig löschen" (`ManualPurgeOutcome`), for the calm note (#285); 0 shows none. Also 0
   * without a file step: after a `stopped` run the number is not known, and the files are left to
   * the orphan cleanup.
   */
  | {
      readonly kind: 'emptied';
      readonly purgedGroups: number;
      readonly blocked: readonly BlockedTrashGroup[];
      readonly failed: readonly FailedTrashGroup[];
      readonly stopped: boolean;
      readonly filesStep: EmptyTrashFilesStep;
      readonly keptFiles: number;
    }
  /** The database is not `ready` (safe mode, or closed after a `rollback-failed`): nothing ran. */
  | { readonly kind: 'not-normal-mode' }
  /** The app holds other data than the confirmed groups were read from: nothing ran (#354). */
  | { readonly kind: 'data-replaced' }
  /** `restore.json`, `restore-rollback.json` or `data.previous/` exists: nothing ran. */
  | { readonly kind: 'restore-marker' }
  /** The database status or the document directory could not be read: nothing ran. */
  | { readonly kind: 'check-failed' }
  /**
   * The run threw: `read-failed` before anything was written, or an error later. Groups purged
   * before stay purged; every other group is whole in the trash.
   */
  | { readonly kind: 'failed'; readonly error: unknown };

/**
 * Requests the data lock and, once it holds it, checks the mode, the database and the restore
 * markers, empties the trash and runs the file step. The returned promise never rejects.
 */
export function emptyTrashUnderLock(options: EmptyTrashOptions): Promise<EmptyTrashOutcome> {
  const guarded = { ...options, reportError: reportingThatNeverThrows(options.reportError) };
  return options.lock.runExclusive(() => emptyUnderLock(guarded), { blocksWrites: false });
}

async function emptyUnderLock(options: EmptyTrashOptions): Promise<EmptyTrashOutcome> {
  const check = checkPreconditions(options);
  if (check.kind !== 'context') return check;
  const { context } = check;

  let purge: TrashPurgeResult;
  try {
    purge = await emptyTrash(context, {
      confirmed: options.confirmed,
      ...(options.onProgress === undefined ? {} : { onProgress: options.onProgress }),
    });
  } catch (error: unknown) {
    options.reportError(new ManualPurgeStepFailedError('purge', error));
    return { kind: 'failed', error };
  }
  for (const { error } of purge.failed) {
    options.reportError(new ManualPurgeStepFailedError('purge', error));
  }
  // `truncated` and `skipped` count nothing; a miss never fails the purge (ADR-0028 §2).
  options.checkpointMisses.record(purge.walCheckpoint, timeOf(options.clock));
  let filesStep: EmptyTrashFilesStep = 'skipped';
  let keptFiles = 0;
  if (purge.stopped) {
    // After `rollback-failed` the connection's state is unknown: nothing more runs on it, and the
    // files of the groups purged before are left to the orphan cleanup.
    closeConnection(context.db, options);
  } else if (purge.purgedGroups > 0) {
    const files = await runFilesStep(
      () => options.deletePurgedFiles({ context, purge }),
      purge,
      options.reportError,
    );
    filesStep = files.status;
    keptFiles = files.keptFiles;
    options.keptFiles.recordManual(keptFiles);
  }
  return {
    kind: 'emptied',
    purgedGroups: purge.purgedGroups,
    blocked: purge.blocked,
    failed: purge.failed,
    stopped: purge.stopped,
    filesStep,
    keptFiles,
  };
}
