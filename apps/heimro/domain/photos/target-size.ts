/**
 * The size of a stored photo (ADR-0027 §2 point 3, spec "HEIC or very large photos"): long edge
 * at most 3000 px, never enlarged.
 */

/** A size in whole pixels. */
export interface PixelSize {
  readonly widthPx: number;
  readonly heightPx: number;
}

/** The longest edge a stored photo may have. Part of the stored-photo rule (ADR-0027). */
export const MAX_LONG_EDGE_PX = 3000;

/**
 * The size a photo is stored at, from its upright size: unchanged if the long edge is at most
 * `MAX_LONG_EDGE_PX`; otherwise long edge exactly `MAX_LONG_EDGE_PX` and short edge
 * `round(short × MAX_LONG_EDGE_PX / long)`, at least 1. 4032 × 3024 becomes 3000 × 2250. Both
 * values go to the resize, so the library never rounds on its own.
 *
 * @param upright width and height after orientation, both positive integers (the pipeline
 *   refuses other values as `decode-failed` before calling this).
 */
export function photoTargetSize(upright: PixelSize): PixelSize {
  const { widthPx, heightPx } = upright;
  const longEdge = Math.max(widthPx, heightPx);
  if (longEdge <= MAX_LONG_EDGE_PX) return { widthPx, heightPx };
  const scaled = (edge: number): number =>
    edge === longEdge
      ? MAX_LONG_EDGE_PX
      : Math.max(1, Math.round((edge * MAX_LONG_EDGE_PX) / longEdge));
  return { widthPx: scaled(widthPx), heightPx: scaled(heightPx) };
}

/** Whether `value` can be a pixel count of a decoded image: an integer of at least 1. */
export function isPixelCount(value: number): boolean {
  return Number.isInteger(value) && value >= 1;
}
