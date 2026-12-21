/**
 * The rules of drawing a stroke in the photo editor (#220, spec F4): which shapes a stroke can
 * have, when a stroke is finished and what the repository gets for it. Pure, so the screen only
 * keeps the state and the tests need no rendering.
 *
 * A line ends with its second point and is saved at once. A polyline takes one point per tap and
 * ends with "Fertig" from its second point on. Points (`kind` `point`) come with #221.
 */
import type { AnnotationInput, EntityId, NormalizedPoint } from '@nordbrise/home-core';

import type { UtilityType } from './utility-colors';

/** The shapes a stroke can have, in the order the editor offers them. */
export const STROKE_KINDS = Object.freeze(['line', 'polyline'] as const);

/** One of `STROKE_KINDS`. */
export type StrokeKind = (typeof STROKE_KINDS)[number];

/**
 * The most points of a polyline: ADR-0041 §2 caps `annotation.points` at 200, and that cap stays
 * for format version 1 (§5), so it is not read from home-core at run time.
 */
export const POLYLINE_MAX_POINTS = 200;

/** A finished stroke: its shape, its utility and its points in drawing order. */
export interface Stroke {
  readonly kind: StrokeKind;
  readonly utility: UtilityType;
  readonly points: readonly NormalizedPoint[];
}

/** The points after a tap, and whether the stroke is finished by it (a line's second point). */
export interface AddedPoint {
  readonly points: readonly NormalizedPoint[];
  readonly finished: boolean;
}

/**
 * Adds `point` to the stroke drawn so far. A line is finished with its second point; a polyline
 * stays open and takes no point beyond `POLYLINE_MAX_POINTS` (then `points` is returned as given).
 */
export function addStrokePoint(
  kind: StrokeKind,
  points: readonly NormalizedPoint[],
  point: NormalizedPoint,
): AddedPoint {
  if (kind === 'line') {
    const next = [...points, point];
    return { points: next, finished: next.length >= 2 };
  }
  if (points.length >= POLYLINE_MAX_POINTS) return { points, finished: false };
  return { points: [...points, point], finished: false };
}

/** Whether "Fertig" may end the stroke: a polyline with at least two points. */
export function canFinishStroke(kind: StrokeKind, points: readonly NormalizedPoint[]): boolean {
  return kind === 'polyline' && points.length >= 2;
}

/**
 * Whether the shape may change to `to` while `points` are drawn: to a polyline always, to a line
 * only while at most one point is set, so no point drawn is dropped.
 */
export function canSwitchStrokeKind(to: StrokeKind, points: readonly NormalizedPoint[]): boolean {
  return to === 'polyline' || points.length <= 1;
}

/** What `annotation.create` gets for the finished `stroke` on the Photo `photoId`. */
export function strokeInput(photoId: EntityId, stroke: Stroke): AnnotationInput {
  return {
    photoId,
    kind: stroke.kind,
    utilityType: stroke.utility,
    points: stroke.points,
  };
}
