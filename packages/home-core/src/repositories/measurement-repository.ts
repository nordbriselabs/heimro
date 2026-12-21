import { asc, eq } from 'drizzle-orm';
import type { Result, ValidationError } from '../entities/validation';
import {
  checkMeasurementInput,
  checkMeasurementPatch,
  isMeasurementReference,
  MEASUREMENT_REFERENCES,
  type Measurement,
  type MeasurementInput,
  type MeasurementPatch,
} from '../entities/measurement';
import { measurement } from '../schema/drawing';
import {
  EntityWriteRejectedError,
  insertEntity,
  readActiveRow,
  refuseNonStringId,
  updateEntity,
} from '../store/entity-writes';
import { readEnumValue } from '../store/enum-value';
import type { SyncedRow } from '../store/synced-tables';
import { writeTransaction } from '../store/transaction';
import type { EntityId } from '../sync';
import { requireActiveAssignment } from './chain';
import type { RepositoryContext } from './context';
import { entityColumns, readRows, whereActive } from './reads';

/** The order of the measurements of a marking: oldest first, equal ones by ID. */
export const LIST_ORDER = [asc(measurement.createdAt), asc(measurement.id)];

/** What `MeasurementRepository.update` returns: the stored Measurement, or every invalid field. */
type UpdateResult = Result<Measurement, ValidationError<keyof MeasurementPatch>>;

/**
 * Stores, changes and reads the distances of a marking (Annotation) to the floor, the ceiling or
 * a wall edge that the user types in, in centimetres (spec F4, #218). A typed value is never an
 * estimate: every create stores `isEstimated` false, and every update that gives a distance sets
 * it to false. Every read sees active rows only and checks the stored `reference` (ADR-0011,
 * point 10). Deleting is the trash's (`TrashRepository`; a marking's cascade takes its
 * measurements along).
 */
export interface MeasurementRepository {
  /**
   * Checks `input` (`checkMeasurementInput`) and stores the Measurement under `id` with its
   * `change_log` entry, in one transaction. First, in that transaction, the Annotation
   * `input.annotationId`, its Photo and the Photo's chain are checked to be active.
   *
   * `id` is a lowercase UUID v7 (ADR-0007) from the caller's `IdGenerator`, created before the
   * first try; a retry after a failed write passes the same one. Any other `id` is refused by
   * `insertEntity` inside the transaction (`invalidId`); it rolls back and nothing is written.
   *
   * @returns The stored Measurement, or every invalid field; then nothing is read or written.
   * @throws {EntityWriteRejectedError} before any SQL, a programmer error: `unknownEnumValue`
   *   (`reference`) for a `reference` outside `MEASUREMENT_REFERENCES`.
   * @throws {DatabaseError} `entity-not-found` or `entity-deleted` naming the first row that is
   *   missing or in the trash: the `annotation`, then its `photo`, `wall`, `room`, `floor` and
   *   `property`. `assignment-mismatch` if the Photo's stored chain is inconsistent.
   *   `entity-exists` if `id` is stored already: after a retry, the first try landed.
   *   `write-failed` or `rollback-failed` from the write transaction. Nothing is written after
   *   any of them.
   */
  create(
    id: EntityId,
    input: MeasurementInput,
  ): Result<Measurement, ValidationError<keyof MeasurementInput>>;

  /**
   * Changes the given fields of the active Measurement `id` – its `reference`, its distance – with
   * an `update` entry naming the changed columns, in one transaction. A given `distanceCm` is a
   * typed value, so `isEstimated` becomes false with it. A patch that changes no value writes
   * nothing. The marking stays as stored and is not checked (an `update` checks only the row).
   *
   * @returns The stored Measurement, or every invalid field; then nothing is read or written.
   * @throws {EntityWriteRejectedError} before any SQL: `invalidId` for an `id` that is no string,
   *   `unknownEnumValue` (`reference`) for a `reference` outside `MEASUREMENT_REFERENCES`.
   * @throws {DatabaseError} `entity-not-found` or `entity-deleted` if `id` is missing or in the
   *   trash. `unknown-enum-value` for a stored `reference` this version does not know. Nothing is
   *   written after either. `write-failed` or `rollback-failed` from the write transaction.
   */
  update(id: EntityId, patch: MeasurementPatch): UpdateResult;

  /**
   * Every active Measurement of the Annotation `annotationId`, ordered by `createdAt`, then `id`,
   * each ascending. Empty if there is none or the Annotation is missing or in the trash; the
   * Annotation itself is not checked.
   *
   * @throws {DatabaseError} `read-failed` if the driver throws; `unknown-enum-value` for a stored
   *   `reference` this version does not know (the whole read fails).
   * @throws {EntityWriteRejectedError} `invalidId` before any SQL for an `annotationId` that is
   *   no string.
   */
  listByAnnotation(annotationId: EntityId): readonly Measurement[];
}

/** Facade: the Measurement repository over the write path of #47, the chain checks and reads. */
export function createMeasurementRepository(context: RepositoryContext): MeasurementRepository {
  return {
    create(id, input) {
      const checked = checkMeasurementInput(input);
      if (!checked.ok) return checked;
      const fields = checked.value;
      refuseUnknownReference(fields.reference);
      const stored = writeTransaction(context, (writer) => {
        const marking = readActiveRow(writer, 'annotation', fields.annotationId);
        const photo = readActiveRow(writer, 'photo', marking.photoId);
        requireActiveAssignment(writer, 'photo', photo);
        return insertEntity(writer, 'measurement', { id, ...fields, isEstimated: false });
      });
      return { ok: true, value: toMeasurement(stored) };
    },

    update(id, patch) {
      refuseNonStringId('measurement', measurement.id.name, id);
      const checked = checkMeasurementPatch(patch);
      if (!checked.ok) return checked;
      const { reference, distanceCm } = checked.value;
      if (reference !== undefined) refuseUnknownReference(reference);
      // An `undefined` field keeps its stored value: the write helpers leave it out.
      const values =
        distanceCm === undefined ? { reference } : { reference, distanceCm, isEstimated: false };
      const row = writeTransaction(context, (writer) => {
        // The stored row is checked like a read, so a patch never overwrites an unknown value.
        toMeasurement(readActiveRow(writer, 'measurement', id));
        return updateEntity(writer, 'measurement', id, values).row;
      });
      return { ok: true, value: toMeasurement(row) };
    },

    listByAnnotation(annotationId) {
      refuseNonStringId('measurement', measurement.annotationId.name, annotationId);
      const rows = readRows('measurement', () =>
        context.db
          .select(entityColumns(measurement))
          .from(measurement)
          .where(whereActive(measurement, eq(measurement.annotationId, annotationId)))
          .orderBy(...LIST_ORDER)
          .all(),
      );
      return rows.map(toMeasurement);
    },
  };
}

/**
 * @throws {EntityWriteRejectedError} `unknownEnumValue` (`reference`) for a value outside
 *   `MEASUREMENT_REFERENCES`, before any SQL; never the value.
 */
function refuseUnknownReference(reference: unknown): void {
  if (isMeasurementReference(reference)) return;
  throw new EntityWriteRejectedError('unknownEnumValue', 'measurement', measurement.reference.name);
}

/**
 * The stored row as a Measurement, its `reference` checked against its list (ADR-0011, point 10).
 * Called outside `readRows`, which would turn `unknown-enum-value` into `read-failed`.
 *
 * @throws {DatabaseError} `unknown-enum-value` naming the table, the row's ID and the column.
 */
export function toMeasurement(row: SyncedRow<'measurement'>): Measurement {
  const reference = readEnumValue({
    table: 'measurement',
    id: row.id,
    column: measurement.reference.name,
    value: row.reference,
    values: MEASUREMENT_REFERENCES,
  });
  return { ...row, reference };
}
