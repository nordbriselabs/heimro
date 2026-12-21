/**
 * Saving a moved marking of the photo editor (#222): its new points through the change
 * repository (`annotation.update`, #215), which writes them with their `change_log` entry in one
 * transaction, or nothing. Pure over the repositories, so the screen only shows the outcome.
 *
 * A retry stores the same points again: an update that changes no value writes nothing, so a try
 * that landed although it reported an error is never stored twice and needs no read first.
 */
import type { Annotation, EntityId, NormalizedPoint } from '@nordbrise/home-core';

import type { Repositories } from '../../services/data-access/guarded-repositories';
import type { FailedSave } from '../ui/save-lock';

/** One move to save: the marking and all its points at their new place. */
export interface MoveRequest {
  readonly markingId: EntityId;
  readonly points: readonly NormalizedPoint[];
}

/** The outcome of one save. */
export type MoveSaveOutcome =
  | { readonly kind: 'saved'; readonly annotation: Annotation }
  /** A repository threw, or refused the points; see `repositoryErrorKeys`. */
  | FailedSave;

/**
 * `home-core` refused the moved points. The editor builds them from stored points of the same
 * kind and keeps them on the photo, so it is a programming error; the editor shows the general
 * message.
 */
export class MoveInputRejectedError extends Error {
  override readonly name = 'MoveInputRejectedError';
  readonly code = 'moveInputRejected';

  constructor() {
    super('home-core refused the points of a moved marking that the editor built');
  }
}

/**
 * `markings` with the marking of `move` at its moved points: while it is dragged, and while its
 * save waits. `markings` itself for no move.
 */
export function withMovedPoints(
  markings: readonly Annotation[],
  move: MoveRequest | null,
): readonly Annotation[] {
  if (move === null) return markings;
  return markings.map((marking) =>
    marking.id === move.markingId ? { ...marking, points: move.points } : marking,
  );
}

/** Stores the points of `request`. Never throws: a thrown error comes back as `failed`. */
export function saveMove(
  repositories: Pick<Repositories, 'annotation'>,
  request: MoveRequest,
): MoveSaveOutcome {
  try {
    const result = repositories.annotation.update(request.markingId, { points: request.points });
    if (result.ok) return { kind: 'saved', annotation: result.value };
    return { kind: 'failed', error: new MoveInputRejectedError() };
  } catch (error: unknown) {
    return { kind: 'failed', error };
  }
}
