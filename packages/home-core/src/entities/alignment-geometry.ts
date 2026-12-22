/**
 * Geometry of the two-point photo alignment (spec F7, ADR-0043 §1 and §4): pure functions, no
 * database, no rounding. The transform maps a point of a source photo (the overlay) to a point of
 * a target photo (the base) by translation, rotation and a uniform scale, with no mirroring.
 *
 * Everything is computed in pixels of the stored files, never on normalised values: `x` and `y`
 * are normalised separately on width and height, so a rotation in normalised space would shear a
 * photo that is not square. Points in and out are normalised (ADR-0041 §1); `tx`, `ty` are
 * normalised to the target photo, `rotation` is in degrees, positive clockwise on screen (`y`
 * points downwards), in `(-180, 180]` when this module computes it.
 *
 * Rounding to the stored decimal places and the bounds of the stored format are the writer's
 * (ADR-0043 §2), not this module's. No function throws or divides by zero: invalid input is a
 * fixed error code, never a value.
 */
import type { NormalizedPoint } from './drawing-format';
import type { PhotoSize } from './length-estimate';
import type { Result } from './validation';

/**
 * A similarity transform from a source photo to a target photo (ADR-0043 §1): a source point in
 * pixels is scaled by `scale`, turned by `rotation` degrees about the source's top left corner,
 * then moved by `tx * targetWidthPx`, `ty * targetHeightPx`.
 */
export interface AlignmentTransform {
  /** Where the source's top left corner lands, normalised to the target's width. */
  readonly tx: number;
  /** Where the source's top left corner lands, normalised to the target's height. */
  readonly ty: number;
  /** Target pixels per source pixel; above 0. */
  readonly scale: number;
  /** Degrees, positive clockwise on screen. */
  readonly rotation: number;
}

/** One control point set on both photos, each normalised to its own photo (ADR-0043 §3). */
export interface ControlPointPair {
  readonly base: NormalizedPoint;
  readonly overlay: NormalizedPoint;
}

/** Why there is no result, for developers: a code, never a value. */
export type AlignmentGeometryError =
  /** A photo's width or height is no finite number above 0. */
  | 'invalid-photo-size'
  /**
   * Not exactly two pairs, or a control point that is no finite number in 0–1 (ADR-0041 §1); for
   * `applyAlignmentTransform`, a point that is no finite number.
   */
  | 'invalid-points'
  /** Both control points of one photo lie on the same pixel: no transform exists. */
  | 'coincident-points'
  /** `tx`, `ty` or `rotation` is no finite number, or `scale` is no finite number above 0. */
  | 'invalid-transform';

/**
 * The transform that maps the overlay control points exactly onto the base control points: the
 * scale is the ratio of their distances in pixels, the rotation the difference of their angles,
 * and the translation puts the first overlay point on the first base point.
 *
 * Checked in this order: both photo sizes, the pairs, then the distance of each photo's points
 * (`coincident-points` when it is 0; the minimum distance the repository asks for is its own rule).
 */
export function computeAlignmentTransform(
  pairs: readonly [ControlPointPair, ControlPointPair],
  baseSize: PhotoSize,
  overlaySize: PhotoSize,
): Result<AlignmentTransform, AlignmentGeometryError> {
  if (!isPhotoSize(baseSize) || !isPhotoSize(overlaySize)) return failure('invalid-photo-size');
  if (!isPairs(pairs)) return failure('invalid-points');
  const [first, second] = pairs;
  const base1 = toPixels(first.base, baseSize);
  const base2 = toPixels(second.base, baseSize);
  const overlay1 = toPixels(first.overlay, overlaySize);
  const overlay2 = toPixels(second.overlay, overlaySize);
  const baseDx = base2.x - base1.x;
  const baseDy = base2.y - base1.y;
  const overlayDx = overlay2.x - overlay1.x;
  const overlayDy = overlay2.y - overlay1.y;
  const baseLength = Math.hypot(baseDx, baseDy);
  const overlayLength = Math.hypot(overlayDx, overlayDy);
  if (baseLength === 0 || overlayLength === 0) return failure('coincident-points');

  const scale = baseLength / overlayLength;
  const theta = Math.atan2(baseDy, baseDx) - Math.atan2(overlayDy, overlayDx);
  const turned = rotate(overlay1, theta);
  return {
    ok: true,
    value: {
      tx: (base1.x - scale * turned.x) / baseSize.widthPx + 0,
      ty: (base1.y - scale * turned.y) / baseSize.heightPx + 0,
      scale,
      rotation: normalizeDegrees((theta * 180) / Math.PI),
    },
  };
}

/**
 * `point` of the source photo (`sourceSize`) mapped by `transform` to the target photo
 * (`targetSize`), normalised to the target. The result may lie outside 0–1; what that means
 * (e.g. a marking that is not transferred, ADR-0043 §7) is the caller's decision.
 */
export function applyAlignmentTransform(
  transform: AlignmentTransform,
  point: NormalizedPoint,
  sourceSize: PhotoSize,
  targetSize: PhotoSize,
): Result<NormalizedPoint, AlignmentGeometryError> {
  if (!isPhotoSize(sourceSize) || !isPhotoSize(targetSize)) return failure('invalid-photo-size');
  if (!isTransform(transform)) return failure('invalid-transform');
  if (!isFinitePoint(point)) return failure('invalid-points');
  return { ok: true, value: mapPoint(transform, point, sourceSize, targetSize) };
}

/**
 * The inverse of `transform`, which maps `sourceSize` to `targetSize`: it maps the target photo
 * back to the source photo, with `tx`, `ty` normalised to the source. Exists for every valid
 * transform, since `scale > 0`.
 */
export function invertAlignmentTransform(
  transform: AlignmentTransform,
  sourceSize: PhotoSize,
  targetSize: PhotoSize,
): Result<AlignmentTransform, AlignmentGeometryError> {
  if (!isPhotoSize(sourceSize) || !isPhotoSize(targetSize)) return failure('invalid-photo-size');
  if (!isTransform(transform)) return failure('invalid-transform');
  const theta = degreesToRadians(transform.rotation);
  const scale = 1 / transform.scale;
  // Source point = scale * R(-θ) * (target point - t), so the new translation is -scale * R(-θ) t.
  const back = rotate(
    { x: transform.tx * targetSize.widthPx, y: transform.ty * targetSize.heightPx },
    -theta,
  );
  return {
    ok: true,
    value: {
      tx: (-scale * back.x) / sourceSize.widthPx + 0,
      ty: (-scale * back.y) / sourceSize.heightPx + 0,
      scale,
      rotation: normalizeDegrees(-transform.rotation),
    },
  };
}

/**
 * The error at the control points (ADR-0043 §4): the larger of the two distances, in pixels of the
 * base file, between a base control point and its overlay control point mapped by `transform`.
 * Not rounded; the writer rounds it to 2 decimal places.
 */
export function alignmentErrorPx(
  transform: AlignmentTransform,
  pairs: readonly [ControlPointPair, ControlPointPair],
  baseSize: PhotoSize,
  overlaySize: PhotoSize,
): Result<number, AlignmentGeometryError> {
  if (!isPhotoSize(baseSize) || !isPhotoSize(overlaySize)) return failure('invalid-photo-size');
  if (!isTransform(transform)) return failure('invalid-transform');
  if (!isPairs(pairs)) return failure('invalid-points');
  let errorPx = 0;
  for (const { base, overlay } of pairs) {
    const mapped = mapPoint(transform, overlay, overlaySize, baseSize);
    const distance = Math.hypot(
      (mapped.x - base.x) * baseSize.widthPx,
      (mapped.y - base.y) * baseSize.heightPx,
    );
    errorPx = Math.max(errorPx, distance);
  }
  return { ok: true, value: errorPx };
}

function mapPoint(
  transform: AlignmentTransform,
  point: NormalizedPoint,
  sourceSize: PhotoSize,
  targetSize: PhotoSize,
): NormalizedPoint {
  const turned = rotate(toPixels(point, sourceSize), degreesToRadians(transform.rotation));
  return {
    x: (transform.scale * turned.x) / targetSize.widthPx + transform.tx,
    y: (transform.scale * turned.y) / targetSize.heightPx + transform.ty,
  };
}

interface PixelPoint {
  readonly x: number;
  readonly y: number;
}

function toPixels(point: NormalizedPoint, size: PhotoSize): PixelPoint {
  return { x: point.x * size.widthPx, y: point.y * size.heightPx };
}

/** Turns `point` about the origin by `theta` radians, clockwise on screen (`y` downwards). */
function rotate(point: PixelPoint, theta: number): PixelPoint {
  const cos = Math.cos(theta);
  const sin = Math.sin(theta);
  return { x: cos * point.x - sin * point.y, y: sin * point.x + cos * point.y };
}

function degreesToRadians(degrees: number): number {
  return (degrees * Math.PI) / 180;
}

/** `degrees` in `(-180, 180]`, without `-0`. */
function normalizeDegrees(degrees: number): number {
  let wrapped = degrees % 360;
  if (wrapped > 180) wrapped -= 360;
  if (wrapped <= -180) wrapped += 360;
  return wrapped + 0;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isPositiveFinite(value: unknown): value is number {
  return isFiniteNumber(value) && value > 0;
}

/** The size check of ADR-0043 §1: width and height are finite numbers above 0. */
export function isPhotoSize(size: unknown): size is PhotoSize {
  if (typeof size !== 'object' || size === null) return false;
  const { widthPx, heightPx } = size as Record<string, unknown>;
  return isPositiveFinite(widthPx) && isPositiveFinite(heightPx);
}

/** Whether all four numbers are finite and `scale` is above 0, so an inverse exists. */
export function isTransform(transform: unknown): transform is AlignmentTransform {
  if (typeof transform !== 'object' || transform === null) return false;
  const { tx, ty, scale, rotation } = transform as Record<string, unknown>;
  return (
    isFiniteNumber(tx) && isFiniteNumber(ty) && isFiniteNumber(rotation) && isPositiveFinite(scale)
  );
}

function isFinitePoint(point: unknown): point is NormalizedPoint {
  if (typeof point !== 'object' || point === null) return false;
  const { x, y } = point as Record<string, unknown>;
  return isFiniteNumber(x) && isFiniteNumber(y);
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

function isPairs(pairs: unknown): pairs is readonly [ControlPointPair, ControlPointPair] {
  return (
    Array.isArray(pairs) &&
    pairs.length === 2 &&
    pairs.every(
      (pair: unknown) =>
        typeof pair === 'object' &&
        pair !== null &&
        isNormalizedPoint((pair as Record<string, unknown>).base) &&
        isNormalizedPoint((pair as Record<string, unknown>).overlay),
    )
  );
}

function failure<E>(error: E): Result<never, E> {
  return { ok: false, error };
}
