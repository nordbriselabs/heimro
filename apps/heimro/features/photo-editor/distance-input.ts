/**
 * The distances of a marking in the photo editor (#224): reading what the user types into a
 * distance in centimetres, and which stored distance is shown per reference.
 *
 * The text is the user's input, never a formatted string of the app (ADR-0009 forbids parsing
 * those). A comma or a point is the decimal sign, so it reads as typed in `de-DE`, `de-AT` and
 * `de-CH` alike; there are no thousands separators. At most one decimal place (a millimetre)
 * is accepted: so "1.234" or "1,234", typed with a thousands separator, is refused with a message
 * and never read as 1.234 cm.
 */
import {
  MEASUREMENT_DISTANCE_MAX_CM,
  MEASUREMENT_REFERENCES,
  type Measurement,
  type MeasurementReference,
} from '@nordbrise/home-core';

/** Why a typed distance is refused; each has its message under `photoEditor.distance.problem`. */
export type DistanceProblem = 'empty' | 'notANumber' | 'negative' | 'tooLarge' | 'tooPrecise';

/** What `parseDistance` read: the distance in centimetres, or why it is refused. */
export type DistanceParse =
  | { readonly ok: true; readonly distanceCm: number }
  | { readonly ok: false; readonly problem: DistanceProblem };

/** Digits, then optionally a comma or point and more digits; `-` in front marks a negative one. */
const NUMBER = /^(-?)(\d+)(?:[.,](\d+))?$/;

/** At most this many digits after the decimal sign: a millimetre. */
export const DISTANCE_MAX_DECIMALS = 1;

/**
 * Reads the distance the user typed, in centimetres, from 0 to `MEASUREMENT_DISTANCE_MAX_CM`
 * (the bounds of `home-core`). Spaces around it are ignored.
 */
export function parseDistance(text: string): DistanceParse {
  const trimmed = text.trim();
  if (trimmed === '') return { ok: false, problem: 'empty' };
  const match = NUMBER.exec(trimmed);
  if (match === null) return { ok: false, problem: 'notANumber' };
  const [, sign, whole = '', decimals = ''] = match;
  const distanceCm = Number(decimals === '' ? whole : `${whole}.${decimals}`);
  // "-0" is no negative distance, but whoever types it means none; refuse it with the sign.
  if (sign === '-') return { ok: false, problem: 'negative' };
  if (decimals.length > DISTANCE_MAX_DECIMALS) return { ok: false, problem: 'tooPrecise' };
  if (distanceCm > MEASUREMENT_DISTANCE_MAX_CM) return { ok: false, problem: 'tooLarge' };
  return { ok: true, distanceCm };
}

/**
 * The distance shown per reference, in the order of `MEASUREMENT_REFERENCES`: the newest stored
 * one of each (`measurements` comes oldest first, as `listByAnnotation` returns them). The editor
 * changes that one, so normally there is one per reference.
 */
export function latestByReference(measurements: readonly Measurement[]): readonly Measurement[] {
  const latest = new Map<MeasurementReference, Measurement>();
  for (const measurement of measurements) latest.set(measurement.reference, measurement);
  return MEASUREMENT_REFERENCES.flatMap((reference) => {
    const found = latest.get(reference);
    return found === undefined ? [] : [found];
  });
}
