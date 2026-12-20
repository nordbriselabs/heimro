import type { EntityId, SyncFields } from '../sync';
import type { NormalizedPoint } from './drawing-format';
import {
  checkParentId,
  validationFailure,
  type FieldCheck,
  type Result,
  type ValidationError,
} from './validation';

/**
 * A known distance marked on a photo, for estimated measurements (spec F4, "Data model"), as a
 * repository reads it: both points parsed from the stored JSON (ADR-0041 §3). At most one active
 * calibration per photo. A distance between the points is computed in pixels of the photo, never
 * on the normalised values (ADR-0041 §3).
 */
export interface Calibration extends SyncFields {
  /** Column `photo_id`. */
  photoId: EntityId;
  /** Column `point_a`. */
  pointA: NormalizedPoint;
  /** Column `point_b`. */
  pointB: NormalizedPoint;
  /** Column `real_length_cm`: the real length between the points, in centimetres. */
  realLengthCm: number;
}

/** Shortest real length of a calibration, in centimetres: one millimetre. */
export const CALIBRATION_LENGTH_MIN_CM = 0.1;

/** Longest real length of a calibration, in centimetres: 100 m, like the longest wall. */
export const CALIBRATION_LENGTH_MAX_CM = 10_000;

/**
 * What the user sets as the calibration of a photo: two points normalised to the photo
 * (ADR-0041 §1) and the real length between them.
 */
export interface CalibrationInput {
  photoId: EntityId;
  pointA: NormalizedPoint;
  pointB: NormalizedPoint;
  /** In centimetres, from `CALIBRATION_LENGTH_MIN_CM` to `CALIBRATION_LENGTH_MAX_CM`. */
  realLengthCm: number;
}

/**
 * Why a calibration was refused: every invalid field (`photoId` `required`; `realLengthCm`
 * `required` or `outOfRange`), or `samePoints` when both points are equal after rounding to the
 * stored 6 decimal places (ADR-0041 §3): the estimate divides by their distance.
 */
export type CalibrationInputError =
  ValidationError<'photoId' | 'realLengthCm'> | { readonly kind: 'samePoints' };

/** The checked fields of a `CalibrationInput`; the points are checked by their encoding. */
export type CheckedCalibrationInput = Pick<CalibrationInput, 'photoId' | 'realLengthCm'>;

/**
 * Checks the fields of `input` a form can get wrong: `photoId` (`checkParentId`) and
 * `realLengthCm`, a finite number from 0.1 to 10,000 cm. `-0` and `0` are `outOfRange`. The
 * points are not checked here: their format and equality are the repository's (ADR-0041 §3, §4).
 */
export function checkCalibrationInput(
  input: CalibrationInput,
): Result<CheckedCalibrationInput, ValidationError<'photoId' | 'realLengthCm'>> {
  const photoId = checkParentId('photoId', input.photoId);
  const realLengthCm = checkRealLength(input.realLengthCm);
  if (!photoId.ok || !realLengthCm.ok) return validationFailure([photoId, realLengthCm]);
  return { ok: true, value: { photoId: photoId.value, realLengthCm: realLengthCm.value } };
}

function checkRealLength(value: number | null | undefined): FieldCheck<number, 'realLengthCm'> {
  const field = 'realLengthCm';
  if (value === undefined || value === null) {
    return { ok: false, error: { field, code: 'required' } };
  }
  // `NaN` fails both bounds; a value that is no number (an untyped caller) fails the type check.
  if (
    typeof value !== 'number' ||
    !(value >= CALIBRATION_LENGTH_MIN_CM && value <= CALIBRATION_LENGTH_MAX_CM)
  ) {
    return {
      ok: false,
      error: {
        field,
        code: 'outOfRange',
        min: CALIBRATION_LENGTH_MIN_CM,
        max: CALIBRATION_LENGTH_MAX_CM,
      },
    };
  }
  return { ok: true, value };
}
