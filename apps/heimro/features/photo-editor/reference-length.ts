/**
 * The pure rules of the reference measure in the photo editor (#223, spec F4): reading the length
 * the user types, which marking shows an estimated length, and how it is rounded for "ca. X cm".
 * The estimate itself is home-core's `estimateLengthCm` (ADR-0041 §3): computed in pixels of the
 * stored photo, never on the normalised values, and never divided by a zero distance. Formatting
 * the number is `format.number` (ADR-0009), in the component.
 */
import {
  estimateLengthCm,
  type Annotation,
  type CalibrationReference,
  type PhotoSize,
} from '@nordbrise/home-core';

/**
 * Why a typed length is refused before saving: nothing typed (`required`), no plain number with at
 * most one decimal comma or point (`invalid`), or zero or less (`notPositive`). The range of
 * home-core (0.1 to 10,000 cm) is checked by the repository, before any SQL.
 */
export type ReferenceLengthIssue = 'required' | 'invalid' | 'notPositive';

/** The typed length in centimetres, or why it is refused. */
export type ReferenceLengthCheck =
  | { readonly ok: true; readonly value: number }
  | { readonly ok: false; readonly issue: ReferenceLengthIssue };

/**
 * Digits with at most one decimal comma or point, and an optional minus sign so that "-5" is named
 * as below zero instead of as no number. No grouping: "1.234" would be ambiguous.
 */
const LENGTH_PATTERN = /^(-?)(\d+[.,]?\d*|[.,]\d+)$/;

/**
 * Reads the length the user typed, in centimetres: "100", "12,5" and "12.5" are numbers; spaces
 * around are ignored. This reads the user's input, never a string built by `format`.
 */
export function parseReferenceLength(text: string): ReferenceLengthCheck {
  const trimmed = text.trim();
  if (trimmed === '') return { ok: false, issue: 'required' };
  const match = LENGTH_PATTERN.exec(trimmed);
  if (match === null) return { ok: false, issue: 'invalid' };
  const [, sign, digits = ''] = match;
  const value = Number(digits.replace(',', '.'));
  if (sign === '-' || !(value > 0)) return { ok: false, issue: 'notPositive' };
  return { ok: true, value };
}

/**
 * An estimated length rounded for "ca. X cm": whole centimetres from 10 cm on, one decimal below.
 * An estimate from a photo is never more precise than that.
 */
export function roundedLengthCm(lengthCm: number): number {
  return lengthCm < 10 ? Math.round(lengthCm * 10) / 10 : Math.round(lengthCm);
}

/**
 * The estimated length of `marking` in centimetres, not rounded; null for a point, without a
 * calibration, or when the calibration cannot scale (both points on one pixel, ADR-0041 §3).
 */
export function markingLengthCm(
  marking: Pick<Annotation, 'kind' | 'points'>,
  photo: PhotoSize,
  calibration: CalibrationReference | null,
): number | null {
  if (marking.kind === 'point') return null;
  const estimate = estimateLengthCm(marking.points, photo, calibration);
  return estimate.ok ? estimate.value.lengthCm : null;
}
