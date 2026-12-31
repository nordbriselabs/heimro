/**
 * The messages for a backup that ended in B2–B4 or in B5–B8 (ADR-0012 §7, §9; ADR-0013 §5–§8;
 * ADR-0017 §2): what happened, what was wrong and what now, from the texts of `de.ts` under
 * `backupFailure` (`apps/heimro/CLAUDE.md` → "Error messages"). Decided by `code` (and the
 * `reason` of `snapshot-failed` and `archive-failed`), never by a step, a check or a result code;
 * no message holds a path, a file name, an error text, a table or column name, or a byte count
 * beyond the storage the user has to free.
 */
import type { TFunction } from 'i18next';

import { megabytesRoundedUp } from '../storage-megabytes';
import type { BackupArchiveFailure } from './backup-archive';

/**
 * B2's `snapshot-failed` with `storage-full`, as home-core's `DatabaseError` detail carries it.
 * Its `bytesNeeded` can be a lower bound, so the message says "mindestens".
 */
export interface StorageFullSnapshotFailure {
  readonly code: 'snapshot-failed';
  readonly reason: 'storage-full';
  readonly bytesNeeded: number;
}

/**
 * B2–B4's `snapshot-failed` with `error`: neither storage nor damage, a port, the clock, home-core
 * or the device failed (ADR-0013 §1, §2). Also B2's failed folder creation in `runManualBackup`.
 * Its step and result code do not change the message.
 */
export interface ErrorSnapshotFailure {
  readonly code: 'snapshot-failed';
  readonly reason: 'error';
}

/**
 * B2–B4's `snapshot-failed` with `target-exists` or `not-closed`: something was left in B2's way,
 * or the working copy's connection did not close in B3 or B4. Like `error`, a retry and the ways
 * out (ADR-0013 §5, §6 point 4, §8 #59; the `DatabaseErrorDetail` docs).
 */
export interface UnfinishedSnapshotFailure {
  readonly code: 'snapshot-failed';
  readonly reason: 'target-exists' | 'not-closed';
}

/**
 * B3's `snapshot-failed` with `timeout`: loading the copy's schema took too long. A retry only,
 * without the ways out (ADR-0012 §9, "retry after a timeout"; ADR-0013 §5, §6 point 4, §8 #59).
 */
export interface TimeoutSnapshotFailure {
  readonly code: 'snapshot-failed';
  readonly reason: 'timeout';
}

/**
 * B2–B3's `snapshot-damaged`: evidence, not proof, that the data is damaged – a passing `EIO`
 * reads as `SQLITE_CORRUPT` too (ADR-0013 §3), so the message offers a retry. Its check, table,
 * column and count do not change the message.
 */
export interface DamagedSnapshotFailure {
  readonly code: 'snapshot-damaged';
}

/**
 * The failures this module has a message for: every `BackupStepsFailure` of the backup service
 * (`backup-service.ts`) as it is, and B5's `insufficient-storage`.
 */
export type BackupFailure =
  | BackupArchiveFailure
  | StorageFullSnapshotFailure
  | ErrorSnapshotFailure
  | UnfinishedSnapshotFailure
  | TimeoutSnapshotFailure
  | DamagedSnapshotFailure;

/** What the screen knows about the device beyond the failure itself. */
export interface BackupFailureContext {
  /**
   * Whether a previous manual or safety backup exists that the user could delete to make room
   * (ADR-0012 §7). Without one, the storage screen neither names nor offers that way.
   */
  readonly hasPreviousBackup: boolean;
}

/** A button of the failure screen. */
export type BackupFailureAction =
  | 'retry'
  | 'manage-storage'
  /** Offered only when a previous manual or safety backup exists (ADR-0012 §7). */
  | 'delete-previous-backup'
  | 'empty-trash';

/** What the texts are built with: the screen passes `t` of `useTranslation()` and `format`. */
export interface BackupFailureTextDeps {
  readonly t: TFunction;
  /** `format.number` (`i18n/format.ts`), so numbers follow the format locale. */
  readonly formatNumber: (value: number) => string;
}

/** The message of one failure, ready to show. */
export interface BackupFailureMessage {
  readonly title: string;
  readonly message: string;
  /** The buttons, in order, each with its label. */
  readonly actions: readonly { readonly action: BackupFailureAction; readonly label: string }[];
  /**
   * Whether the screen also offers the ways out of ADR-0012 §9 (share a finished backup, support
   * data, contact support): for every failure except too little storage and a timeout (ADR-0013
   * §5, §6), so also for `backup-too-large` in every context (ADR-0019 §1), for `snapshot-failed`
   * with `error`, `target-exists` or `not-closed`, and for `snapshot-damaged` (ADR-0013 §7,
   * amendments 5 and 6; §8, #58, #59).
   */
  readonly waysOut: boolean;
}

/** Free storage, then retry or make room by deleting the previous backup (ADR-0012 §7). */
const STORAGE_ACTIONS_WITH_PREVIOUS_BACKUP: readonly BackupFailureAction[] = Object.freeze([
  'manage-storage',
  'delete-previous-backup',
  'retry',
]);

/** Free storage, then retry: there is no previous backup to delete. */
const STORAGE_ACTIONS_WITHOUT_PREVIOUS_BACKUP: readonly BackupFailureAction[] = Object.freeze([
  'manage-storage',
  'retry',
]);

/**
 * Make the backup smaller by emptying the trash, then retry – as the text says. The ways out
 * follow these buttons, support data included (ADR-0019 §1).
 */
const TOO_LARGE_ACTIONS: readonly BackupFailureAction[] = Object.freeze(['empty-trash', 'retry']);

/** Maps a backup failure to its message. */
export function backupFailureMessage(
  failure: BackupFailure,
  context: BackupFailureContext,
  deps: BackupFailureTextDeps,
): BackupFailureMessage {
  const { t } = deps;
  switch (failure.code) {
    case 'snapshot-failed':
      return snapshotFailedMessage(failure, context, deps);
    case 'insufficient-storage':
      return storageMessage(failure.bytesNeeded, context, deps);
    case 'snapshot-damaged':
      return retryMessage({
        title: t('backupFailure.notCreatedTitle'),
        message: t('backupFailure.snapshotDamaged'),
        t,
      });
    case 'backup-too-large':
      return {
        title: t('backupFailure.notCreatedTitle'),
        message: backupTooLargeText(failure, deps),
        actions: labelled(TOO_LARGE_ACTIONS, t),
        waysOut: true,
      };
    case 'archive-failed':
      return retryMessage({
        title:
          failure.reason === 'file-changed'
            ? t('backupFailure.notCreatedTitle')
            : t('backupFailure.failedTitle'),
        message:
          failure.reason === 'file-changed'
            ? t('backupFailure.fileChanged')
            : t('backupFailure.failed'),
        t,
      });
  }
}

type SnapshotFailed = Extract<BackupFailure, { readonly code: 'snapshot-failed' }>;

/** `snapshot-failed` by its `reason`, never by its step or result code. */
function snapshotFailedMessage(
  failure: SnapshotFailed,
  context: BackupFailureContext,
  deps: BackupFailureTextDeps,
): BackupFailureMessage {
  const { t } = deps;
  switch (failure.reason) {
    case 'storage-full':
      // The same screen as B5's exact check (ADR-0013 §5): B2's estimate.
      return storageMessage(failure.bytesNeeded, context, deps);
    case 'error':
      return retryMessage({
        title: t('backupFailure.failedTitle'),
        message: t('backupFailure.snapshotError'),
        t,
      });
    case 'target-exists':
      return retryMessage({
        title: t('backupFailure.failedTitle'),
        message: t('backupFailure.snapshotTargetExists'),
        t,
      });
    case 'not-closed':
      return retryMessage({
        title: t('backupFailure.failedTitle'),
        message: t('backupFailure.snapshotNotClosed'),
        t,
      });
    case 'timeout':
      // A retry as it is, without the ways out (ADR-0013 §5).
      return retryMessage({
        title: t('backupFailure.notCreatedTitle'),
        message: t('backupFailure.snapshotTimeout'),
        t,
        waysOut: false,
      });
  }
}

/** A failure whose only button is "Erneut versuchen", followed by the ways out unless refused. */
function retryMessage({
  title,
  message,
  t,
  waysOut = true,
}: {
  readonly title: string;
  readonly message: string;
  readonly t: TFunction;
  readonly waysOut?: boolean;
}): BackupFailureMessage {
  return { title, message, actions: labelled(['retry'], t), waysOut };
}

/** Too little storage: names deleting the previous backup only when there is one. */
function storageMessage(
  bytesNeeded: number,
  context: BackupFailureContext,
  deps: BackupFailureTextDeps,
): BackupFailureMessage {
  const { t, formatNumber } = deps;
  const megabytes = formatNumber(megabytesRoundedUp(bytesNeeded));
  return {
    title: t('backupFailure.notCreatedTitle'),
    message: context.hasPreviousBackup
      ? t('backupFailure.storageWithPreviousBackup', { megabytes })
      : t('backupFailure.storageWithoutPreviousBackup', { megabytes }),
    actions: labelled(
      context.hasPreviousBackup
        ? STORAGE_ACTIONS_WITH_PREVIOUS_BACKUP
        : STORAGE_ACTIONS_WITHOUT_PREVIOUS_BACKUP,
      t,
    ),
    waysOut: false,
  };
}

/**
 * `backup-too-large` by `cap`, in plain words and without byte counts. For `entries` the text
 * counts files: `actual` and `limit` include the database's entry, so both lose one.
 * Also for the safety backup of a restore (`restore-failure-message.ts`).
 */
export function backupTooLargeText(failure: BackupTooLarge, deps: BackupFailureTextDeps): string {
  const { t, formatNumber } = deps;
  switch (failure.cap) {
    case 'entries':
      // Not `count`: i18next reads that as a plural count.
      return t('backupFailure.tooManyFiles', {
        files: formatNumber(failure.actual - 1),
        limit: formatNumber(failure.limit - 1),
      });
    case 'missing-files':
      return t('backupFailure.tooManyMissingFiles', {
        missing: formatNumber(failure.actual),
        limit: formatNumber(failure.limit),
      });
    case 'manifest-bytes':
      return t('backupFailure.listTooLarge');
  }
}

type BackupTooLarge = Extract<BackupFailure, { readonly code: 'backup-too-large' }>;

function labelled(
  actions: readonly BackupFailureAction[],
  t: TFunction,
): BackupFailureMessage['actions'] {
  return actions.map((action) => ({ action, label: actionLabel(action, t) }));
}

function actionLabel(action: BackupFailureAction, t: TFunction): string {
  switch (action) {
    case 'retry':
      return t('backupFailure.action.retry');
    case 'manage-storage':
      return t('backupFailure.action.manageStorage');
    case 'delete-previous-backup':
      return t('backupFailure.action.deletePreviousBackup');
    case 'empty-trash':
      return t('backupFailure.action.emptyTrash');
  }
}
