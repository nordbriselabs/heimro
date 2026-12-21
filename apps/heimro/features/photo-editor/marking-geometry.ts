/**
 * The arithmetic of the photo editor (#219, ADR-0042 decision 2): where the photo sits in its
 * frame, how a stored point (normalised to the photo file, ADR-0041 §1) becomes a coordinate of
 * the drawing layer, how large a stroke or radius is in that layer at a zoom, and where a point
 * ends up on the screen, which marking a tap hits and where a dragged marking lands (#222). Pure,
 * so the components only feed in sizes and the tests need no layout.
 *
 * The drawing layer's `viewBox` is the photo file in pixels (`0 0 widthPx heightPx`) and is laid
 * over exactly the box the photo is shown in, inside the same transformed view as the photo. So a
 * marking lies on the same photo pixel at every zoom and offset: both move with one transform.
 */
import type { NormalizedPoint, Photo } from '@nordbrise/home-core';

import { MIN_SCALE } from '../photos/photo-zoom';

/** The editor zooms from the whole photo up to five times (#219, A-F4-2: 1× to 5×). */
export const EDITOR_MAX_SCALE = 5;

/** A width and height in screen points. */
export interface Size {
  readonly width: number;
  readonly height: number;
}

/** A box in screen points: its top left corner and its size. */
export interface Box extends Size {
  readonly x: number;
  readonly y: number;
}

/** A point in screen points, or in pixels of the photo file. */
export interface Point {
  readonly x: number;
  readonly y: number;
}

/** The size of the stored photo file. */
export type PhotoPixelSize = Pick<Photo, 'widthPx' | 'heightPx'>;

/**
 * The transform of the view that holds photo and drawing layer: React Native applies the offsets,
 * then the zoom around the view's centre.
 */
export interface ViewTransform {
  readonly scale: number;
  readonly x: number;
  readonly y: number;
}

/**
 * The box the whole photo is shown in at zoom 1: as large as fits into `frame` with the photo's
 * aspect ratio, centred (`resizeMode="contain"`). Null while the frame or the photo has no size,
 * e.g. before the first layout.
 */
export function fittedPhotoBox(frame: Size, photo: PhotoPixelSize): Box | null {
  if (!isPositive(frame.width) || !isPositive(frame.height)) return null;
  if (!isPositive(photo.widthPx) || !isPositive(photo.heightPx)) return null;
  const factor = Math.min(frame.width / photo.widthPx, frame.height / photo.heightPx);
  const width = photo.widthPx * factor;
  const height = photo.heightPx * factor;
  return { x: (frame.width - width) / 2, y: (frame.height - height) / 2, width, height };
}

/** The `viewBox` of the drawing layer: the photo file in pixels. */
export function photoViewBox(photo: PhotoPixelSize): string {
  return `0 0 ${String(photo.widthPx)} ${String(photo.heightPx)}`;
}

/**
 * A stored point in pixels of the photo file: `x` scaled by the width, `y` by the height, each on
 * its own (ADR-0041 normalises them separately).
 */
export function toPhotoPixels(point: NormalizedPoint, photo: PhotoPixelSize): Point {
  return { x: point.x * photo.widthPx, y: point.y * photo.heightPx };
}

/** The `points` attribute of a polyline over `points`: `x,y` pairs in photo pixels. */
export function polylinePoints(points: readonly NormalizedPoint[], photo: PhotoPixelSize): string {
  return points
    .map((point) => {
      const { x, y } = toPhotoPixels(point, photo);
      return `${String(x)},${String(y)}`;
    })
    .join(' ');
}

/**
 * A size given in screen points (stroke width, radius) in units of the `viewBox`, so it stays the
 * same on screen at every zoom (ADR-0042 decision 2): `sizePt * (widthPx / displayedWidthPt) /
 * zoom`. `displayedWidthPt` is the width of the photo's box at zoom 1. A zoom below 1 or no
 * finite number counts as 1.
 */
export function sizeInViewBox(
  sizePt: number,
  photo: PhotoPixelSize,
  displayedWidthPt: number,
  zoom: number,
): number {
  const shownZoom = Number.isFinite(zoom) ? Math.max(MIN_SCALE, zoom) : MIN_SCALE;
  return (sizePt * (photo.widthPx / displayedWidthPt)) / shownZoom;
}

/**
 * Where the stored `point` is on the screen, relative to the frame's top left corner, when the
 * photo is shown in `frame` with `transform`; null while the frame has no size. The same formula
 * holds for the photo pixel under the point, which is what keeps markings and photo together; the
 * selection of a marking (#222) hit-tests with it (`nearestMarking`).
 */
export function toScreenPoint(
  point: NormalizedPoint,
  photo: PhotoPixelSize,
  frame: Size,
  transform: ViewTransform,
): Point | null {
  const box = fittedPhotoBox(frame, photo);
  if (box === null) return null;
  const centreX = frame.width / 2;
  const centreY = frame.height / 2;
  const localX = box.x + point.x * box.width;
  const localY = box.y + point.y * box.height;
  return {
    x: centreX + transform.x + transform.scale * (localX - centreX),
    y: centreY + transform.y + transform.scale * (localY - centreY),
  };
}

/**
 * The stored point under the screen point `screen` (relative to the frame's top left corner, as a
 * tap reports it) when the photo is shown in `frame` with `transform`: the inverse of
 * `toScreenPoint`, so a point drawn by a tap lies on the photo pixel under the finger at every
 * zoom and offset (#220). Null for a tap beside the photo (outside 0–1, ADR-0041 §1), before the
 * frame is laid out, and for a zoom that is no positive finite number.
 */
export function toPhotoPoint(
  screen: Point,
  photo: PhotoPixelSize,
  frame: Size,
  transform: ViewTransform,
): NormalizedPoint | null {
  const box = fittedPhotoBox(frame, photo);
  if (box === null || !isPositive(transform.scale)) return null;
  const centreX = frame.width / 2;
  const centreY = frame.height / 2;
  const localX = centreX + (screen.x - centreX - transform.x) / transform.scale;
  const localY = centreY + (screen.y - centreY - transform.y) / transform.scale;
  const x = toUnit((localX - box.x) / box.width);
  const y = toUnit((localY - box.y) / box.height);
  return x === null || y === null ? null : { x, y };
}

/**
 * How far outside 0–1 a coordinate may come out and still count as the edge: the inverse
 * transform is floating point arithmetic, so a tap on the edge can land a few ulps beyond it.
 */
const EDGE_TOLERANCE = 1e-9;

/** `value` on the photo (0 and 1 are its edges, ADR-0041 §1), or null if it lies beside it. */
function toUnit(value: number): number | null {
  if (!Number.isFinite(value) || value < -EDGE_TOLERANCE || value > 1 + EDGE_TOLERANCE) {
    return null;
  }
  return Math.min(1, Math.max(0, value));
}

function isPositive(value: number): boolean {
  return Number.isFinite(value) && value > 0;
}

/**
 * The radius of the zone around a marking in which a tap selects it, in screen points (#222): the
 * same at every zoom, since it is measured on the screen. 22 pt each side makes the 44 pt touch
 * target of the platform guidelines.
 */
export const HIT_RADIUS_PT = 22;

/** The distance from `point` to the segment `from`–`to`, in the points' unit. */
export function distanceToSegment(point: Point, from: Point, to: Point): number {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const lengthSquared = dx * dx + dy * dy;
  const along =
    lengthSquared === 0
      ? 0
      : Math.min(
          1,
          Math.max(0, ((point.x - from.x) * dx + (point.y - from.y) * dy) / lengthSquared),
        );
  return Math.hypot(point.x - (from.x + along * dx), point.y - (from.y + along * dy));
}

/**
 * How far the screen point `screen` lies from the marking with the stored `points`, on the screen:
 * to the point itself, or to the nearest segment of a line or polyline. Infinity for no points or
 * a frame that is not laid out.
 */
export function screenDistance(
  screen: Point,
  points: readonly NormalizedPoint[],
  photo: PhotoPixelSize,
  frame: Size,
  transform: ViewTransform,
): number {
  const shown: Point[] = [];
  for (const point of points) {
    const onScreen = toScreenPoint(point, photo, frame, transform);
    if (onScreen === null) return Number.POSITIVE_INFINITY;
    shown.push(onScreen);
  }
  const [first, ...rest] = shown;
  if (first === undefined) return Number.POSITIVE_INFINITY;
  if (rest.length === 0) return Math.hypot(screen.x - first.x, screen.y - first.y);
  let nearest = Number.POSITIVE_INFINITY;
  let from = first;
  for (const to of rest) {
    nearest = Math.min(nearest, distanceToSegment(screen, from, to));
    from = to;
  }
  return nearest;
}

/** A marking as far as the hit test needs it. */
export interface HitTarget {
  readonly id: string;
  readonly points: readonly NormalizedPoint[];
}

/**
 * The ID of the marking nearest to the screen point `screen` within `HIT_RADIUS_PT`, or null if
 * none lies that close. Of two at the same distance the later one wins: it is drawn above.
 */
export function nearestMarking(
  screen: Point,
  markings: readonly HitTarget[],
  photo: PhotoPixelSize,
  frame: Size,
  transform: ViewTransform,
): string | null {
  let found: string | null = null;
  let nearest = HIT_RADIUS_PT;
  for (const marking of markings) {
    const distance = screenDistance(screen, marking.points, photo, frame, transform);
    if (distance <= nearest) {
      found = marking.id;
      nearest = distance;
    }
  }
  return found;
}

/**
 * A move of the finger by `delta` screen points as a move of stored points (ADR-0041 §1): divided
 * by the size of the photo on the screen at the zoom of `transform`. Null while the frame is not
 * laid out or the zoom is no positive finite number.
 */
export function toPhotoDelta(
  delta: Point,
  photo: PhotoPixelSize,
  frame: Size,
  transform: ViewTransform,
): Point | null {
  const box = fittedPhotoBox(frame, photo);
  if (box === null || !isPositive(transform.scale)) return null;
  return {
    x: delta.x / (box.width * transform.scale),
    y: delta.y / (box.height * transform.scale),
  };
}

/**
 * `points` moved together by `delta` (stored units), so the marking keeps its shape; the move is
 * limited so that every point stays on the photo (0–1, ADR-0041 §1). A marking at an edge slides
 * along it instead of leaving the photo.
 */
export function movedPoints(
  points: readonly NormalizedPoint[],
  delta: Point,
): readonly NormalizedPoint[] {
  if (points.length === 0) return points;
  const dx = limitedShift(
    points.map((point) => point.x),
    delta.x,
  );
  const dy = limitedShift(
    points.map((point) => point.y),
    delta.y,
  );
  return points.map((point) => ({ x: clampUnit(point.x + dx), y: clampUnit(point.y + dy) }));
}

/** `shift` limited so that no value of `values` leaves 0–1; 0 for a shift that is no number. */
function limitedShift(values: readonly number[], shift: number): number {
  if (!Number.isFinite(shift)) return 0;
  const lowest = Math.min(...values);
  const highest = Math.max(...values);
  return Math.min(1 - highest, Math.max(-lowest, shift));
}

function clampUnit(value: number): number {
  return Math.min(1, Math.max(0, value));
}

/** Where a marking's text sits, in photo pixels: its baseline point and which end lies there. */
export interface LabelPlacement extends Point {
  readonly anchor: 'start' | 'end';
}

/**
 * Where the distances of a marking are written on the photo (#224), in photo pixels: above its
 * highest point, `gap` away, or below it when the text of height `height` would leave the photo
 * at the top. On the left half the text runs to the right of that point, on the right half to the
 * left, so it stays on the photo. Null for a marking without points.
 */
export function labelPlacement(
  points: readonly NormalizedPoint[],
  photo: PhotoPixelSize,
  gap: number,
  height: number,
): LabelPlacement | null {
  let top: Point | null = null;
  for (const point of points) {
    const pixels = toPhotoPixels(point, photo);
    if (top === null || pixels.y < top.y) top = pixels;
  }
  if (top === null) return null;
  const above = top.y - gap;
  const y = above - height >= 0 ? above : top.y + gap + height;
  return { x: top.x, y, anchor: top.x <= photo.widthPx / 2 ? 'start' : 'end' };
}
