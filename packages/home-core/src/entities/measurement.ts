import type { EntityId, SyncFields } from '../sync';
import {
  checkIfGiven,
  checkParentId,
  validationFailure,
  type FieldCheck,
  type Result,
  type ValidationError,
} from './validation';

/**
 * The stored values of `measurement.reference` (spec → "Data model", F4): the edge a distance is
 * measured from. `left` and `right` are the two wall edges. Permanent: values are only ever added,
 * never renamed or removed, and a new one comes with a migration (ADR-0011, point 10). Labels come
 * via i18n. Frozen, so no caller can change the list the enum checks rely on.
 */
export const MEASUREMENT_REFERENCES = Object.freeze(['floor', 'ceiling', 'left', 'right'] as const);

/** One of `MEASUREMENT_REFERENCES`. */
export type MeasurementReference = (typeof MEASUREMENT_REFERENCES)[number];

/**
 * A distance of an annotation to the floor, the ceiling or a wall edge (spec F4, "Data model").
 * No JSON column: its values are covered by the storage rules of the write helpers.
 */
export interface Measurement extends SyncFields {
  /** Column `annotation_id`. */
  annotationId: EntityId;
  reference: MeasurementReference;
  /** Column `distance_cm`: a finite number of centimetres. */
  distanceCm: number;
  /** Column `is_estimated`: true when estimated from the photo's calibration ("ca."). */
  isEstimated: boolean;
}

/** Largest distance a user can type in, in centimetres: 100 m, like the longest wall. */
export const MEASUREMENT_DISTANCE_MAX_CM = 10_000;

/**
 * What the user types in for a new Measurement (spec F4): the marking, the edge the distance is
 * measured from and the distance. A typed value is never an estimate, so `isEstimated` is not
 * part of it; the repository stores `false`.
 */
export interface MeasurementInput {
  annotationId: EntityId;
  reference: MeasurementReference;
  /** In centimetres, a finite number from 0 to `MEASUREMENT_DISTANCE_MAX_CM`. */
  distanceCm: number;
}

/**
 * What an update of a Measurement may change: the edge and the distance. A field left out or
 * `undefined` keeps its stored value. The marking stays as stored: an untyped caller's
 * `annotationId` or `isEstimated` is dropped.
 */
export interface MeasurementPatch {
  reference?: MeasurementReference;
  /** In centimetres, as in `MeasurementInput`. A given distance is a typed value, no estimate. */
  distanceCm?: number;
}

/** The fields of a new Measurement, checked; a distance of `-0` becomes `0`. */
export interface MeasurementInputFields {
  readonly annotationId: EntityId;
  readonly reference: MeasurementReference;
  readonly distanceCm: number;
}

/**
 * The rules of a new Measurement, every invalid field reported in field order:
 * - `annotationId` missing, `null` or blank is `required` (`checkParentId`);
 * - `reference` missing or `null` is `required`;
 * - `distanceCm` missing or `null` is `required`; `NaN`, ±Infinity, a negative number, one above
 *   `MEASUREMENT_DISTANCE_MAX_CM` or a value that is no number is `outOfRange`.
 *
 * A `reference` outside `MEASUREMENT_REFERENCES` is no form error but a programmer error the
 * repository refuses (`isMeasurementReference`). Whether the marking is active is the
 * repository's check, inside its transaction.
 */
export function checkMeasurementInput(
  input: MeasurementInput,
): Result<MeasurementInputFields, ValidationError<keyof MeasurementInput>> {
  const annotationId = checkParentId('annotationId', input.annotationId);
  const reference = checkReference(input.reference);
  const distanceCm = checkDistance(input.distanceCm);
  if (!annotationId.ok || !reference.ok || !distanceCm.ok) {
    return validationFailure([annotationId, reference, distanceCm]);
  }
  // Field by field, so extra properties on `input` (e.g. `isEstimated`) never reach a stored row.
  return {
    ok: true,
    value: {
      annotationId: annotationId.value,
      reference: reference.value,
      distanceCm: distanceCm.value,
    },
  };
}

/**
 * Checks the given fields of `patch` with the rules of `checkMeasurementInput` and returns them,
 * the left-out ones as `undefined`; a field given as `null` is `required`.
 */
export function checkMeasurementPatch(
  patch: MeasurementPatch,
): Result<MeasurementPatch, ValidationError<keyof MeasurementPatch>> {
  const reference = checkIfGiven(patch.reference, checkReference);
  const distanceCm = checkIfGiven(patch.distanceCm, checkDistance);
  if (!reference.ok || !distanceCm.ok) return validationFailure([reference, distanceCm]);
  // Field by field, so `annotationId`, `isEstimated` and other extras never reach a stored row.
  return { ok: true, value: { reference: reference.value, distanceCm: distanceCm.value } };
}

/** Whether `value` is one of `MEASUREMENT_REFERENCES`; false for anything else. */
export function isMeasurementReference(value: unknown): value is MeasurementReference {
  return MEASUREMENT_REFERENCES.some((known) => known === value);
}

function checkReference(
  value: MeasurementReference | null | undefined,
): FieldCheck<MeasurementReference, 'reference'> {
  if (value === undefined || value === null) {
    return { ok: false, error: { field: 'reference', code: 'required' } };
  }
  return { ok: true, value };
}

function checkDistance(value: number | null | undefined): FieldCheck<number, 'distanceCm'> {
  const field = 'distanceCm';
  if (value === undefined || value === null) {
    return { ok: false, error: { field, code: 'required' } };
  }
  // `NaN` fails both bounds; a value that is no number (an untyped caller) fails the type check.
  if (typeof value !== 'number' || !(value >= 0 && value <= MEASUREMENT_DISTANCE_MAX_CM)) {
    return {
      ok: false,
      error: { field, code: 'outOfRange', min: 0, max: MEASUREMENT_DISTANCE_MAX_CM },
    };
  }
  // `-0 + 0` is `0`: zero has one stored value.
  return { ok: true, value: value + 0 };
}
