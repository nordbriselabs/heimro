/**
 * Saving the reference measure of a photo (#223) and "Neu laden" after an uncertain save. Pure
 * over the repositories, so the editor only shows the outcome. One `calibration.set` replaces an
 * active calibration of the photo in one transaction (the old one goes to the trash, the new one
 * is stored), or writes nothing: a failed save never loses the calibration stored before it.
 */
import {
  DatabaseError,
  type Calibration,
  type CalibrationInputError,
  type EntityId,
  type NormalizedPoint,
} from '@nordbrise/home-core';

import type { Repositories } from '../../services/data-access/guarded-repositories';

/** One try of saving a reference measure. */
export interface CalibrationRequest {
  /**
   * The calibration's ID (UUID v7, ADR-0007), created when the user saves and kept for every
   * retry, so a try that landed although it reported an error is answered with `entity-exists`
   * instead of replacing the calibration a second time.
   */
  readonly calibrationId: EntityId;
  readonly photoId: EntityId;
  readonly pointA: NormalizedPoint;
  readonly pointB: NormalizedPoint;
  /** In centimetres, as the user typed it. */
  readonly realLengthCm: number;
}

/**
 * Why home-core refused the input before any SQL, for a message next to the field: both points on
 * one spot (`samePoints`), a length outside `min`–`max` cm (`outOfRange`), or anything else the
 * editor builds itself (`other`, a programming error).
 */
export type CalibrationRejection =
  | { readonly kind: 'samePoints' }
  | { readonly kind: 'outOfRange'; readonly min: number; readonly max: number }
  | { readonly kind: 'other' };

/** The outcome of one save. */
export type CalibrationSaveOutcome =
  | { readonly kind: 'saved'; readonly calibration: Calibration }
  /** Refused before any SQL: nothing is written, the input can be corrected and saved. */
  | { readonly kind: 'rejected'; readonly rejection: CalibrationRejection }
  /** A repository threw; see `repositoryErrorKeys`. */
  | { readonly kind: 'failed'; readonly error: unknown };

/** Stores the reference measure of `request`. Never throws: a thrown error comes back as `failed`. */
export function saveCalibration(
  repositories: Pick<Repositories, 'calibration'>,
  request: CalibrationRequest,
): CalibrationSaveOutcome {
  try {
    const result = repositories.calibration.set(request.calibrationId, {
      photoId: request.photoId,
      pointA: request.pointA,
      pointB: request.pointB,
      realLengthCm: request.realLengthCm,
    });
    if (result.ok) return { kind: 'saved', calibration: result.value };
    return { kind: 'rejected', rejection: rejectionOf(result.error) };
  } catch (error: unknown) {
    return { kind: 'failed', error };
  }
}

function rejectionOf(error: CalibrationInputError): CalibrationRejection {
  if (error.kind === 'samePoints') return { kind: 'samePoints' };
  for (const issue of error.issues) {
    if (issue.field === 'realLengthCm' && issue.code === 'outOfRange') {
      return { kind: 'outOfRange', min: issue.min, max: issue.max };
    }
  }
  return { kind: 'other' };
}

/**
 * What "Neu laden" found: the reference measure is the photo's active one (`saved`), it is not
 * (`not-saved`, so the same ID is saved again), the Photo is gone (`photo-gone`), or the read
 * failed. A broken stored calibration (`invalid-stored-value`, ADR-0041 §6) is `not-saved`: the
 * one just saved was built by home-core and cannot be broken, so the old one is still active.
 */
export type CalibrationRecheck =
  | { readonly kind: 'saved' }
  | { readonly kind: 'not-saved' }
  | { readonly kind: 'photo-gone' }
  | { readonly kind: 'failed'; readonly error: unknown };

/** Reads whether the reference measure of `request` is stored. Never throws. */
export function recheckCalibration(
  repositories: Pick<Repositories, 'photo' | 'calibration'>,
  request: Pick<CalibrationRequest, 'calibrationId' | 'photoId'>,
): CalibrationRecheck {
  try {
    if (repositories.photo.findById(request.photoId) === null) return { kind: 'photo-gone' };
    const active = repositories.calibration.getByPhoto(request.photoId);
    return active?.id === request.calibrationId ? { kind: 'saved' } : { kind: 'not-saved' };
  } catch (error: unknown) {
    if (isInvalidStoredValue(error)) return { kind: 'not-saved' };
    return { kind: 'failed', error };
  }
}

/** Whether `error` says a stored value breaks its format (ADR-0041 §6). */
export function isInvalidStoredValue(error: unknown): boolean {
  return error instanceof DatabaseError && error.detail.code === 'invalid-stored-value';
}
