/**
 * The failure mapping of a restore's check of its staged copy (ADR-0014 §1–§3), shared by R4–R7:
 * which `BackupError` a failure at a given call site becomes. home-core decides by the call that
 * failed and by the SQLite result code on the error's cause chain, and reads nothing else from it.
 * Internal: not exported from `src/index.ts`.
 */
import { sqliteErrorCode } from '../database/driver-error';
import { BackupError, type BackupCorruptedReason, type RestoreCheckStep } from './errors';
import { isToolingCode, reportsStorageFull } from './snapshot-failure';

/** Where in the restore's check a failure happened. */
export interface RestoreFailureSite {
  readonly step: RestoreCheckStep;
  /** R1's estimate for the whole restore, which every `insufficient-storage` reports. */
  readonly bytesNeeded: number;
}

/**
 * Maps `error`, thrown by a call on the backup file (the open of the staged copy, its setup, a
 * check of R4 or R6), in this order:
 * 1. `SQLITE_FULL`, or a failure home-core classified as `storage-full`: `insufficient-storage`;
 * 2. a result code off the list of ADR-0013 §3: `backup-corrupted` with `reason`, and no table,
 *    column or count;
 * 3. anything else (a listed code, or no code at all, such as a `TypeError`):
 *    `restore-check-failed` with the site's step.
 */
export function fileFailure(
  error: unknown,
  site: RestoreFailureSite,
  reason: BackupCorruptedReason,
): BackupError {
  if (reportsStorageFull(error)) return insufficientStorage(error, site.bytesNeeded);
  const resultCode = sqliteErrorCode(error);
  if (resultCode !== null && !isToolingCode(resultCode)) {
    return new BackupError(Object.freeze({ code: 'backup-corrupted', reason }), { cause: error });
  }
  return restoreCheckFailed(site.step, error);
}

/**
 * Maps `error`, thrown by a call that is never the file's (a port that does not read it, a
 * scratch database, home-core's own checks of what a port returned, R7): `insufficient-storage`
 * for `SQLITE_FULL`, else `restore-check-failed` with the site's step.
 */
export function toolingFailure(error: unknown, site: RestoreFailureSite): BackupError {
  if (reportsStorageFull(error)) return insufficientStorage(error, site.bytesNeeded);
  return restoreCheckFailed(site.step, error);
}

/** `insufficient-storage` after `SQLITE_FULL`: R1's figure, and nothing measured (ADR-0014 §6). */
export function insufficientStorage(error: unknown, bytesNeeded: number): BackupError {
  return new BackupError(
    Object.freeze({ code: 'insufficient-storage', bytesNeeded, bytesAvailable: null }),
    { cause: error },
  );
}

/** `restore-check-failed` at `step`, with the primary result code of `error` as a hint. */
export function restoreCheckFailed(
  step: RestoreCheckStep,
  error: unknown,
  reason: 'error' | 'not-closed' = 'error',
): BackupError {
  return new BackupError(
    Object.freeze({
      code: 'restore-check-failed',
      step,
      reason,
      resultCode: sqliteErrorCode(error),
    }),
    { cause: error },
  );
}
