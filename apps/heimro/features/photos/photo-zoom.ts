/**
 * The arithmetic of the full view's gestures (#140): how far a pinch may zoom, where a double tap
 * leads, how far a zoomed photo may move and when a horizontal move pages to another photo. Pure,
 * so the component only feeds in gesture values and the tests need no gestures.
 */

/** The photo fills the screen as a whole; a pinch never makes it smaller. */
export const MIN_SCALE = 1;

/** The largest zoom; enough to read a label on a pipe, still sharp at the stored 2048 px. */
export const MAX_SCALE = 4;

/** The zoom a double tap on the full view leads to. */
export const DOUBLE_TAP_SCALE = 2.5;

/** A move longer than this share of the width pages to the next or previous photo. */
const SWIPE_DISTANCE_SHARE = 0.25;

/** A flick faster than this (points per second) pages even after a short move. */
const SWIPE_VELOCITY = 500;

/**
 * `scale` within `MIN_SCALE` and `maxScale` (`MAX_SCALE` for the full view; the photo editor
 * allows `EDITOR_MAX_SCALE`); anything that is no finite number is `MIN_SCALE`.
 */
export function clampScale(scale: number, maxScale: number = MAX_SCALE): number {
  if (!Number.isFinite(scale)) return MIN_SCALE;
  return Math.min(maxScale, Math.max(MIN_SCALE, scale));
}

/**
 * `offset` along one axis, limited so the edge of a photo zoomed by `scale` never comes off the
 * edge of a view `extent` long: the photo grows by `extent * (scale - 1)`, half to each side.
 */
export function clampOffset(offset: number, scale: number, extent: number): number {
  const limit = Math.max(0, (extent * (scale - 1)) / 2);
  return Math.min(limit, Math.max(-limit, offset));
}

/** Where a double tap leads: from the full view to `DOUBLE_TAP_SCALE`, from any zoom back out. */
export function toggledScale(scale: number): number {
  return scale > MIN_SCALE ? MIN_SCALE : DOUBLE_TAP_SCALE;
}

/** A page step of the full view. */
export type SwipeDirection = 'previous' | 'next';

/** What `swipeDirection` judges: the end of a horizontal move. */
export interface SwipeEnd {
  readonly translationX: number;
  readonly velocityX: number;
  /** Width of the view, in points. */
  readonly width: number;
  /** The zoom when the move ended. */
  readonly scale: number;
}

/**
 * The page step a finished move asks for, or null. A move to the left shows the next photo, one
 * to the right the previous one, if it was long enough or a fast flick the same way. While the
 * photo is zoomed a move pans it and never pages.
 */
export function swipeDirection({
  translationX,
  velocityX,
  width,
  scale,
}: SwipeEnd): SwipeDirection | null {
  if (scale > MIN_SCALE) return null;
  const long = Math.abs(translationX) > width * SWIPE_DISTANCE_SHARE;
  const flick =
    Math.abs(velocityX) > SWIPE_VELOCITY && Math.sign(velocityX) === Math.sign(translationX);
  if (!long && !flick) return null;
  return translationX < 0 ? 'next' : 'previous';
}
