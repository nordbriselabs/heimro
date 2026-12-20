import type { EntityId, SyncFields } from '../sync';
import type { NormalizedPoint } from './drawing-format';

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
