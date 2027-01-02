/**
 * Changing the note and the stage of a Photo (spec F2; #190), from the wall detail. Pure over the
 * Photo repository, so the form only keeps its input and shows the outcome. A save is one
 * `PhotoRepository.update`, which writes the row with its `change_log` entry in one transaction,
 * or nothing. The note is cleaned and checked by `home-core`'s own rules in the repository, before
 * anything is written. The moment the photo was taken is not changed here.
 */
import {
  checkPhotoPatch,
  type EntityId,
  type Photo,
  type PhotoPatch,
  type PhotoStage,
  type ValidationError,
  type ValidationIssue,
} from '@nordbrise/home-core';

import { EntryDeletedError } from '../../services/data-access/entry-deleted';
import type { Repositories } from '../../services/data-access/guarded-repositories';

/** The form's content: the note as typed and the chosen stage. */
export interface PhotoEditInput {
  /** The note as typed; blank clears it (`null` is sent), `home-core` cleans the rest. */
  readonly note: string;
  readonly stage: PhotoStage;
}

/** One save: the Photo and its new note and stage. */
export interface PhotoEditRequest extends PhotoEditInput {
  readonly photoId: EntityId;
}

/** The outcome of one save, discriminated by `kind`. */
export type PhotoSaveOutcome =
  | { readonly kind: 'saved' }
  /**
   * Note, stage or both did not pass `home-core`'s rules; nothing was written. The form marks
   * each field with its issue (null: that field is fine).
   */
  | {
      readonly kind: 'invalid';
      readonly noteIssue: ValidationIssue<'note'> | null;
      readonly stageIssue: ValidationIssue<'stage'> | null;
    }
  /** The repository threw; mapped by `repositoryErrorKeys`. */
  | { readonly kind: 'failed'; readonly error: unknown };

/**
 * What "Neu laden" found after an uncertain or refused save: the Photo already holds the input
 * (`saved`, the earlier try landed), it does not (`not-saved`, so saving again is the step), or the
 * read failed. A deleted Photo is `failed` with `EntryDeletedError`: the form says so and keeps the
 * input (#756).
 */
export type PhotoRecheck =
  | { readonly kind: 'saved' }
  | { readonly kind: 'not-saved' }
  | { readonly kind: 'failed'; readonly error: unknown };

/**
 * The patch of `request`: always note and stage, a blank note as `null` (clears it). A field that
 * did not change writes nothing, and saving the same values again writes nothing either, so a
 * retry after an uncertain save is always safe.
 */
function patchOf(request: PhotoEditRequest): PhotoPatch {
  return { note: request.note.trim() === '' ? null : request.note, stage: request.stage };
}

/** Saves note and stage of the Photo of `request`. Never throws: an error comes back as `failed`. */
export function savePhotoEdit(
  repositories: Pick<Repositories, 'photo'>,
  request: PhotoEditRequest,
): PhotoSaveOutcome {
  try {
    const result = repositories.photo.update(request.photoId, patchOf(request));
    return result.ok ? { kind: 'saved' } : invalidOutcome(result.error);
  } catch (error: unknown) {
    return { kind: 'failed', error };
  }
}

/**
 * After an uncertain or refused save: reads the Photo of `request` and tells whether it already
 * holds the typed note and the chosen stage, or does not. Never throws: a failed read comes back as
 * `failed`, and so does a deleted Photo.
 */
export function recheckPhotoEdit(
  repositories: Pick<Repositories, 'photo'>,
  request: PhotoEditRequest,
): PhotoRecheck {
  let stored: Photo | null;
  try {
    stored = repositories.photo.findById(request.photoId);
  } catch (error: unknown) {
    return { kind: 'failed', error };
  }
  if (stored === null) return { kind: 'failed', error: new EntryDeletedError() };
  return holdsInput(stored, request) ? { kind: 'saved' } : { kind: 'not-saved' };
}

/** Note and stage as the form shows them: an empty note for none. */
export function photoEditInput(photo: Pick<Photo, 'note' | 'stage'>): PhotoEditInput {
  return { note: photo.note ?? '', stage: photo.stage };
}

/**
 * The Photo `photoId` as the form would show it now, or null if it is gone or cannot be read. Never
 * throws: the save and "Neu laden" are what explains such an error.
 */
export function readStoredPhotoEdit(
  repositories: Pick<Repositories, 'photo'>,
  photoId: EntityId,
): PhotoEditInput | null {
  try {
    const stored = repositories.photo.findById(photoId);
    return stored === null ? null : photoEditInput(stored);
  } catch {
    return null;
  }
}

/**
 * Whether `stored` has the note and stage of `request`, compared after `home-core`'s own cleaning
 * (`checkPhotoPatch`, the rules `update` stores with). Input that does not pass was never stored.
 */
function holdsInput(stored: Photo, request: PhotoEditRequest): boolean {
  const cleaned = checkPhotoPatch(patchOf(request));
  return cleaned.ok && cleaned.value.note === stored.note && cleaned.value.stage === stored.stage;
}

/** The first issue of each field the form shows; the form never sends `takenAt`. */
function invalidOutcome(error: ValidationError<keyof PhotoPatch>): PhotoSaveOutcome {
  return {
    kind: 'invalid',
    noteIssue: error.issues.find(isIssueOf('note')) ?? null,
    stageIssue: error.issues.find(isIssueOf('stage')) ?? null,
  };
}

function isIssueOf<F extends keyof PhotoPatch>(field: F) {
  return (issue: ValidationIssue<keyof PhotoPatch>): issue is ValidationIssue<F> =>
    issue.field === field;
}
