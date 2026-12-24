/**
 * The message keys of safe mode (ADR-0011 point 7, as amended by ADR-0012 amendment 4): what
 * happened (title), what was wrong and what now (message), and the buttons the screen offers –
 * manage storage, retry, create a backup and restore a backup, each where it can help
 * (`apps/heimro/CLAUDE.md` → "Error messages"). Keys of `de.ts` under `safeMode`, never raw
 * error text: decided by the failed start's `reason`, `restartRequired`, `storageFull` and
 * `bytesNeeded`, and by whether the start holds a connection.
 *
 * A full restart and an app update are steps the user takes outside Heimro, so they are part of
 * the message, never a button.
 */
import type { ParseKeys } from 'i18next';

import { megabytesRoundedUp } from '../storage-megabytes';
import type { DatabaseStatus, StartedDatabase } from './start-database';

/** The safe-mode message that names the megabytes to free; its text needs `megabytes`. */
type StorageFullAtLeastKey = 'safeMode.message.storageFullAtLeast';

/**
 * A key of `de.ts` under `safeMode` whose text needs no value. The key that does is kept apart
 * (`SafeModeMessage`), so the type check makes the screen pass its value.
 */
type SafeModeKey = Exclude<Extract<ParseKeys, `safeMode.${string}`>, StorageFullAtLeastKey>;

/** The failed status of `startDatabase`. */
export type FailedStartStatus = Extract<DatabaseStatus, { readonly kind: 'failed' }>;

/** What safe mode knows about the failed start. */
export interface SafeModeFailure {
  readonly status: FailedStartStatus;
  /**
   * Whether the start holds an open connection to `data/home.db` (`StartedDatabase.connection`
   * is not null). A backup reads the live database through it (ADR-0012 B2), so without one
   * there is nothing to back up.
   */
  readonly hasConnection: boolean;
}

/**
 * What safe mode knows about `started`, or null if it is ready and safe mode is left. The one
 * place that derives `hasConnection`, for the screen's first render and for the retry's outcome.
 */
export function safeModeFailureOf(started: StartedDatabase): SafeModeFailure | null {
  if (started.status.kind === 'ready') return null;
  return { status: started.status, hasConnection: started.connection !== null };
}

/**
 * A button of safe mode: `manage-storage` opens the device's storage settings (as in
 * `repository-error-message.ts`), `retry` starts the database again, `create-backup` backs up the
 * live database (ADR-0012 §3), `restore-backup` restores a picked backup (ADR-0012 §4, which R0
 * allows in safe mode, also without a connection).
 */
export type SafeModeAction = 'manage-storage' | 'retry' | 'create-backup' | 'restore-backup';

/**
 * The message key of one failure. Only `storageFullAtLeast` carries a value: the megabytes that
 * must be free, rounded up, which the screen formats with `format.number` and passes to `t` as
 * `megabytes`.
 */
type SafeModeMessage =
  | { readonly message: SafeModeKey }
  | { readonly message: StorageFullAtLeastKey; readonly megabytesToFree: number };

/** The keys of one safe-mode message. */
export type SafeModeMessageKeys = SafeModeMessage & {
  readonly title: SafeModeKey;
  /** The buttons in order, each with its label key; empty where only the message's step helps. */
  readonly actions: readonly { readonly kind: SafeModeAction; readonly label: SafeModeKey }[];
};

const ACTION_LABELS: Readonly<Record<SafeModeAction, SafeModeKey>> = Object.freeze({
  'manage-storage': 'safeMode.action.manageStorage',
  retry: 'safeMode.action.retry',
  'create-backup': 'safeMode.action.createBackup',
  'restore-backup': 'safeMode.action.restoreBackup',
});

/**
 * Reasons a second start cannot fix: the database belongs to another version of Heimro, so only
 * an update helps. Every other reason may be passing (storage, a locked file, a failed copy), so
 * safe mode offers to retry (founder decision, 2026-12-06).
 */
const RETRY_CANNOT_HELP: ReadonlySet<FailedStartStatus['reason']> = new Set([
  'database-newer-than-app',
  'migration-history-mismatch',
]);

/**
 * Reasons whose state only the start-up recovery may touch: safe mode offers no button for them,
 * whatever else the status says.
 */
const RECOVERY_OWNS: ReadonlySet<FailedStartStatus['reason']> = new Set([
  'data-folder-unexpected',
  'restore-recovery-failed',
]);

/**
 * Whether a second start may fix `status`, so safe mode offers "Erneut versuchen" and the retry
 * runs. Not with `restartRequired` (only a full restart helps), not for a state the start-up
 * recovery owns (`RECOVERY_OWNS`), and not where only an update helps – unless storage ran out,
 * which freeing storage and retrying always may fix.
 */
export function retryCanHelp(status: FailedStartStatus): boolean {
  if (status.restartRequired) return false;
  if (RECOVERY_OWNS.has(status.reason)) return false;
  return status.storageFull || !RETRY_CANNOT_HELP.has(status.reason);
}

/** Title and message of one failure, before the actions are chosen. */
type SafeModeTexts = SafeModeMessage & { readonly title: SafeModeKey };

/** A general message that still names next steps: retry, restart, then update. */
const UNEXPECTED: SafeModeTexts = Object.freeze({
  title: 'safeMode.title.cannotOpen',
  message: 'safeMode.message.unexpected',
});

/** The data was not opened, because only the start-up recovery may touch its folder. */
const DATA_FOLDER_UNEXPECTED: SafeModeTexts = Object.freeze({
  title: 'safeMode.title.cannotOpen',
  message: 'safeMode.message.dataFolderUnexpected',
});

/** An interrupted restore could not be repaired, and trying again may help. */
const REPAIR_FAILED: SafeModeTexts = Object.freeze({
  title: 'safeMode.title.repairFailed',
  message: 'safeMode.message.repairFailed',
});

/** Only a full restart helps; on Android perhaps only one of the phone (ADR-0046 §5). */
const REPAIR_RESTART_REQUIRED: SafeModeTexts = Object.freeze({
  title: 'safeMode.title.restartRequired',
  message: 'safeMode.message.repairRestartRequired',
});

/**
 * Maps a failed start to its safe-mode keys.
 *
 * - `restore-recovery-failed`: its own texts, also with `restartRequired`, and no button of safe mode:
 *   the message has its own ones (`features/backup/repair-failed-notice.tsx`).
 * - `restartRequired`: a ROLLBACK failed and the connection may still be inside a transaction
 *   (home-core's `SnapshotKeptReason`), so only a full restart helps; no button touches the
 *   database before it.
 * - `storageFull`: freeing storage and retrying helps, so `manage-storage` and `retry` come first;
 *   no backup, which needs free storage itself and would fail.
 * - `data-folder-unexpected`: the start-up recovery (ADR-0012 §5, #59) owns that state; R0
 *   refuses a restore while a restore marker exists, so no action here touches it. Sharing what is
 *   left on the device is offered by the backup screen, which Home leads to (ADR-0051).
 */
export function safeModeMessageKeys(failure: SafeModeFailure): SafeModeMessageKeys {
  const { status } = failure;
  if (status.reason === 'restore-recovery-failed') {
    return withActions(status.restartRequired ? REPAIR_RESTART_REQUIRED : REPAIR_FAILED, []);
  }
  if (status.restartRequired) {
    return withActions(
      { title: 'safeMode.title.restartRequired', message: 'safeMode.message.restartRequired' },
      [],
    );
  }
  return withActions(textsFor(status), offeredActions(failure));
}

/**
 * Storage settings only for lack of storage, retry where `retryCanHelp`, a backup only with a
 * connection and enough storage, a restore unless the data folder is in a state only the start-up
 * recovery may touch.
 */
function offeredActions({ status, hasConnection }: SafeModeFailure): SafeModeAction[] {
  if (RECOVERY_OWNS.has(status.reason)) return [];
  const actions: SafeModeAction[] = [];
  if (status.storageFull) actions.push('manage-storage');
  if (retryCanHelp(status)) actions.push('retry');
  if (hasConnection && !status.storageFull) actions.push('create-backup');
  actions.push('restore-backup');
  return actions;
}

/**
 * By `storageFull`, then by `reason`. Every reason is listed, so a code `home-core` adds fails
 * the type check until it has a message. Codes that the start never produces, and those without
 * a step of their own for the user, get the general message.
 *
 * These texts are shown only without `restartRequired`; `safeModeMessageKeys` shows that of
 * `restore-recovery-failed` also with it, without calling this. Every message shown next to
 * `create-backup` – all but the two storage messages, `dataFolderUnexpected` and `repairFailed`,
 * which never offer it – warns that a backup made now replaces the previous backup on the device
 * (ADR-0012 B8), and none recommends the backup as the fix.
 */
function textsFor(status: FailedStartStatus): SafeModeTexts {
  if (status.storageFull) return storageFullTexts(status.bytesNeeded);
  switch (status.reason) {
    case 'database-newer-than-app':
      return {
        title: 'safeMode.title.updateApp',
        message: 'safeMode.message.databaseNewerThanApp',
      };
    case 'migration-history-mismatch':
      return {
        title: 'safeMode.title.cannotOpen',
        message: 'safeMode.message.migrationHistoryMismatch',
      };
    case 'migration-failed':
      return { title: 'safeMode.title.cannotOpen', message: 'safeMode.message.migrationFailed' };
    case 'snapshot-failed':
      return { title: 'safeMode.title.cannotOpen', message: 'safeMode.message.snapshotFailed' };
    case 'data-folder-unexpected':
      return DATA_FOLDER_UNEXPECTED;
    case 'restore-recovery-failed':
      return REPAIR_FAILED;
    case 'connection-setup-failed':
    case 'unexpected':
    case 'snapshot-damaged':
    case 'unknown-enum-value':
    case 'invalid-stored-value':
    case 'device-id-invalid':
    case 'write-failed':
    case 'entity-not-found':
    case 'entity-deleted':
    case 'entity-exists':
    case 'order-mismatch':
    case 'assignment-mismatch':
    case 'read-failed':
    case 'rollback-failed':
    case 'purge-blocked':
    case 'restore-blocked':
    case 'checkpoint-failed':
    case 'restore-number-failed':
      return UNEXPECTED;
  }
}

/**
 * Lack of storage: names the megabytes to free, rounded up and with "mindestens" like the backup's
 * storage messages, when the start knows them (`bytesNeeded`); otherwise the text without a number.
 */
function storageFullTexts(bytesNeeded: number | null): SafeModeTexts {
  const title = 'safeMode.title.storageFull';
  if (bytesNeeded === null) return { title, message: 'safeMode.message.storageFull' };
  return {
    title,
    message: 'safeMode.message.storageFullAtLeast',
    megabytesToFree: megabytesRoundedUp(bytesNeeded),
  };
}

function withActions(
  texts: SafeModeTexts,
  actions: readonly SafeModeAction[],
): SafeModeMessageKeys {
  return {
    ...texts,
    actions: actions.map((kind) => ({ kind, label: ACTION_LABELS[kind] })),
  };
}
