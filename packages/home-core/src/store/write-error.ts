/**
 * Turning a driver error during a write into the typed `write-failed` error, so the app only ever
 * sees a `DatabaseError` (ADR-0011, point 2).
 */
import { isStorageFull } from '../database/driver-error';
import { DatabaseError, type WriteStep } from '../database/errors';
import type { SyncedEntity } from '../sync';

/** What `writeFailed` needs. */
export interface WriteFailedOptions {
  /** The step that threw. */
  readonly step: WriteStep;
  /** The table of the failing statement, or null (see the `write-failed` detail). */
  readonly entity: SyncedEntity | 'change_log' | null;
  /** What the driver threw. */
  readonly error: unknown;
}

/**
 * A `write-failed` error for what the driver threw, classified as `storage-full` or `error`.
 *
 * The driver's error becomes the hidden `cause` only: Drizzle's query errors can name the bound
 * parameters in their message (written values, the device ID), so neither `message` nor `detail`
 * ever takes anything from it.
 */
export function writeFailed({ step, entity, error }: WriteFailedOptions): DatabaseError {
  return new DatabaseError(
    {
      code: 'write-failed',
      step,
      reason: isStorageFull(error) ? 'storage-full' : 'error',
      entity,
    },
    { cause: error },
  );
}
