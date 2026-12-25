/**
 * Facade over B1 and R0 (ADR-0012): a backup or restore runs only under the data lock and only
 * after a successful leftover cleanup. With a restore marker nothing starts and the app asks for a
 * restart; with a failed cleanup nothing starts either and the app offers to try again, and then
 * to contact support. A leftover that is only in the way of a restore (`restore-blocked`) stops no
 * backup (ADR-0012, addendum on #407). If the operation may run, it also deletes the crash guard of the
 * start cleanup (ADR-0025 §5), so the next start runs the start cleanup again.
 *
 * If this start opened next to a restore marker that cannot be deleted, or a `data.previous/` that cannot
 * be set aside, a backup runs. A restore ends before the cleanup, with nothing touched (ADR-0012, addenda
 * on #430).
 *
 * While the database slot holds `restore-recovery-failed`, nothing starts and nothing is deleted
 * either (#350): the leftovers may be all that makes the start after a reload check for a
 * connection that is still open (`restore-check.started`). If another failed start names
 * a connection that could not be closed, a backup runs, but the cleanup keeps that file (ADR-0046 §5).
 */
import type { ParseKeys } from 'i18next';

import { namesStrayConnection } from '../database/start-after-restore';
import type { StartedDatabase } from '../database/start-database';
import { DATA_PREVIOUS_FOLDER } from './backup-layout';
import type { DataLock } from './data-lock';
import {
  LeftoverCleanupFailedError,
  PreviousDataLeftError,
  RestoreMarkerLeftError,
  runLeftoverCleanup,
  type LeftoverCleanupOptions,
  type LeftoverCleanupStep,
} from './leftover-cleanup';
import { removeGuardFileAfterCleanup } from './start-cleanup-guard';

/** The data operations that run under the data lock after the leftover cleanup. */
export type DataOperationKind = 'backup' | 'restore';

/** How a data operation ended, or why it did not start. */
export type DataOperationOutcome<T> =
  /** The operation ran; `value` is its result. */
  | { readonly status: 'done'; readonly value: T }
  /**
   * A restore marker or `data.previous/` exists that this start does not tolerate, or the data is locked
   * after a restore that could not be finished (`restore-recovery-failed`): nothing was touched, the
   * user has to restart the app.
   */
  | { readonly status: 'restart-required' }
  /**
   * A leftover could not be removed: the operation did not start; nothing under `data/` changed.
   * `code` and `failedSteps` (every step that reported an error, in order) are for the support
   * email draft (ADR-0012 section 9). `failedSteps` also lists steps that reported an error
   * without failing the cleanup (`restore-staging-check`, `manual-backups`, `manual-backup-check`,
   * `pending-zip`, `pending-zip-partial`, `snapshot-partial`, `restore-recovery-guard`), and a step
   * can appear more than once (`partial`, `snapshot-partial`, `manual-backups`, once per failure).
   */
  | {
      readonly status: 'cleanup-failed';
      readonly code: LeftoverCleanupFailedError['code'];
      readonly failedSteps: readonly LeftoverCleanupStep[];
    };

/** What `runDataOperation` needs. */
export interface DataOperationOptions {
  /** A `restore` blocks every write while it holds the lock (ADR-0012 R0); a `backup` does not. */
  readonly kind: DataOperationKind;
  readonly lock: DataLock;
  /**
   * What the database slot holds (`heldDatabase`). Read once the lock is held, never before: the
   * slot can change while the operation waits.
   */
  readonly heldStart: () => StartedDatabase | undefined;
  readonly cleanup: LeftoverCleanupOptions;
}

/** `DataOperationOptions` of an operation with checks of its own before the cleanup. */
export interface RefusableDataOperationOptions<Refusal> extends DataOperationOptions {
  /**
   * Called once the lock is held, before everything else and in one synchronous step with it: why
   * the operation must not start, or null. After a refusal nothing was touched.
   */
  readonly refuse: () => Refusal | null;
}

/** The operation refused itself (`RefusableDataOperationOptions.refuse`); nothing was touched. */
export interface RefusedDataOperation<Refusal> {
  readonly status: 'refused';
  readonly refusal: Refusal;
}

/**
 * Takes the data lock, checks that the slot does not hold `restore-recovery-failed`, runs the
 * leftover cleanup and, only if that leaves nothing in the way of `kind`, deletes the start
 * cleanup's guard file and runs `operation`; releases the lock when `operation` settles. A guard
 * file that cannot be deleted is reported (step `start-cleanup-guard`) and stays; the operation
 * still runs. A restore blocks writes from taking the lock on, cleanup
 * included, until it settles (R0). An error of `operation` reaches the caller unchanged.
 * `operation` must not call `runDataOperation` itself: the lock is not re-entrant (`data-lock.ts`).
 *
 * With `refuse`, that is asked first, under the lock (`restore-start.ts`).
 */
export function runDataOperation<T>(
  options: DataOperationOptions,
  operation: () => Promise<T>,
): Promise<DataOperationOutcome<T>>;
export function runDataOperation<T, Refusal>(
  options: RefusableDataOperationOptions<Refusal>,
  operation: () => Promise<T>,
): Promise<DataOperationOutcome<T> | RefusedDataOperation<Refusal>>;
export function runDataOperation<T, Refusal>(
  options: DataOperationOptions & Partial<RefusableDataOperationOptions<Refusal>>,
  operation: () => Promise<T>,
): Promise<DataOperationOutcome<T> | RefusedDataOperation<Refusal>> {
  type Outcome = DataOperationOutcome<T> | RefusedDataOperation<Refusal>;
  const holding = { blocksWrites: options.kind === 'restore' };
  return options.lock.runExclusive(async (): Promise<Outcome> => {
    const refusal = options.refuse?.() ?? null;
    if (refusal !== null) return { status: 'refused', refusal };
    const held = options.heldStart();
    if (isLockedAfterRestore(held)) return { status: 'restart-required' };
    const toleratedMarkers = held?.toleratedMarkers ?? [];
    if (options.kind === 'restore' && toleratedMarkers.length > 0) {
      // Also if it is gone by now: this start would tolerate the new one of that name, too.
      const errors = whatStays(toleratedMarkers);
      for (const error of errors) options.cleanup.reportError(error);
      return {
        status: 'cleanup-failed',
        code: 'leftoverCleanupFailed',
        failedSteps: errors.map(({ step }) => step),
      };
    }
    const reportedSteps: LeftoverCleanupStep[] = [];
    const cleanup = runLeftoverCleanup({
      ...options.cleanup,
      toleratedMarkers,
      connectionMayBeOpen: held !== undefined && namesStrayConnection(held),
      reportError: (error) => {
        reportedSteps.push(error.step);
        options.cleanup.reportError(error);
      },
    });
    if (cleanup === 'restart-required') return { status: 'restart-required' };
    if (cleanup === 'failed' || (cleanup === 'restore-blocked' && options.kind === 'restore')) {
      return {
        status: 'cleanup-failed',
        code: 'leftoverCleanupFailed',
        failedSteps: reportedSteps,
      };
    }
    resetStartCleanupGuard(options.cleanup);
    return { status: 'done', value: await operation() };
  }, holding);
}

/** The errors the cleanup reports for the names in `tolerated`, in its order, without a look at them. */
function whatStays(tolerated: readonly string[]): readonly LeftoverCleanupFailedError[] {
  const errors: LeftoverCleanupFailedError[] = [];
  if (tolerated.includes(DATA_PREVIOUS_FOLDER)) {
    errors.push(new LeftoverCleanupFailedError('data-previous', new PreviousDataLeftError()));
  }
  if (tolerated.some((name) => name !== DATA_PREVIOUS_FOLDER)) {
    errors.push(new LeftoverCleanupFailedError('restore-marker', new RestoreMarkerLeftError()));
  }
  return errors;
}

/** Whether `started` is the lock of `hold-restore-recovery-failed.ts`. */
function isLockedAfterRestore(started: StartedDatabase | undefined): boolean {
  return started?.status.kind === 'failed' && started.status.reason === 'restore-recovery-failed';
}

/**
 * Deletes the start cleanup's guard file (B1/R0 of ADR-0025 §5). Never throws: a failure is
 * reported only, since a guard file that stays costs at most a skipped start cleanup, while a
 * stopped backup or restore would cost the user their way to a copy of the data.
 */
function resetStartCleanupGuard({ files, reportError }: LeftoverCleanupOptions): void {
  try {
    removeGuardFileAfterCleanup(files);
  } catch (error) {
    reportError(new LeftoverCleanupFailedError('start-cleanup-guard', error));
  }
}

/** A key of `de.ts` under `dataOperation`. */
type DataOperationKey = Extract<ParseKeys, `dataOperation.${string}`>;

/** The i18n keys of the message for an operation that did not start. */
export interface BlockedMessageKeys {
  readonly title: DataOperationKey;
  readonly message: DataOperationKey;
  /** The label of the "try again" button, or null if trying again cannot help. */
  readonly retry: DataOperationKey | null;
  /**
   * The label of the "contact support" button, or null if not offered. The button calls
   * `contactSupport` (`services/support/contact-support.ts`), which opens the email draft.
   */
  readonly support: DataOperationKey | null;
}

/** Maps why `operation` did not start to its message: what happened, why, and what now. */
export function blockedMessageKeys(
  status: Exclude<DataOperationOutcome<unknown>['status'], 'done'>,
  operation: DataOperationKind,
): BlockedMessageKeys {
  if (status === 'restart-required') {
    return {
      title: 'dataOperation.restartRequired.title',
      message: 'dataOperation.restartRequired.message',
      // Only a full restart lets start-up recovery finish the restore; a retry cannot.
      retry: null,
      support: null,
    };
  }
  return {
    title:
      operation === 'backup'
        ? 'dataOperation.cleanupFailed.backupTitle'
        : 'dataOperation.cleanupFailed.restoreTitle',
    message: 'dataOperation.cleanupFailed.message',
    retry: 'dataOperation.cleanupFailed.retry',
    // Retry and restart can both fail again; support is the way out of that dead end.
    support: 'dataOperation.cleanupFailed.support',
  };
}
