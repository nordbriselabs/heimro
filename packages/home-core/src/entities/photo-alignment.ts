import type { EntityId, SyncFields } from '../sync';
import type { AlignmentTransform, ControlPointPair } from './alignment-geometry';
import type { ValidationError } from './validation';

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

/**
 * What the user sets as the alignment of two photos of one wall (spec F7, ADR-0043 §1, §3): the
 * base photo, the overlay photo and the two control point pairs in the order set, each point
 * normalised to its own photo (ADR-0041 §1). The repository derives `transform` from the points
 * and computes `errorPx`; a caller passes neither.
 */
export interface PhotoAlignmentInput {
  basePhotoId: EntityId;
  overlayPhotoId: EntityId;
  controlPoints: readonly [ControlPointPair, ControlPointPair];
}

/**
 * A change of a stored alignment: the transform after fine-tuning by hand (ADR-0043 §4). The
 * photos and the control points stay as stored; new control points make a new alignment
 * (`PhotoAlignmentRepository.set`). The repository computes `errorPx` again.
 */
export interface PhotoAlignmentPatch {
  transform: AlignmentTransform;
}

/**
 * Why an alignment was not written (ADR-0043 §1–§4), for developers: a code, never a value or a
 * size. Nothing is written after any of them.
 *
 * - `validation`: `basePhotoId` or `overlayPhotoId` is missing or blank (`required`).
 * - `same-photo`: both IDs name the same photo.
 * - `different-walls`: the photos do not belong to the same wall, or one belongs to no wall.
 * - `invalid-photo-size`: a photo's stored `width_px` or `height_px` is no finite number above 0
 *   (ADR-0043 §1); the app says so once and offers no retry.
 * - `points-too-close`: the two control points of `photo` lie less than 1 % of that photo's long
 *   edge apart in pixels (ADR-0043 §3); the app asks for points further apart.
 * - `transform-out-of-range`: the transform derived from the points, or the one of a patch, lies
 *   outside the bounds of ADR-0043 §2 after rounding, or holds a number that is not finite.
 * - `invalid-computed-error-px`: the computed `error_px` is negative or not finite (ADR-0043 §4).
 */
export type PhotoAlignmentError =
  | ValidationError<'basePhotoId' | 'overlayPhotoId'>
  | { readonly kind: 'same-photo' }
  | { readonly kind: 'different-walls' }
  | { readonly kind: 'invalid-photo-size' }
  | { readonly kind: 'points-too-close'; readonly photo: 'base' | 'overlay' }
  | { readonly kind: 'transform-out-of-range' }
  | { readonly kind: 'invalid-computed-error-px' };
