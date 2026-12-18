import { refuseNonStringId } from '../store/entity-writes';
import {
  countCascade,
  moveToTrash,
  refuseNonCascadeRoot,
  type CascadeCounts,
  type CascadeRootEntity,
} from '../store/trash-cascade';
import { restoreGroup, type RestoreOutcome } from '../store/trash-restore';
import { writeTransaction } from '../store/transaction';
import type { EntityId } from '../sync';
import type { RepositoryContext } from './context';

/** Deleting and restoring rows of one cascade root table, by `id` (#162). */
export interface TrashEntryPoints {
  countCascade(id: EntityId): CascadeCounts;
  moveToTrash(id: EntityId): CascadeCounts;
  restore(id: EntityId): RestoreOutcome;
}

/**
 * The entry points of an entity repository into the one cascade and restore engine of #1
 * (`trash-cascade.ts`, `trash-restore.ts`), for rows of `entity`. Each refuses an `id` that is no
 * string before any SQL (`invalidId`); `moveToTrash` and `restore` run in one write transaction.
 */
export function trashEntryPoints(
  context: RepositoryContext,
  entity: CascadeRootEntity,
): TrashEntryPoints {
  return {
    countCascade(id) {
      return countCascade(context.db, { entity, id });
    },

    moveToTrash(id) {
      const root = { entity, id };
      refuseNonCascadeRoot(root);
      return writeTransaction(context, (writer) => moveToTrash(writer, root));
    },

    restore(id) {
      refuseNonStringId(entity, 'id', id);
      return writeTransaction(context, (writer) => restoreGroup(writer, { entity, id }));
    },
  };
}
