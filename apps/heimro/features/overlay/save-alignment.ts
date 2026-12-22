/**
 * Saving the alignment of two photos (spec F7, #254) and "Neu laden" after an uncertain save. Pure
 * over the repositories, so the screen only shows the outcome. One `photoAlignment.set` computes
 * the transform from the control points and replaces the pair's active alignment in one transaction
 * (ADR-0043), or writes nothing: a failed or refused save never loses the alignment stored before.
 */
import type {
  ControlPointPair,
  EntityId,
  PhotoAlignmentError,
  PhotoAlignmentInput,
} from '@nordbrise/home-core';

import type { Repositories } from '../../services/data-access/guarded-repositories';
import { isInvalidStoredValue } from '../photo-editor/save-calibration';
import type { FailedSave, SaveRecheck } from '../ui/save-lock';

/** One try of saving an alignment. */
export interface AlignmentRequest extends PhotoAlignmentInput {
  /**
   * The alignment's ID (UUID v7, ADR-0007), created before the first try and kept for every retry,
   * so a try that landed although it reported an error is answered with `entity-exists` instead of
   * replacing the alignment a second time.
   */
  readonly alignmentId: EntityId;
  readonly controlPoints: readonly [ControlPointPair, ControlPointPair];
}

/** Why home-core refused the points or the photos; nothing was written. */
export type AlignmentRefusal =
  | Extract<
      PhotoAlignmentError,
      {
        readonly kind:
          'points-too-close' | 'transform-out-of-range' | 'invalid-photo-size' | 'different-walls';
      }
    >
  /** Anything else: a computed error that is no number, or IDs the screen would never pass. */
  | { readonly kind: 'other' };

/** The outcome of one save. */
export type AlignmentSaveOutcome =
  | { readonly kind: 'saved' }
  | { readonly kind: 'refused'; readonly refusal: AlignmentRefusal }
  /** A repository threw; see `repositoryErrorKeys`. */
  | FailedSave;

/** Stores the alignment of `request`. Never throws: a thrown error comes back as `failed`. */
export function saveAlignment(
  repositories: Pick<Repositories, 'photoAlignment'>,
  { alignmentId, basePhotoId, overlayPhotoId, controlPoints }: AlignmentRequest,
): AlignmentSaveOutcome {
  try {
    const result = repositories.photoAlignment.set(alignmentId, {
      basePhotoId,
      overlayPhotoId,
      controlPoints,
    });
    return result.ok ? { kind: 'saved' } : { kind: 'refused', refusal: refusalOf(result.error) };
  } catch (error: unknown) {
    return { kind: 'failed', error };
  }
}

/** What the app says about `error`; also for fine-tuning (`save-fine-tuning.ts`). */
export function refusalOf(error: PhotoAlignmentError): AlignmentRefusal {
  switch (error.kind) {
    case 'points-too-close':
    case 'transform-out-of-range':
    case 'invalid-photo-size':
    case 'different-walls':
      return error;
    case 'validation':
    case 'same-photo':
    case 'invalid-computed-error-px':
      return { kind: 'other' };
  }
}

/**
 * What "Neu laden" found: the alignment is the pair's active one (`saved`), it is not
 * (`not-saved`, so the same ID is saved again), a photo is gone (`leave`), or the read failed. A
 * broken stored alignment is `not-saved`: the one just saved was built by home-core and cannot be
 * broken, so the old one is still active. Never throws.
 */
export function recheckAlignment(
  repositories: Pick<Repositories, 'photo' | 'photoAlignment'>,
  request: Pick<AlignmentRequest, 'alignmentId' | 'basePhotoId' | 'overlayPhotoId'>,
): SaveRecheck {
  const { alignmentId, basePhotoId, overlayPhotoId } = request;
  try {
    const gone = [basePhotoId, overlayPhotoId].some(
      (id) => repositories.photo.findById(id) === null,
    );
    if (gone) return { kind: 'leave' };
    const active = repositories.photoAlignment.getByPair(basePhotoId, overlayPhotoId);
    return active?.id === alignmentId ? { kind: 'saved' } : { kind: 'not-saved' };
  } catch (error: unknown) {
    if (isInvalidStoredValue(error)) return { kind: 'not-saved' };
    return { kind: 'failed', error };
  }
}
