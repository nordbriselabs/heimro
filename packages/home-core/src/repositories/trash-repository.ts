import { refuseNonStringId } from '../store/entity-writes';
import type { PurgeGroupRoot } from '../store/purge-group';
import {
  countCascade,
  moveToTrash,
  previewCascade,
  refuseNonCascadeRoot,
  type CascadeCounts,
  type CascadePreview,
  type CascadeRoot,
} from '../store/trash-cascade';
import { listTrashGroupsForScreen, type TrashGroupListItem } from '../store/trash-group-list';
import { describeTrashGroup, type TrashGroupSummary } from '../store/trash-group-summary';
import { restoreGroup, type RestoreOutcome } from '../store/trash-restore';
import { writeTransaction } from '../store/transaction';
import { SYNCED_ENTITIES } from '../sync';
import type { RepositoryContext } from './context';

/** The root of a trash group: its table and `id` (ADR-0026, point 1). */
export type TrashGroupRoot = PurgeGroupRoot;

/**
 * Moves rows to the trash with their cascade and brings trash groups back (spec → "Deletion
 * behavior"; ADR-0026, points 1 and 6; #1). A delete action has one root row; the root and every
 * row its cascade takes along share one `deleted_at` and the marker `trash_group_id` = the root's
 * `id`, so a restore brings back exactly that group – never rows selected by `deleted_at`.
 *
 * Purging (deleting for good) is not part of it: it needs the data lock (ADR-0026, point 3).
 */
export interface TrashRepository {
  /**
   * What deleting `root` would take along, for the delete dialog (spec → "Edge cases": the number
   * of affected photos, materials, documents): the count per table, the root not counted, tables
   * without rows left out. Reads only; a write in between can change the numbers.
   *
   * @throws {DatabaseError} `entity-not-found` or `entity-deleted` if `root` is missing or in the
   *   trash; `read-failed` if the driver throws.
   * @throws {EntityWriteRejectedError} `invalidId` before any SQL if `root.id` is no string.
   * @throws {Error} before any SQL if `root.entity` is no cascade root (a programmer error).
   */
  countCascade(root: CascadeRoot): CascadeCounts;

  /**
   * `countCascade` with the number of label photos among the photos (ADR-0062 §4), for a dialog
   * that names them on their own: "Fotos" are `counts.photo` without `labelPhotos`. Reads only.
   *
   * @throws {DatabaseError} / {EntityWriteRejectedError} / {Error} as `countCascade`.
   */
  previewCascade(root: CascadeRoot): CascadePreview;

  /**
   * Moves `root` and its cascade to the trash in one write transaction: every row with
   * `deleted_at` = the transaction's time, `trash_group_id` = `root.id` and one `delete` entry; an
   * active Property whose cover photo went along gets `cover_photo_id` NULL with an `update`
   * entry. An error rolls everything back.
   *
   * @returns The counts of the rows taken along, as `countCascade` reports them.
   * @throws {DatabaseError} `entity-not-found` or `entity-deleted` if `root` is missing or already
   *   in the trash; nothing is written. `write-failed` or `rollback-failed` from the transaction.
   * @throws {EntityWriteRejectedError} / {Error} as `countCascade`.
   */
  moveToTrash(root: CascadeRoot): CascadeCounts;

  /**
   * Restores the trash group whose root is `root`, in one write transaction (ADR-0026, point 6):
   * its members come back with an `update` entry each; an assignment to a Room, Wall or (for a
   * Contact) Property that lies in another trash group is cleared and returned; a link row whose
   * other parent lies in another trash group stays in the trash and moves to that group.
   *
   * @throws {DatabaseError} `entity-not-found` if `root` is no group root (missing, active, or a
   *   member of another group); `restore-blocked` (see its detail). Both with nothing written.
   *   `write-failed` or `rollback-failed` from the transaction.
   * @throws {EntityWriteRejectedError} `invalidId` before any SQL if `root.id` is no string.
   * @throws {Error} before any SQL if `root.entity` is no synced table (a programmer error).
   */
  restore(root: TrashGroupRoot): RestoreOutcome;

  /**
   * The trash group whose root is `root`, as the trash screen shows it (#165): the root's
   * `deleted_at` (for "frühestens am …") and how many rows of each table the group holds, the
   * root included (for the confirmation of "Endgültig löschen"). Reads only, outside a
   * transaction; a write in between can change the numbers.
   *
   * Deleting the group for good is not part of the repository: it needs the data lock
   * (`purgeTrashGroup`).
   *
   * @throws {DatabaseError} `entity-not-found` if `root` is no group root (missing, active, or a
   *   member of another group); `read-failed` if the driver throws.
   * @throws {EntityWriteRejectedError} `invalidId` before any SQL if `root.id` is no string.
   * @throws {Error} before any SQL if `root.entity` is no synced table (a programmer error).
   */
  describeGroup(root: TrashGroupRoot): TrashGroupSummary;

  /**
   * Every trash group, as the trash screen lists them (#186): newest first by the root's
   * `deleted_at`, groups whose `deleted_at` is not readable last. Each item is the group's
   * `describeGroup` summary plus a label: the name of a Property, Floor, Room, Wall, Device or
   * Contact root, the title of a Document root, the stage and `taken_at` of a Photo root, none for
   * other tables. Groups are found as the purge and the restore find them (anchored by
   * `trash_group_id`). Reads only, outside a transaction.
   *
   * @throws {DatabaseError} `read-failed` if the driver throws; `unknown-enum-value` for a Photo
   *   root whose stored `stage` this version does not know (ADR-0011, point 10).
   */
  listGroups(): TrashGroupListItem[];
}

/** Facade: the cascade and the restore over the write path of #47. */
export function createTrashRepository(context: RepositoryContext): TrashRepository {
  return {
    countCascade(root) {
      return countCascade(context.db, root);
    },

    previewCascade(root) {
      return previewCascade(context.db, root);
    },

    moveToTrash(root) {
      refuseNonCascadeRoot(root);
      return writeTransaction(context, (writer) => moveToTrash(writer, root));
    },

    restore(root) {
      if (!(SYNCED_ENTITIES as readonly string[]).includes(root.entity)) {
        throw new Error('a restore named a table that is no synced entity');
      }
      refuseNonStringId(root.entity, 'id', root.id);
      return writeTransaction(context, (writer) => restoreGroup(writer, root));
    },

    describeGroup(root) {
      return describeTrashGroup(context.db, root);
    },

    listGroups() {
      return listTrashGroupsForScreen(context.db);
    },
  };
}

// Re-exported for the public API (`./index.ts`).
export type {
  CascadeCounts,
  CascadePreview,
  CascadeRoot,
  CascadeRootEntity,
} from '../store/trash-cascade';
export type { ClearedAssignment, RestoreOutcome } from '../store/trash-restore';
export type { TrashGroupSummary } from '../store/trash-group-summary';
export type { TrashGroupLabel, TrashGroupListItem } from '../store/trash-group-list';
