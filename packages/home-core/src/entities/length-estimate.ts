/**
 * Estimated lengths on a photo from its calibration (spec F4, ADR-0041 §3): a pure function, no
 * database. A length is computed in pixels of the stored photo file, never on the normalised
 * values, and scaled by the calibration's centimetres per pixel. Every result is an estimate
 * ("ca."), never a measured value; how it is rounded and shown is the app's.
 */
import type { NormalizedPoint } from './drawing-format';
import type { Result } from './validation';

/** The size of the stored photo file in pixels (`Photo.widthPx`, `Photo.heightPx`). */
export interface PhotoSize {
  readonly widthPx: number;
  readonly heightPx: number;
}

/** What an estimate needs of a calibration; a `Calibration` read by its repository fits. */
export interface CalibrationReference {
  readonly pointA: NormalizedPoint;
  readonly pointB: NormalizedPoint;
  /** The real length between the points, in centimetres. */
  readonly realLengthCm: number;
}

/** An estimated length: always marked as estimated, as `measurement.is_estimated` stores it. */
export interface LengthEstimate {
  /** In centimetres, not rounded. */
  readonly lengthCm: number;
  readonly isEstimated: true;
}

/**
 * Why there is no estimate, for developers: a code, never a value. In every case the app shows
 * no estimated value.
 */
export type LengthEstimateError =
  /** The photo has no calibration. */
  | 'no-calibration'
  /**
   * The calibration cannot scale: its real length is no finite number above 0, a point is no
   * finite number in 0–1, or both points lie on the same pixel (ADR-0041 §3: treated as no
   * calibration, never divided by).
   */
  | 'invalid-calibration'
  /** The photo's width or height is no finite number above 0. */
  | 'invalid-photo-size'
  /** Fewer than 2 points, or a point that is no finite number in 0–1 (ADR-0041 §1). */
  | 'invalid-points';

/**
 * The distance between `a` and `b` in pixels of a photo of `size` (ADR-0041 §3): `x` is scaled by
 * the width, `y` by the height, so a photo that is not square is measured right.
 */
export function pixelDistance(a: NormalizedPoint, b: NormalizedPoint, size: PhotoSize): number {
  return Math.hypot((b.x - a.x) * size.widthPx, (b.y - a.y) * size.heightPx);
}

/**
 * The estimated length of a line or polyline through `points`, in drawing order, on a photo of
 * `size` with `calibration`: the sum of its segments in pixels, times the calibration's real
 * length per pixel. Equal consecutive points add nothing, so a line of two equal points is 0.
 *
 * Checked in this order: the photo size, the calibration (`null` is `no-calibration`), then the
 * points. Never throws and never divides by zero.
 */
export function estimateLengthCm(
  points: readonly NormalizedPoint[],
  size: PhotoSize,
  calibration: CalibrationReference | null,
): Result<LengthEstimate, LengthEstimateError> {
  if (!isPositiveFinite(size.widthPx) || !isPositiveFinite(size.heightPx)) {
    return failure('invalid-photo-size');
  }
  if (calibration === null) return failure('no-calibration');
  const { pointA, pointB, realLengthCm } = calibration;
  if (!isPositiveFinite(realLengthCm) || !isNormalizedPoint(pointA) || !isNormalizedPoint(pointB)) {
    return failure('invalid-calibration');
  }
  const referencePx = pixelDistance(pointA, pointB, size);
  if (!isPositiveFinite(referencePx)) return failure('invalid-calibration');
  if (!Array.isArray(points) || points.length < 2 || !points.every(isNormalizedPoint)) {
    return failure('invalid-points');
  }

  let lengthPx = 0;
  for (let index = 1; index < points.length; index += 1) {
    // Both exist: the loop starts at 1 and stays below the length.
    lengthPx += pixelDistance(points[index - 1]!, points[index]!, size);
  }
  return {
    ok: true,
    value: { lengthCm: (lengthPx / referencePx) * realLengthCm, isEstimated: true },
  };
}

function isPositiveFinite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function isCoordinate(value: unknown): boolean {
  return typeof value === 'number' && value >= 0 && value <= 1;
}

/** A point of ADR-0041 §1: `x` and `y` finite numbers in 0–1 (`NaN` fails both bounds). */
function isNormalizedPoint(point: unknown): point is NormalizedPoint {
  if (typeof point !== 'object' || point === null) return false;
  const { x, y } = point as Record<string, unknown>;
  return isCoordinate(x) && isCoordinate(y);
}

function failure<E>(error: E): Result<never, E> {
  return { ok: false, error };
}
