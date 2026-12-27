/**
 * The list of trash groups for the trash screen (ADR-0026, points 1 and 6; #186): every group with
 * what one row of the screen shows. It finds the groups with `listTrashGroups`, the reading the
 * purge and the restore apply (anchored by the marker `trash_group_id`, never by `deleted_at`),
 * and reads each one with `describeTrashGroup`, so the counts are the ones the confirmation of
 * "Endgültig löschen" shows.
 *
 * It reads outside a write transaction, each select through `readRows`, and writes nothing; a
 * write in between can change the list.
 */
import { eq } from 'drizzle-orm';
import { DatabaseError } from '../database/errors';
import type { MigratedDatabase } from '../database/types';
import { PHOTO_STAGES, type PhotoStage } from '../entities/photo';
import { readRows } from '../repositories/reads';
import { contact, device, document } from '../schema/records';
import { floor, photo, property, room, wall } from '../schema/tables';
import type { Timestamp } from '../sync';
import { readEnumValue } from './enum-value';
import { tableOf, type PurgeGroupRoot } from './purge-group';
import { describeTrashGroup, type TrashGroupSummary } from './trash-group-summary';
import { asTimestamp, listTrashGroups, type TrashGroup } from './trash-groups';

/**
 * What the screen names a group by, from its root row:
 * - `name`: the name of a Property, Floor, Room, Wall, Device or Contact (its `name`, not its
 *   company), or the title of a Document; null if the stored value is no string (damaged or
 *   foreign data).
 * - `photo`: a Photo's stage and `taken_at` (null if that is no safe integer).
 * - `none`: any other table; the screen names the table only (`root.entity`).
 */
export type TrashGroupLabel =
  | { readonly kind: 'name'; readonly name: string | null }
  | { readonly kind: 'photo'; readonly stage: PhotoStage; readonly takenAt: Timestamp | null }
  | { readonly kind: 'none' };

/** One row of the trash screen: the group's summary and its label. */
export interface TrashGroupListItem extends TrashGroupSummary {
  readonly label: TrashGroupLabel;
}

/** The column the screen names a root by, for every table whose rows have a name or title. */
const NAME_COLUMNS = {
  property: property.name,
  floor: floor.name,
  room: room.name,
  wall: wall.name,
  device: device.name,
  contact: contact.name,
  document: document.title,
} as const;

type NamedEntity = keyof typeof NAME_COLUMNS;

const isNamedEntity = (entity: string): entity is NamedEntity =>
  Object.hasOwn(NAME_COLUMNS, entity);

/**
 * Every trash group of the database, newest first: by the root's `deleted_at` descending, groups
 * whose `deleted_at` is not readable last (as `listTrashGroups` places them), ties by the root's
 * `id` and table.
 *
 * @throws {DatabaseError} `read-failed` naming the table whose read failed;
 *   `unknown-enum-value` for a Photo root whose stored `stage` this version does not know
 *   (ADR-0011, point 10); `entity-not-found` if a group vanished between the reads.
 */
export function listTrashGroupsForScreen(db: MigratedDatabase): TrashGroupListItem[] {
  return listTrashGroups(db)
    .sort(compareNewestFirst)
    .map((group) => ({
      ...describeTrashGroup(db, group),
      label: readTrashGroupLabel(db, group),
    }));
}

/**
 * The label of the group whose root is `root`. `root` comes from `listTrashGroups`, so its table
 * is a synced one and its `id` a string.
 *
 * @throws {DatabaseError} `entity-not-found` if the root row is missing; `read-failed`;
 *   `unknown-enum-value` for a Photo's `stage`, checked after `readRows`.
 */
export function readTrashGroupLabel(db: MigratedDatabase, root: PurgeGroupRoot): TrashGroupLabel {
  const { entity, id } = root;
  if (isNamedEntity(entity)) {
    const view = tableOf(entity);
    const [row] = readRows(entity, () =>
      db.select({ name: NAME_COLUMNS[entity] }).from(view.table).where(eq(view.id, id)).all(),
    );
    if (row === undefined) throw notFound(root);
    const name: unknown = row.name;
    return { kind: 'name', name: typeof name === 'string' ? name : null };
  }
  if (entity === 'photo') {
    const [row] = readRows(entity, () =>
      db
        .select({ stage: photo.stage, takenAt: photo.takenAt })
        .from(photo)
        .where(eq(photo.id, id))
        .all(),
    );
    if (row === undefined) throw notFound(root);
    const stage = readEnumValue({
      table: 'photo',
      id,
      column: photo.stage.name,
      value: row.stage,
      values: PHOTO_STAGES,
    });
    return { kind: 'photo', stage, takenAt: asTimestamp(row.takenAt) };
  }
  return { kind: 'none' };
}

function notFound(root: PurgeGroupRoot): DatabaseError {
  return new DatabaseError({ code: 'entity-not-found', entity: root.entity, id: root.id });
}

/** Newest first: `deleted_at` descending (null last), then `id`, then the table. */
function compareNewestFirst(a: TrashGroup, b: TrashGroup): number {
  return (
    compareDeletedAtDescending(a.deletedAt, b.deletedAt) ||
    compareText(a.id, b.id) ||
    compareText(a.entity, b.entity)
  );
}

function compareDeletedAtDescending(a: Timestamp | null, b: Timestamp | null): number {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return b - a;
}

/** By UTF-16 code units: no locale. */
function compareText(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}
