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
