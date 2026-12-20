import { eq } from 'drizzle-orm';
import { DatabaseError } from '../database/errors';
import {
  checkCalibrationInput,
  type Calibration,
  type CalibrationInput,
  type CalibrationInputError,
} from '../entities/calibration';
import {
  encodeCalibrationPoint,
  parseCalibrationPoint,
  type NormalizedPoint,
} from '../entities/drawing-format';
import type { Result } from '../entities/validation';
import { calibration } from '../schema/drawing';
import {
  EntityWriteRejectedError,
  insertEntity,
  readActiveRow,
  refuseNonStringId,
  softDeleteEntity,
} from '../store/entity-writes';
import type { SyncedRow } from '../store/synced-tables';
import { writeTransaction } from '../store/transaction';
import type { EntityId } from '../sync';
import { requireActiveAssignment } from './chain';
import type { RepositoryContext } from './context';
import { entityColumns, readRows, whereActive } from './reads';

/**
 * Stores and reads the calibration of a Photo (spec F4): two points and the real length between
 * them, from which `estimateLengthCm` estimates lengths. A Photo has at most one active
 * calibration (the partial unique index `calibration_photo_id_active_unique_idx`). Deleting is
 * the trash's (`TrashRepository`).
 */
export interface CalibrationRepository {
  /**
   * Sets the calibration of the Photo `input.photoId`, replacing the active one if there is one,
   * in one transaction: the Photo and its chain are checked to be active, the old calibration
   * goes to the trash as its own group (so the user can still restore it, and its stored text is
   * never parsed, so a broken one can be replaced too), then the new one is stored under `id`
   * with its `change_log` entry. Every coordinate is rounded to 6 decimal places (ADR-0041 §1).
   *
   * `id` is a lowercase UUID v7 (ADR-0007) from the caller's `IdGenerator`, created before the
   * first try; a retry after a failed write passes the same one. Any other `id` is refused by
   * `insertEntity` inside the transaction (`invalidId`); it rolls back, the old calibration stays.
   *
   * @returns The stored Calibration; or, before any SQL, every invalid field
   *   (`checkCalibrationInput`), or `samePoints` if both points are equal after rounding.
   * @throws {EntityWriteRejectedError} before any SQL, a programmer error: `invalidJsonValue`
   *   (`point_a` or `point_b`) for a point that is no finite number in 0–1.
   * @throws {DatabaseError} `entity-not-found` or `entity-deleted` naming the first row that is
   *   missing or in the trash: the `photo`, then its `wall`, `room`, `floor` and `property`.
   *   `assignment-mismatch` if the Photo's stored chain is inconsistent. `entity-exists` if `id`
   *   is stored already: after a retry, the first try landed. `write-failed` or
   *   `rollback-failed` from the write transaction. Nothing is written after any of them.
   */
  set(id: EntityId, input: CalibrationInput): Result<Calibration, CalibrationInputError>;

  /**
   * The active calibration of the Photo `photoId`, or `null` if it has none (also if the Photo is
   * missing or in the trash; the Photo itself is not checked). Without one there is no estimate.
   *
   * @throws {DatabaseError} `invalid-stored-value` (`calibration`, its ID, `point_a` or
   *   `point_b`, with the `reason`) if a stored point breaks its format (ADR-0041 §6): the app
   *   then shows no estimated value and offers to delete or set the calibration again.
   *   `read-failed` if the driver throws.
   * @throws {EntityWriteRejectedError} `invalidId` before any SQL for a `photoId` that is no
   *   string.
   */
  getByPhoto(photoId: EntityId): Calibration | null;
}

/** Facade: the Calibration repository over the write path of #47, the chain checks and reads. */
export function createCalibrationRepository(context: RepositoryContext): CalibrationRepository {
  return {
    set(id, input) {
      const checked = checkCalibrationInput(input);
      if (!checked.ok) return checked;
      const pointA = encodePoint(input.pointA, calibration.pointA.name);
      const pointB = encodePoint(input.pointB, calibration.pointB.name);
      // Both texts hold the rounded numbers, so equal text is equal points after rounding.
      if (pointA === pointB) return { ok: false, error: { kind: 'samePoints' } };
      const { photoId, realLengthCm } = checked.value;

      const stored = writeTransaction(context, (writer) => {
        const photo = readActiveRow(writer, 'photo', photoId);
        requireActiveAssignment(writer, 'photo', photo);
        const active = writer.run('calibration', (db) =>
          db
            .select({ id: calibration.id })
            .from(calibration)
            .where(whereActive(calibration, eq(calibration.photoId, photoId)))
            .all(),
        );
        for (const { id: activeId } of active) softDeleteEntity(writer, 'calibration', activeId);
        return insertEntity(writer, 'calibration', { id, photoId, pointA, pointB, realLengthCm });
      });
      return { ok: true, value: toCalibration(stored) };
    },

    getByPhoto(photoId) {
      refuseNonStringId('calibration', calibration.photoId.name, photoId);
      const rows = readRows('calibration', () =>
        context.db
          .select(entityColumns(calibration))
          .from(calibration)
          .where(whereActive(calibration, eq(calibration.photoId, photoId)))
          .all(),
      );
      const [row] = rows;
      return row === undefined ? null : toCalibration(row);
    },
  };
}

/**
 * The stored text of one calibration point (ADR-0041 §3, §4).
 *
 * @throws {EntityWriteRejectedError} `invalidJsonValue` naming `column`; never the value.
 */
function encodePoint(point: NormalizedPoint, column: string): string {
  const encoded = encodeCalibrationPoint(point);
  if (!encoded.ok) throw new EntityWriteRejectedError('invalidJsonValue', 'calibration', column);
  return encoded.value;
}

/**
 * The stored row as a Calibration, both points parsed. Called outside `readRows`, which would
 * turn `invalid-stored-value` into `read-failed`.
 *
 * @throws {DatabaseError} `invalid-stored-value` for the first broken point, `point_a` first.
 */
function toCalibration(row: SyncedRow<'calibration'>): Calibration {
  return {
    ...row,
    pointA: parsePoint(row, row.pointA, calibration.pointA.name),
    pointB: parsePoint(row, row.pointB, calibration.pointB.name),
  };
}

function parsePoint(row: SyncedRow<'calibration'>, text: string, column: string): NormalizedPoint {
  const parsed = parseCalibrationPoint(text);
  if (parsed.ok) return parsed.value;
  throw new DatabaseError({
    code: 'invalid-stored-value',
    table: 'calibration',
    id: row.id,
    column,
    reason: parsed.error,
  });
}
