/**
 * When an alignment deserves a calm warning (spec F7, A-F7-1, ADR-0043 §5): pure functions, no
 * database. A warning only informs; it never blocks a transfer and is never stored. The thresholds
 * are constants of the app: changing them changes no stored data.
 */
import {
  checkAlignmentErrorPx,
  encodeAlignmentTransform,
  parseAlignmentTransform,
  readAlignmentErrorPx,
  type StoredErrorPxError,
} from './alignment-format';
import {
  alignmentErrorPx,
  isPhotoSize,
  isTransform,
  type AlignmentGeometryError,
  type AlignmentTransform,
  type ControlPointPair,
} from './alignment-geometry';
import type { PhotoSize } from './length-estimate';
import type { PhotoAlignment } from './photo-alignment';
import type { Result } from './validation';

/** Largest `error_px` without a warning, as a share of the base photo's width (A-F7-1). */
const ERROR_SHARE_MAX = 0.02;
/** Bounds of the relative scale without a warning, both inclusive. */
const RELATIVE_SCALE_MIN = 0.5;
const RELATIVE_SCALE_MAX = 2;
/** Largest turn in degrees, either way, without a warning. */
const ROTATION_MAX_DEGREES = 15;

/** What about an alignment lies beyond its threshold (ADR-0043 §5). */
export type AlignmentWarning =
  /** The photos are more than 2 % of the base photo's width apart at a control point. */
  | 'error'
  /** The overlay photo is shown at less than half or more than twice the base photo's size. */
  | 'scale'
  /** The overlay photo is turned by more than 15 degrees. */
  | 'rotation';

/** Why there is no warning result: the alignment counts as faulty (ADR-0043 §1, §4). */
export type AlignmentWarningError = AlignmentGeometryError | StoredErrorPxError;

/**
 * The warnings of an alignment as stored, in the order error, scale, rotation; empty if every
 * value is within its threshold. The scale compares the photos' long edges, so a smaller stored
 * file does not warn by itself.
 *
 * Both photo sizes are checked first (`invalid-photo-size`); never throws, never divides by an
 * invalid size.
 */
export function alignmentWarnings(
  { transform, errorPx }: Pick<PhotoAlignment, 'transform' | 'errorPx'>,
  baseSize: PhotoSize,
  overlaySize: PhotoSize,
): Result<readonly AlignmentWarning[], AlignmentWarningError> {
  if (!isPhotoSize(baseSize) || !isPhotoSize(overlaySize)) return failure('invalid-photo-size');
  if (!isTransform(transform)) return failure('invalid-transform');
  const error = readAlignmentErrorPx(errorPx);
  if (!error.ok) return error;
  const relativeScale = (transform.scale * longEdge(overlaySize)) / longEdge(baseSize);
  const warnings: AlignmentWarning[] = [];
  if (error.value > ERROR_SHARE_MAX * baseSize.widthPx) warnings.push('error');
  if (relativeScale < RELATIVE_SCALE_MIN || relativeScale > RELATIVE_SCALE_MAX) {
    warnings.push('scale');
  }
  if (Math.abs(transform.rotation) > ROTATION_MAX_DEGREES) warnings.push('rotation');
  return { ok: true, value: warnings };
}

/**
 * The warnings an alignment would have if `transform` were stored for it now, for a transform the
 * user is still adjusting by hand: rounded, and its error computed from the control points, as the
 * repository does when it writes (ADR-0043 §2, §4). So what shows while adjusting is what shows
 * after saving. A transform the repository would refuse is `invalid-transform`.
 */
export function adjustedAlignmentWarnings(
  transform: AlignmentTransform,
  controlPoints: readonly [ControlPointPair, ControlPointPair],
  baseSize: PhotoSize,
  overlaySize: PhotoSize,
): Result<readonly AlignmentWarning[], AlignmentWarningError> {
  const encoded = encodeAlignmentTransform(transform);
  const rounded = encoded.ok ? parseAlignmentTransform(encoded.value) : encoded;
  if (!rounded.ok) return failure('invalid-transform');
  const computed = alignmentErrorPx(rounded.value, controlPoints, baseSize, overlaySize);
  if (!computed.ok) return computed;
  const errorPx = checkAlignmentErrorPx(computed.value);
  return alignmentWarnings(
    { transform: rounded.value, errorPx: errorPx.ok ? errorPx.value : Number.NaN },
    baseSize,
    overlaySize,
  );
}

function longEdge({ widthPx, heightPx }: PhotoSize): number {
  return Math.max(widthPx, heightPx);
}

function failure<E>(error: E): Result<never, E> {
  return { ok: false, error };
}
