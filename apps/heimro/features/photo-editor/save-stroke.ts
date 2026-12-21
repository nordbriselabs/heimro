/**
 * Saving a finished stroke of the photo editor (#220) and "Neu laden" after an uncertain save.
 * Pure over the repositories, so the screen only shows the outcome. Each stroke is one
 * `annotation.create`, which writes the marking with its `change_log` entry in one transaction,
 * or nothing: a failed save never touches the markings stored before it.
 */
import type { Annotation, EntityId } from '@nordbrise/home-core';

import type { Repositories } from '../../services/data-access/guarded-repositories';
import type { FailedSave } from '../ui/save-lock';
import { strokeInput, type Stroke } from './stroke-drawing';

/** One try of saving a stroke. */
export interface StrokeRequest {
  /**
   * The marking's ID (UUID v7, ADR-0007), created when the stroke is finished and kept for every
   * retry, so a try that landed although it reported an error is answered with `entity-exists`
   * instead of storing the stroke twice.
   */
  readonly strokeId: EntityId;
  readonly photoId: EntityId;
  readonly stroke: Stroke;
}

/** The outcome of one save. */
export type StrokeSaveOutcome =
  | { readonly kind: 'saved'; readonly annotation: Annotation }
  /** A repository threw, or refused a field; see `repositoryErrorKeys`. */
  | FailedSave;

/**
 * `home-core` refused a field of the stroke. The user types none of them (shape, utility and
 * points come from the editor's own rules), so it is a programming error; the editor shows the
 * general message.
 */
export class StrokeInputRejectedError extends Error {
  override readonly name = 'StrokeInputRejectedError';
  readonly code = 'strokeInputRejected';

  constructor() {
    super('home-core refused a value of the new marking that the editor built');
  }
}

/** Stores the stroke of `request`. Never throws: a thrown error comes back as `failed`. */
export function saveStroke(
  repositories: Pick<Repositories, 'annotation'>,
  request: StrokeRequest,
): StrokeSaveOutcome {
  try {
    const result = repositories.annotation.create(
      request.strokeId,
      strokeInput(request.photoId, request.stroke),
    );
    if (result.ok) return { kind: 'saved', annotation: result.value };
    return { kind: 'failed', error: new StrokeInputRejectedError() };
  } catch (error: unknown) {
    return { kind: 'failed', error };
  }
}

/**
 * What "Neu laden" found: the stroke is stored (`saved`, also as a broken row: saving again could
 * only answer "Bereits gespeichert"), it is not (`not-saved`, so the same ID is saved again), the
 * Photo is gone (`photo-gone`), or the read failed.
 */
export type StrokeRecheck =
  | { readonly kind: 'saved' }
  | { readonly kind: 'not-saved' }
  | { readonly kind: 'photo-gone' }
  | FailedSave;

/** Reads whether the stroke of `request` is stored. Never throws. */
export function recheckStroke(
  repositories: Pick<Repositories, 'photo' | 'annotation'>,
  request: Pick<StrokeRequest, 'strokeId' | 'photoId'>,
): StrokeRecheck {
  try {
    if (repositories.photo.findById(request.photoId) === null) return { kind: 'photo-gone' };
    const stored = repositories.annotation
      .listByPhoto(request.photoId)
      .some((entry) =>
        entry.status === 'valid'
          ? entry.annotation.id === request.strokeId
          : entry.id === request.strokeId,
      );
    return stored ? { kind: 'saved' } : { kind: 'not-saved' };
  } catch (error: unknown) {
    return { kind: 'failed', error };
  }
}
