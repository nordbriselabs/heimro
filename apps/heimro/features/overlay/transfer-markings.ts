/**
 * Transferring the markings of the overlay photo to the base photo (spec F7, #257) and "Neu laden"
 * after an uncertain transfer. Pure over the repositories, so the screen only shows the outcome.
 * One `photoAlignment.transferAnnotations` copies every marking with its measurements in one
 * transaction (ADR-0043 §7), or writes nothing.
 *
 * A marking whose copy is still on the base photo is never copied again, so transferring twice
 * doubles nothing. A copy the user moved to the trash would come back, though: after an uncertain
 * commit the app therefore first reads whether the transfer landed, by the IDs it gave the copies.
 */
import type {
  AnnotationTransfer,
  AnnotationTransferError,
  EntityId,
  PhotoAlignment,
} from '@nordbrise/home-core';

import type { ReadyDataAccess } from '../../services/data-access/data-access';
import type { Repositories } from '../../services/data-access/guarded-repositories';
import type { FailedSave, NotSaved } from '../ui/save-lock';

/** The outcome of one transfer. */
export type TransferOutcome =
  /** Stored; `transfer` says what was copied and what was left out. */
  | { readonly kind: 'transferred'; readonly transfer: AnnotationTransfer }
  /** home-core refused the two photos; nothing was written. */
  | { readonly kind: 'refused'; readonly reason: AnnotationTransferError['kind'] }
  /** A repository threw; see `repositoryErrorKeys`. */
  | FailedSave;

/** One try of a transfer. */
export interface TransferAttempt {
  readonly outcome: TransferOutcome;
  /** Every ID given to a copied marking or measurement, for `recheckTransfer`. */
  readonly givenIds: readonly EntityId[];
}

/** Transfers the markings along the alignment `id`. Never throws: an error comes as `failed`. */
export function transferMarkings(
  { repositories, newId }: Pick<ReadyDataAccess, 'repositories' | 'newId'>,
  id: EntityId,
): TransferAttempt {
  const givenIds: EntityId[] = [];
  const recordedId = (): EntityId => {
    const given = newId();
    givenIds.push(given);
    return given;
  };
  try {
    const result = repositories.photoAlignment.transferAnnotations(id, recordedId);
    const outcome: TransferOutcome = result.ok
      ? { kind: 'transferred', transfer: result.value }
      : { kind: 'refused', reason: result.error.kind };
    return { outcome, givenIds };
  } catch (error: unknown) {
    return { outcome: { kind: 'failed', error }, givenIds };
  }
}

/**
 * What "Neu laden" found: the base photo holds a marking of the uncertain try (`landed`, and then
 * all of them, as they share one transaction), it holds none (`not-saved`), or the read failed.
 */
export type TransferRecheck = { readonly kind: 'landed' } | NotSaved | FailedSave;

/** Reads whether the try that gave out `givenIds` landed. Never throws. */
export function recheckTransfer(
  repositories: Pick<Repositories, 'annotation'>,
  { basePhotoId }: Pick<PhotoAlignment, 'basePhotoId'>,
  givenIds: readonly EntityId[],
): TransferRecheck {
  try {
    const given = new Set(givenIds);
    const landed = repositories.annotation
      .listByPhoto(basePhotoId)
      .some((entry) => given.has(entry.status === 'valid' ? entry.annotation.id : entry.id));
    return { kind: landed ? 'landed' : 'not-saved' };
  } catch (error: unknown) {
    return { kind: 'failed', error };
  }
}
