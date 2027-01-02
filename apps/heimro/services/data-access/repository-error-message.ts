/**
 * The message keys for an error a repository call threw (`apps/heimro/CLAUDE.md` → "Error
 * messages"): what happened (title), what was wrong and what now (message), and the button that
 * leads on. Keys of `de.ts` under `dataAccess.error`, never raw error text: decided by the error's
 * type and `detail.code` (for `write-failed` also `step` and `reason`), never by an ID, a table, a
 * column or a driver message.
 */
import { DatabaseError, type DatabaseErrorDetail } from '@nordbrise/home-core';
import type { ParseKeys } from 'i18next';

import { EntryDeletedError, ParentDeletedError, type ParentEntity } from './entry-deleted';
import {
  DataReplacedError,
  RestartRequiredError,
  WritesBlockedError,
} from './guarded-repositories';

/** A key of `de.ts` under `dataAccess.error`. */
type DataAccessErrorKey = Extract<ParseKeys, `dataAccess.error.${string}`>;

/**
 * The button of the message: `retry` repeats the call, `reload` reads what the screen shows from
 * the database again, `manage-storage` opens the device's storage settings.
 */
export type RepositoryErrorAction = 'retry' | 'reload' | 'manage-storage';

/** The keys of one message. */
export interface RepositoryErrorKeys {
  readonly title: DataAccessErrorKey;
  readonly message: DataAccessErrorKey;
  /**
   * The button with its label key, or null where no button can help (the message names the
   * step, such as a full restart or an app update) and the screen offers only to close it.
   */
  readonly action: {
    readonly kind: RepositoryErrorAction;
    readonly label: DataAccessErrorKey;
  } | null;
}

const ACTION_LABELS: Readonly<Record<RepositoryErrorAction, DataAccessErrorKey>> = Object.freeze({
  retry: 'dataAccess.error.action.retry',
  reload: 'dataAccess.error.action.reload',
  'manage-storage': 'dataAccess.error.action.manageStorage',
});

function keys(
  title: DataAccessErrorKey,
  message: DataAccessErrorKey,
  action: RepositoryErrorAction | null,
): RepositoryErrorKeys {
  return {
    title,
    message,
    action: action === null ? null : { kind: action, label: ACTION_LABELS[action] },
  };
}

/** Any error that is neither typed nor from a repository: a general message with a next step. */
const UNEXPECTED = keys('dataAccess.error.unexpectedTitle', 'dataAccess.error.unexpected', 'retry');

/**
 * A ROLLBACK failed in this call: the connection may still be inside the
 * transaction, so no button – retrying would read or write on it (home-core docs); only a full
 * restart helps.
 */
const ROLLBACK_FAILED = keys(
  'dataAccess.error.restartRequiredTitle',
  'dataAccess.error.rollbackFailed',
  null,
);

/**
 * A call refused because a ROLLBACK failed in an earlier call, possibly on another screen: its own
 * text, since this screen may only read or may never have saved. Only committed data is kept – the
 * transaction whose ROLLBACK failed ends with the connection's close or the restart. Still no
 * button, so the save lock stays closed (`save-lock.ts`).
 */
const RESTART_REQUIRED = keys(
  'dataAccess.error.restartRequiredTitle',
  'dataAccess.error.restartRequired',
  null,
);

/**
 * A call on repositories of a database the app no longer holds, from a flow that was still open when
 * the data were replaced. No button: neither a retry nor a reload over them can work, and the
 * screens show the new data already.
 */
const DATA_REPLACED = keys(
  'dataAccess.error.dataReplacedTitle',
  'dataAccess.error.dataReplaced',
  null,
);

/** "Neu laden" of a form found its entry deleted; an earlier save may have landed before (#750). */
const ENTRY_DELETED = keys(
  'dataAccess.error.entryDeletedTitle',
  'dataAccess.error.entryDeleted',
  'reload',
);

/** "Neu laden" of a form found what its new entry belongs to deleted (#760). */
const PARENT_DELETED: Readonly<Record<ParentEntity, RepositoryErrorKeys>> = Object.freeze({
  property: keys(
    'dataAccess.error.propertyDeletedTitle',
    'dataAccess.error.propertyDeleted',
    'reload',
  ),
  floor: keys('dataAccess.error.floorDeletedTitle', 'dataAccess.error.floorDeleted', 'reload'),
  room: keys('dataAccess.error.roomDeletedTitle', 'dataAccess.error.roomDeleted', 'reload'),
});

/**
 * Maps an error thrown by a call of `Repositories` (`guarded-repositories.ts`), or the
 * `EntryDeletedError` or `ParentDeletedError` of a form's recheck, to its keys.
 */
export function repositoryErrorKeys(error: unknown): RepositoryErrorKeys {
  if (error instanceof EntryDeletedError) return ENTRY_DELETED;
  if (error instanceof ParentDeletedError) return PARENT_DELETED[error.parent];
  if (error instanceof WritesBlockedError) {
    return keys('dataAccess.error.notSavedTitle', 'dataAccess.error.writesBlocked', 'retry');
  }
  if (error instanceof RestartRequiredError) return RESTART_REQUIRED;
  if (error instanceof DataReplacedError) return DATA_REPLACED;
  if (error instanceof DatabaseError) return databaseErrorKeys(error.detail);
  return UNEXPECTED;
}

/**
 * By `code`. Every code is listed, so a code `home-core` adds fails the type check until it has
 * a message. The codes of the start, migration and backup paths never come from a repository
 * call; they get the general message. So do `purge-blocked`, which only the purge throws and whose
 * dialog (ADR-0026 §2) `features/trash/purge-group.ts` shows before it would get here (#165), and
 * `restore-blocked`, which only the trash restore throws and whose dialog
 * `features/trash/restore-group.ts` shows before it would get here (#191), naming the other item
 * in plain words. And `checkpoint-failed`, which only
 * `checkpointWal` throws; its callers catch it and never show it (ADR-0028 §2). And
 * `restore-number-failed`, which only the last part of a restore's check throws (ADR-0055 §1).
 */
function databaseErrorKeys(detail: DatabaseErrorDetail): RepositoryErrorKeys {
  switch (detail.code) {
    case 'write-failed':
      return writeFailedKeys(detail);
    case 'entity-not-found':
      return keys('dataAccess.error.notSavedTitle', 'dataAccess.error.entityNotFound', 'reload');
    case 'entity-deleted':
      return keys('dataAccess.error.notSavedTitle', 'dataAccess.error.entityDeleted', 'reload');
    case 'entity-exists':
      return keys('dataAccess.error.alreadySavedTitle', 'dataAccess.error.entityExists', 'reload');
    case 'order-mismatch':
      return keys('dataAccess.error.notSavedTitle', 'dataAccess.error.orderMismatch', 'reload');
    case 'assignment-mismatch':
      return keys(
        'dataAccess.error.notSavedTitle',
        'dataAccess.error.assignmentMismatch',
        'reload',
      );
    case 'read-failed':
      return keys('dataAccess.error.notLoadedTitle', 'dataAccess.error.readFailed', 'retry');
    case 'rollback-failed':
      return ROLLBACK_FAILED;
    case 'unknown-enum-value':
    case 'invalid-stored-value':
      return keys(
        'dataAccess.error.unreadableTitle',
        'dataAccess.error.storedValueUnreadable',
        null,
      );
    case 'connection-setup-failed':
    case 'database-newer-than-app':
    case 'migration-history-mismatch':
    case 'snapshot-failed':
    case 'snapshot-damaged':
    case 'migration-failed':
    case 'device-id-invalid':
    case 'purge-blocked':
    case 'restore-blocked':
    case 'checkpoint-failed':
    case 'restore-number-failed':
      return UNEXPECTED;
  }
}

type WriteFailed = Extract<DatabaseErrorDetail, { readonly code: 'write-failed' }>;

/**
 * A failed `COMMIT` may still be replayed after a crash (WAL), so it says "maybe saved" and
 * reloads, whatever its reason; before the commit, nothing was written.
 */
function writeFailedKeys(detail: WriteFailed): RepositoryErrorKeys {
  if (detail.step === 'commit') {
    return keys('dataAccess.error.maybeSavedTitle', 'dataAccess.error.commitUncertain', 'reload');
  }
  if (detail.reason === 'storage-full') {
    return keys('dataAccess.error.notSavedTitle', 'dataAccess.error.storageFull', 'manage-storage');
  }
  return keys('dataAccess.error.notSavedTitle', 'dataAccess.error.writeFailed', 'retry');
}
