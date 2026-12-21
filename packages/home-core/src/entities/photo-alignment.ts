import type { EntityId, SyncFields } from '../sync';
import type { AlignmentTransform, ControlPointPair } from './alignment-geometry';

/**
 * How an overlay photo lies on a base photo of the same wall (spec F7, "Data model"), as a
 * repository reads it: `transform` and `controlPoints` parsed from the stored JSON, `errorPx`
 * checked (ADR-0043 §2–§4). At most one active alignment per ordered pair of photos; both photos
 * are different and belong to the same wall (`photoAlignment` in `src/schema/drawing.ts`).
 */
export interface PhotoAlignment extends SyncFields {
  /** Column `base_photo_id`: the photo the overlay is laid on, usually the finished wall. */
  basePhotoId: EntityId;
  /** Column `overlay_photo_id`: the photo laid on top, usually the shell. */
  overlayPhotoId: EntityId;
  /** Column `transform`: maps the overlay photo to the base photo (ADR-0043 §1, §2). */
  transform: AlignmentTransform;
  /** Column `control_points`: the two pairs the user set, in the order set (ADR-0043 §3). */
  controlPoints: readonly [ControlPointPair, ControlPointPair];
  /**
   * Column `error_px`: the larger distance at the control points, in pixels of the stored base
   * file, between a base point and its overlay point mapped by `transform` (ADR-0043 §4). Always
   * computed by the repository, never given by a caller.
   */
  errorPx: number;
}
