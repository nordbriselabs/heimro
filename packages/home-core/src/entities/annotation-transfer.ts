/**
 * The points of a marking transferred from an overlay photo to the base photo (spec F7, A-F7-2,
 * ADR-0043 §7): a pure function, no database. Each point is mapped by the stored alignment, then
 * rounded and checked as ADR-0041 §1 says. A marking with a point that lands outside the base
 * photo is never clamped or cut, which would change its geometry: it is not transferred.
 */
import { applyAlignmentTransform, type AlignmentTransform } from './alignment-geometry';
import type { AnnotationKind } from './annotation';
import { encodeAnnotationPoints, type NormalizedPoint } from './drawing-format';
import type { PhotoSize } from './length-estimate';
import type { Result } from './validation';

/**
 * Why a marking's points cannot be transferred, for developers: a code, never a value.
 *
 * - `invalid-photo-size`: a photo's width or height is no finite number above 0 (ADR-0043 §1);
 *   nothing of the alignment may be transferred.
 * - `outside-photo`: a mapped point is not finite or lies outside 0–1 after rounding, or the
 *   points do not fit the kind; only this marking is skipped.
 */
export type TransferPointsError = 'invalid-photo-size' | 'outside-photo';

/**
 * The stored text of `annotation.points` (ADR-0041 §2) for the `points` of an overlay marking of
 * `kind`, mapped by `transform` from the overlay photo (`overlaySize`) onto the base photo
 * (`baseSize`). Checked in this order: both photo sizes, then every mapped coordinate NaN-safe
 * (`Number.isFinite`), then the rounded points against the column schema and the count rule,
 * whose range check (`0 <= value <= 1`) refuses `NaN` too.
 */
export function transferAnnotationPoints(
  kind: AnnotationKind,
  points: readonly NormalizedPoint[],
  transform: AlignmentTransform,
  overlaySize: PhotoSize,
  baseSize: PhotoSize,
): Result<string, TransferPointsError> {
  if (!isPhotoSize(overlaySize) || !isPhotoSize(baseSize)) return failure('invalid-photo-size');
  const mapped: NormalizedPoint[] = [];
  for (const point of points) {
    const result = applyAlignmentTransform(transform, point, overlaySize, baseSize);
    if (!result.ok || !Number.isFinite(result.value.x) || !Number.isFinite(result.value.y)) {
      return failure('outside-photo');
    }
    mapped.push(result.value);
  }
  const encoded = encodeAnnotationPoints(kind, mapped);
  if (!encoded.ok) return failure('outside-photo');
  return encoded;
}

function isPositiveFinite(value: unknown): boolean {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function isPhotoSize({ widthPx, heightPx }: PhotoSize): boolean {
  return isPositiveFinite(widthPx) && isPositiveFinite(heightPx);
}

function failure<E>(error: E): Result<never, E> {
  return { ok: false, error };
}
