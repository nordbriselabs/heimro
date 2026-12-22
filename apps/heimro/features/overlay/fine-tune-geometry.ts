/**
 * The arithmetic of fine-tuning an alignment by hand (#255): what a zoom, a turn and a move of the
 * overlay photo on the screen make of its transform (ADR-0043 §1, §2). Pure; nothing is rounded,
 * that is home-core's when it writes.
 *
 * Everything is computed in pixels of the base photo, as the transform itself, so a turn never
 * shears a photo that is not square. The result stays within the bounds of ADR-0043 §2, so a
 * gesture never leads to a transform home-core refuses.
 */
import {
  ALIGNMENT_SCALE_MAX,
  ALIGNMENT_SCALE_MIN,
  ALIGNMENT_TRANSLATION_LIMIT,
  type AlignmentTransform,
} from '@nordbrise/home-core';

import {
  fittedPhotoBox,
  type PhotoPixelSize,
  type Point,
  type Size,
} from '../photo-editor/marking-geometry';

/** One change of the overlay photo's place, as seen on the screen. */
export interface TransformChange {
  /** The factor the overlay photo grows by; 1 for none. */
  readonly scale: number;
  /** The turn in degrees, positive clockwise. */
  readonly degrees: number;
  /** The place that zoom and turn leave where it is, normalised to the base photo. */
  readonly pivot: Point;
  /** The move, normalised to the base photo's width and height. */
  readonly move: Point;
}

/**
 * `transform` with `change` applied: zoomed and turned about the pivot, then moved. Where a bound
 * is reached, the value stops there. A change that is no finite number leaves `transform` as it is.
 */
export function adjustTransform(
  transform: AlignmentTransform,
  { scale, degrees, pivot, move }: TransformChange,
  base: PhotoPixelSize,
): AlignmentTransform {
  const nextScale = clamp(transform.scale * scale, ALIGNMENT_SCALE_MIN, ALIGNMENT_SCALE_MAX);
  // What the scale really changes by, so the pivot stays in place at a bound as well.
  const factor = nextScale / transform.scale;
  const theta = (degrees * Math.PI) / 180;
  const cos = Math.cos(theta);
  const sin = Math.sin(theta);
  const dx = (transform.tx - pivot.x) * base.widthPx;
  const dy = (transform.ty - pivot.y) * base.heightPx;
  const next: AlignmentTransform = {
    tx: clampTranslation(pivot.x + (factor * (cos * dx - sin * dy)) / base.widthPx + move.x),
    ty: clampTranslation(pivot.y + (factor * (sin * dx + cos * dy)) / base.heightPx + move.y),
    scale: nextScale,
    rotation: halfOpenDegrees(transform.rotation + degrees),
  };
  return Object.values(next).every(Number.isFinite) ? next : transform;
}

/**
 * The place `point` of the frame on the base photo fitted into it, normalised; outside 0–1 beside
 * the photo. Null while the frame or the photo has no size.
 */
export function toBasePoint(point: Point, frame: Size, base: PhotoPixelSize): Point | null {
  const box = fittedPhotoBox(frame, base);
  if (box === null) return null;
  return { x: (point.x - box.x) / box.width, y: (point.y - box.y) / box.height };
}

/** A move on the screen, normalised to the base photo; null as for `toBasePoint`. */
export function toBaseMove(move: Point, frame: Size, base: PhotoPixelSize): Point | null {
  const box = fittedPhotoBox(frame, base);
  if (box === null) return null;
  return { x: move.x / box.width, y: move.y / box.height };
}

/**
 * A move by `share` of the base photo's long edge in the direction `x`, `y` (each -1, 0 or 1),
 * normalised: the same number of pixels sideways as up and down.
 */
export function pixelMove(x: number, y: number, share: number, base: PhotoPixelSize): Point {
  const stepPx = share * Math.max(base.widthPx, base.heightPx);
  return { x: (x * stepPx) / base.widthPx, y: (y * stepPx) / base.heightPx };
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function clampTranslation(value: number): number {
  return clamp(value, -ALIGNMENT_TRANSLATION_LIMIT, ALIGNMENT_TRANSLATION_LIMIT);
}

/** `degrees` in `(-180, 180]`, as home-core writes a rotation (ADR-0043 §2). */
function halfOpenDegrees(degrees: number): number {
  const wrapped = degrees % 360;
  if (wrapped > 180) return wrapped - 360;
  return wrapped <= -180 ? wrapped + 360 : wrapped;
}
