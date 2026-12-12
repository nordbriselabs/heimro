/**
 * The stored values of `measurement.reference` (spec → "Data model", F4): the edge a distance is
 * measured from. `left` and `right` are the two wall edges. Permanent: values are only ever added,
 * never renamed or removed, and a new one comes with a migration (ADR-0011, point 10). Labels come
 * via i18n. Frozen, so no caller can change the list the enum checks rely on.
 */
export const MEASUREMENT_REFERENCES = Object.freeze(['floor', 'ceiling', 'left', 'right'] as const);

/** One of `MEASUREMENT_REFERENCES`. */
export type MeasurementReference = (typeof MEASUREMENT_REFERENCES)[number];
