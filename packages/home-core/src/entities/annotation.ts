import type { EntityId, SyncFields } from '../sync';
import { ANNOTATION_POINT_COUNTS, type NormalizedPoint } from './drawing-format';
import {
  checkIfGiven,
  checkLabel,
  checkNotes,
  checkParentId,
  validationFailure,
  type FieldCheck,
  type Result,
  type ValidationError,
} from './validation';

/**
 * The stored values of `annotation.kind` (spec → "Data model"): the shape drawn on a photo.
 * Permanent: values are only ever added, never renamed or removed, and a new one comes with a
 * migration (ADR-0011, point 10). Labels come via i18n. Frozen, so no caller can change the list
 * the enum checks rely on.
 */
export const ANNOTATION_KINDS = Object.freeze(['line', 'polyline', 'point'] as const);

/** One of `ANNOTATION_KINDS`. */
export type AnnotationKind = (typeof ANNOTATION_KINDS)[number];

/**
 * The stored values of `annotation.utility_type` (spec → "Data model"): which utility a drawn line
 * shows. Permanent and frozen like `ANNOTATION_KINDS`; labels come via i18n.
 */
export const UTILITY_TYPES = Object.freeze([
  'power',
  'water_cold',
  'water_hot',
  'heating',
  'sewage',
  'network',
  'gas',
  'other',
] as const);

/** One of `UTILITY_TYPES`. */
export type UtilityType = (typeof UTILITY_TYPES)[number];

/**
 * A line, polyline or point drawn on a photo (spec F4, "Data model"), as a repository reads it:
 * `points` parsed from the stored JSON (ADR-0041 §2) and checked against `kind`.
 */
export interface Annotation extends SyncFields {
  /** Column `photo_id`. */
  photoId: EntityId;
  kind: AnnotationKind;
  /** Column `utility_type`. */
  utilityType: UtilityType;
  /**
   * Column `points`: in drawing order, normalised to the photo (ADR-0041 §1); 1 for `point`, 2
   * for `line`, 2–200 for `polyline` (`ANNOTATION_POINT_COUNTS`).
   */
  points: readonly NormalizedPoint[];
  /** Short text; `null` when empty. */
  label: string | null;
  /** Free text, may span several lines; `null` when empty. */
  note: string | null;
  /** Column `source_annotation_id`: the annotation this one was transferred from (F7). */
  sourceAnnotationId: EntityId | null;
  /** Column `is_transferred`. */
  isTransferred: boolean;
}

/**
 * What a new Annotation needs (spec F4): the Photo, the shape, the utility and its points;
 * `label` and `note` may be left out. A transfer (F7: `sourceAnnotationId`, `isTransferred`) is
 * not created here.
 */
export interface AnnotationInput {
  photoId: EntityId;
  kind: AnnotationKind;
  utilityType: UtilityType;
  /**
   * In drawing order, normalised to the photo (ADR-0041 §1); 1 for `point`, 2 for `line`, 2–200
   * for `polyline`. Rounded to 6 decimal places when stored. A coordinate that is no finite
   * number in 0–1 is a programmer error the repository refuses.
   */
  points: readonly NormalizedPoint[];
  label?: string | null;
  note?: string | null;
}

/** The fields of a new Annotation, checked and cleaned; `points` still as given. */
export interface AnnotationInputFields {
  readonly photoId: EntityId;
  readonly kind: AnnotationKind;
  readonly utilityType: UtilityType;
  readonly points: readonly NormalizedPoint[];
  readonly label: string | null;
  readonly note: string | null;
}

/**
 * The rules of a new Annotation, every invalid field reported in field order:
 * - `photoId`, `kind`, `utilityType` and `points` missing (or `null`) are `required`, a blank
 *   `photoId` too;
 * - `points` whose number does not fit `kind` (`ANNOTATION_POINT_COUNTS`) are `outOfRange`, with
 *   the allowed number of points as `min` and `max`;
 * - `label` follows the name rule but is optional (`checkLabel`), `note` the notes rule; blank
 *   becomes `null`.
 *
 * Coordinates are not checked here: the repository encodes the points with the column schema
 * (ADR-0041 §4) and refuses broken ones as a programmer error, as it refuses a `kind` or
 * `utilityType` outside its list from an untyped caller. Whether the Photo is active is the
 * repository's check, inside its transaction.
 */
export function checkAnnotationInput(
  input: AnnotationInput,
): Result<AnnotationInputFields, ValidationError<keyof AnnotationInput>> {
  const photoId = checkParentId('photoId', input.photoId);
  const kind = checkRequired('kind', input.kind);
  const utilityType = checkRequired('utilityType', input.utilityType);
  const points = checkPoints('points', input.kind, input.points);
  const label = checkLabel('label', input.label);
  const note = checkNotes('note', input.note);
  if (!photoId.ok || !kind.ok || !utilityType.ok || !points.ok || !label.ok || !note.ok) {
    return validationFailure([photoId, kind, utilityType, points, label, note]);
  }

  // Field by field, so extra properties on `input` never reach a stored row.
  const fields: AnnotationInputFields = {
    photoId: photoId.value,
    kind: kind.value,
    utilityType: utilityType.value,
    points: points.value,
    label: label.value,
    note: note.value,
  };
  return { ok: true, value: fields };
}

/**
 * What an update of an Annotation may change (#215): its utility, its points (moving a marking
 * means new points), its label and its note. A field left out or `undefined` keeps its stored
 * value; `null` clears `label` or `note`. The `kind` stays as stored, and the marking stays on its
 * Photo: neither is part of a patch, and an untyped caller's `kind` or `photoId` is dropped.
 */
export interface AnnotationPatch {
  utilityType?: UtilityType;
  /**
   * In drawing order, normalised to the photo (ADR-0041 §1), as many as the stored `kind` takes
   * (`ANNOTATION_POINT_COUNTS`). Rounded to 6 decimal places when stored.
   */
  points?: readonly NormalizedPoint[];
  label?: string | null;
  note?: string | null;
}

/**
 * Checks the given fields of `patch` with the rules of `checkAnnotationInput`, the number of
 * `points` against `kind`, the stored kind of the Annotation, and returns them cleaned, the
 * left-out ones as `undefined`. On failure it reports every invalid field in field order:
 * - `utilityType` or `points` given as `null` are `required`;
 * - `points` whose number does not fit `kind` are `outOfRange`, with the allowed number as `min`
 *   and `max`;
 * - `label` follows the name rule, `note` the notes rule; blank becomes `null`.
 *
 * As in `checkAnnotationInput`, coordinates, points that are no array and a `utilityType` outside
 * its list are left to the repository, which refuses them as programmer errors.
 */
export function checkAnnotationPatch(
  patch: AnnotationPatch,
  kind: AnnotationKind,
): Result<AnnotationPatch, ValidationError<keyof AnnotationPatch>> {
  const utilityType = checkIfGiven(patch.utilityType, (given) =>
    checkRequired('utilityType', given),
  );
  const points = checkIfGiven(patch.points, (given) => checkPoints('points', kind, given));
  const label = checkIfGiven(patch.label, (given) => checkLabel('label', given));
  const note = checkIfGiven(patch.note, (given) => checkNotes('note', given));
  if (!utilityType.ok || !points.ok || !label.ok || !note.ok) {
    return validationFailure([utilityType, points, label, note]);
  }

  // Field by field, so `kind`, `photoId` and other extra properties never reach a stored row.
  return {
    ok: true,
    value: {
      utilityType: utilityType.value,
      points: points.value,
      label: label.value,
      note: note.value,
    },
  };
}

/** Whether `value` is one of `ANNOTATION_KINDS`; false for anything else an untyped caller passes. */
export function isAnnotationKind(value: unknown): value is AnnotationKind {
  return ANNOTATION_KINDS.some((known) => known === value);
}

/** Missing or `null` is `required`; any other value passes on for the repository to check. */
function checkRequired<T, F extends string>(
  field: F,
  value: T | null | undefined,
): FieldCheck<T, F> {
  if (value === undefined || value === null) {
    return { ok: false, error: { field, code: 'required' } };
  }
  return { ok: true, value };
}

/**
 * Missing or `null` points are `required`; an array whose length does not fit a known `kind` is
 * `outOfRange`. Anything else passes on: no array, or a `kind` outside the list, is refused by the
 * repository as a programmer error.
 */
function checkPoints<F extends string>(
  field: F,
  kind: AnnotationKind | null | undefined,
  points: readonly NormalizedPoint[] | null | undefined,
): FieldCheck<readonly NormalizedPoint[], F> {
  const given = checkRequired(field, points);
  if (!given.ok || !Array.isArray(given.value) || !isAnnotationKind(kind)) return given;
  const { min, max } = ANNOTATION_POINT_COUNTS[kind];
  if (given.value.length < min || given.value.length > max) {
    return { ok: false, error: { field, code: 'outOfRange', min, max } };
  }
  return given;
}
