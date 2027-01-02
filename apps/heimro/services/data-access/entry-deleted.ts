/**
 * What "Neu laden" of a form finds if the entry it saves is deleted by then (#750). The save before
 * may have landed first, and nobody can compare the input with an entry in the trash, so the form
 * says neither that the input is saved nor that it is not.
 */
import { DatabaseError, type EntityId } from '@nordbrise/home-core';

import type { Repositories } from './guarded-repositories';

/**
 * The entry a form saves is deleted: in the trash, or for good. Not thrown by a repository; the
 * recheck of a form hands it over, and `repositoryErrorKeys` maps it to its message.
 */
export class EntryDeletedError extends Error {
  override readonly name = 'EntryDeletedError';
  readonly code = 'entryDeleted';

  constructor() {
    super('the entry of this form is deleted; whether the last save landed is unknown');
  }
}

/** What a new entry belongs to. */
export type ParentEntity = 'property' | 'floor' | 'room';

/**
 * What the new entry of a form belongs to is deleted, and the entry is not there (#760): it was
 * never stored, or it landed and went to the trash with its parent. Handed over by the recheck of a
 * form like `EntryDeletedError`, so the form keeps the input.
 */
export class ParentDeletedError extends Error {
  override readonly name = 'ParentDeletedError';
  readonly code = 'parentDeleted';

  constructor(readonly parent: ParentEntity) {
    super('what the new entry of this form belongs to is deleted');
  }
}

/**
 * Whether `id`, which `findById` does not find, is in the trash; false if it was never stored or is
 * deleted for good. `findById` cannot tell them apart, the preview of a delete can. Throws what a
 * failed read throws.
 */
export function isInTrash(
  repository: Pick<Repositories['contact' | 'device'], 'countCascade'>,
  id: EntityId,
): boolean {
  try {
    repository.countCascade(id);
    return false;
  } catch (error: unknown) {
    const code = error instanceof DatabaseError ? error.detail.code : null;
    if (code === 'entity-deleted') return true;
    if (code === 'entity-not-found') return false;
    throw error;
  }
}
