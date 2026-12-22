/**
 * Saving a transform fine-tuned by hand (spec F7, #255) and "Neu laden" after an uncertain save.
 * Pure over the repositories, so the screen only shows the outcome. One `photoAlignment.update`
 * stores the transform together with the error home-core computes from it, in one transaction
 * (ADR-0043 §4), or writes nothing. An update sets the same values however often it runs, so a
 * retry is always safe.
 */
import type { AlignmentTransform, EntityId, PhotoAlignment } from '@nordbrise/home-core';

import type { Repositories } from '../../services/data-access/guarded-repositories';
import type { SaveRecheck } from '../ui/save-lock';
import { refusalOf, type AlignmentSaveOutcome } from './save-alignment';

/** Half the last stored decimal place (ADR-0043 §2) with room for floating point. */
const STORED_TOLERANCE = 0.51e-6;
const STORED_ROTATION_TOLERANCE = 0.51e-4;

/** Stores `transform` for the alignment `id`. Never throws: an error comes back as `failed`. */
export function saveFineTuning(
  repositories: Pick<Repositories, 'photoAlignment'>,
  id: EntityId,
  transform: AlignmentTransform,
): AlignmentSaveOutcome {
  try {
    const result = repositories.photoAlignment.update(id, { transform });
    return result.ok ? { kind: 'saved' } : { kind: 'refused', refusal: refusalOf(result.error) };
  } catch (error: unknown) {
    return { kind: 'failed', error };
  }
}

/**
 * What "Neu laden" found: the alignment holds `transform` as stored (`saved`) or another one
 * (`not-saved`), it is gone or replaced (`leave`), or the read failed. Never throws.
 */
export function recheckFineTuning(
  repositories: Pick<Repositories, 'photoAlignment'>,
  { id, basePhotoId, overlayPhotoId }: PhotoAlignment,
  transform: AlignmentTransform,
): SaveRecheck {
  try {
    const active = repositories.photoAlignment.getByPair(basePhotoId, overlayPhotoId);
    if (active?.id !== id) return { kind: 'leave' };
    return isStoredAs(active.transform, transform) ? { kind: 'saved' } : { kind: 'not-saved' };
  } catch (error: unknown) {
    return { kind: 'failed', error };
  }
}

/** Whether `stored` is `transform` rounded to the stored decimal places (ADR-0043 §2). */
function isStoredAs(stored: AlignmentTransform, transform: AlignmentTransform): boolean {
  const turned = Math.abs(stored.rotation - transform.rotation);
  return (
    Math.abs(stored.tx - transform.tx) <= STORED_TOLERANCE &&
    Math.abs(stored.ty - transform.ty) <= STORED_TOLERANCE &&
    Math.abs(stored.scale - transform.scale) <= STORED_TOLERANCE &&
    // A rotation just above -180 is stored as 180.
    Math.min(turned, 360 - turned) <= STORED_ROTATION_TOLERANCE
  );
}
