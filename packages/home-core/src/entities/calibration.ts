import type { EntityId, SyncFields } from '../sync';
import type { NormalizedPoint } from './drawing-format';

/**
 * A known distance marked on a photo, for estimated measurements (spec F4, "Data model"), as a
 * repository reads it: both points parsed from the stored JSON (ADR-0041 §3). At most one active
 * calibration per photo. A distance between the points is computed in pixels of the photo, never
 * on the normalised values (ADR-0041 §3).
 */
export interface Calibration extends SyncFields {
  /** Column `photo_id`. */
  photoId: EntityId;
  /** Column `point_a`. */
  pointA: NormalizedPoint;
  /** Column `point_b`. */
  pointB: NormalizedPoint;
  /** Column `real_length_cm`: the real length between the points, in centimetres. */
  realLengthCm: number;
}
