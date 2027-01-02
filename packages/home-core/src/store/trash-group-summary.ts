/**
 * What the trash screen shows of one trash group before "Endgültig löschen" (ADR-0026, points 1
 * and 3; #165): the root's `deleted_at`, from which the app shows "frühestens am …", and how many
 * rows of each table the group holds, from which the confirmation names the photos and documents
 * that would be deleted for good. It reads the group exactly as `purgeGroup` and the restore do
 * (`readGroup`, anchored by the marker), so the numbers are the rows a purge started now would
 * delete.
 *
 * It reads outside a write transaction, each select through `readRows`, and writes nothing; a
 * write in between can change the numbers, as for `countCascade`.
 */
import type { MigratedDatabase } from '../database/types';
import { readRows } from '../repositories/reads';
import { SYNCED_ENTITIES, type Timestamp } from '../sync';
import { refuseNonStringId } from './entity-writes';
import { countLabelPhotos } from './label-photos';
import { readGroup, readTrashState, type GroupReader, type PurgeGroupRoot } from './purge-group';
import { asTimestamp } from './trash-groups';
import type { CascadeCounts } from './trash-cascade';

/** One trash group as the trash screen and its dialogs read it. */
export interface TrashGroupSummary {
  readonly root: PurgeGroupRoot;
  /**
   * The root's `deleted_at` (ms UTC), or null if the stored value is no safe integer (damaged or
   * foreign data): then the screen shows no date.
   */
  readonly deletedAt: Timestamp | null;
  /** How many members each table holds, the root included; tables without members left out. */
  readonly counts: CascadeCounts;
  /**
   * How many of the photos in `counts.photo` are label photos (ADR-0062 §4): a dialog names them on
   * their own, never as photos. The purge does not compare this number.
   */
  readonly labelPhotos: number;
}

/**
 * The summary of the trash group whose root is `root`.
 *
 * @throws {DatabaseError} `entity-not-found` if `root` is no group root (missing, active, or a
 *   member of another group); `read-failed` if the driver throws.
 * @throws {EntityWriteRejectedError} (internal) `invalidId` before any SQL if `root.id` is no
 *   string.
 * @throws {Error} before any SQL if `root.entity` is no synced table.
 */
export function describeTrashGroup(db: MigratedDatabase, root: PurgeGroupRoot): TrashGroupSummary {
  if (!(SYNCED_ENTITIES as readonly string[]).includes(root.entity)) {
    throw new Error('a trash group summary named a table that is no synced entity');
  }
  refuseNonStringId(root.entity, 'id', root.id);
  const reader = readerOf(db);
  const group = readGroup(reader, root);
  const state = readTrashState(reader, root.entity, root.id);
  const counts: Partial<Record<PurgeGroupRoot['entity'], number>> = {};
  for (const [entity, ids] of group.members) counts[entity] = ids.length;
  return {
    root: { entity: root.entity, id: root.id },
    deletedAt: asTimestamp(state?.deletedAt),
    counts,
    labelPhotos: countLabelPhotos(reader, group.members.get('photo') ?? []),
  };
}

/** A `GroupReader` outside a transaction: each select through `readRows` (`read-failed`). */
function readerOf(db: MigratedDatabase): GroupReader {
  return {
    run: (entity, statement) => readRows(entity, () => statement(db)),
  };
}
