/** The one check for a failed ROLLBACK, for everything that has to stop or ask for a restart then. */
import { DatabaseError } from '@nordbrise/home-core';

/**
 * Whether `error` is `rollback-failed`: the connection may still be inside the transaction. False
 * for `RestartRequiredError`, as a call refused after a failed rollback wrote nothing itself.
 */
export function isRollbackFailed(error: unknown): boolean {
  return error instanceof DatabaseError && error.detail.code === 'rollback-failed';
}
