/**
 * The soft-delete cascade (spec → "Deletion behavior"; ADR-0026, point 1; #1). Deleting a root row
 * moves it and everything whose most specific assignment lies below it to the trash in one write
 * transaction: every row gets `deleted_at = writer.now`, `trash_group_id = <root id>` and one
 * `delete` entry in `change_log`. An error rolls the whole cascade back.
 *
 * One engine for every root table: which rows go along follows from the reference classification
 * of ADR-0026 point 2 (`PURGE_REFERENCE_RULES`), not from a list per root. A row goes along when
 * it is active and references a row of the cascade through a `parent` reference (NOT NULL, e.g.
 * `room.floor_id`, `annotation.photo_id`, `event_photo.photo_id`) or an `assignment` (its
 * placement, e.g. `photo.room_id`, `material.wall_id`, `contact.property_id`). A `link` never
 * takes a row along (`device.contact_id`, `document.device_id`, `material.label_photo_id`,
 * `property.cover_photo_id` …): the linked item stays where it is (spec → "Edge cases"). So:
 *
 * - Property → Floors, Rooms, Walls, Photos, Devices, Documents, Events, Contacts of the Property;
 * - Floor → Rooms → Walls, Photos, Materials, Devices, Documents, Events placed in them;
 * - Wall → its Photos, Materials and Events (`wall_id`) with everything below them (#162);
 * - Photo → annotations, measurements, calibration, alignments (as base **or** overlay), event
 *   links; the Event itself stays (#162). Document → reminders, event links; the Event, Device
 *   and Contact stay (#470). Event and Material → their event links.
 * - Contact and Device → nothing: every reference to them is a `link` (#470).
 * - Annotation → its Measurements (#216); the Photo and every other Annotation stay, a copy
 *   (`source_annotation_id`, a `link`) included.
 *
 * A cascade selects only active rows, so a row already in the trash keeps its own group (ADR-0026,
 * point 1). Which tables may be a root is `CASCADE_ROOT_ENTITIES`; a new root only joins that
 * list.
 *
 * The cover photo invariant (#132): a Photo that goes to the trash while its Property stays active
 * is no longer that Property's cover; the cascade clears `property.cover_photo_id` with an `update`
 * entry in the same transaction.
 */
import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import { DatabaseError } from '../database/errors';
import type { MigratedDatabase } from '../database/types';
import { readRows } from '../repositories/reads';
import { property } from '../schema/tables';
import type { EntityId, SyncedEntity } from '../sync';
import { readActiveRow, refuseNonStringId, softDeleteEntity, updateEntity } from './entity-writes';
import { countLabelPhotos } from './label-photos';
import { PURGE_REFERENCES, PURGE_TABLE_ORDER, tableOf, type GroupReader } from './purge-group';
import type { Writer } from './transaction';

/** The tables whose rows may be the root of a cascade today (#1, #162, #216, #470). */
export const CASCADE_ROOT_ENTITIES = Object.freeze([
  'property',
  'floor',
  'room',
  'wall',
  'photo',
  'annotation',
  'contact',
  'device',
  'document',
] as const satisfies readonly SyncedEntity[]);

/** A table whose rows may be the root of a cascade. */
export type CascadeRootEntity = (typeof CASCADE_ROOT_ENTITIES)[number];

/** The row a delete action starts from. */
export interface CascadeRoot {
  readonly entity: CascadeRootEntity;
  readonly id: EntityId;
}

/**
 * How many rows of each table a cascade takes along, the root itself not counted. A table without
 * such rows is left out. The delete dialog names the counts it needs (e.g. photos, materials,
 * documents; spec → "Edge cases").
 */
export type CascadeCounts = Readonly<Partial<Record<SyncedEntity, number>>>;

/** What a delete dialog names: the counts of `countCascade` and the label photos among them. */
export interface CascadePreview {
  /** As `countCascade` returns them; `photo` includes the label photos. */
  readonly counts: CascadeCounts;
  /**
   * How many of `counts.photo` are label photos (ADR-0062 §4): the dialog names them on their own,
   * never as photos.
   */
  readonly labelPhotos: number;
}

/** The rows of a cascade by table, each table's IDs sorted. The root is included. */
type CascadeRows = ReadonlyMap<SyncedEntity, readonly EntityId[]>;

/** Runs one select of `id`s on the table of `entity`, inside or outside a transaction. */
type SelectIds = (
  entity: SyncedEntity,
  query: (db: MigratedDatabase) => readonly { readonly id: string }[],
) => readonly { readonly id: string }[];

/**
 * How many IDs one `IN (…)` list binds. Far below SQLite's limit on bound parameters (32,766 since
 * 3.32), so a large cascade never makes a statement fail.
 */
const IDS_PER_STATEMENT = 500;

/** The references a cascade follows: every `parent` and `assignment` reference, never a `link`. */
const CASCADE_REFERENCES = PURGE_REFERENCES.filter((reference) => reference.kind !== 'link');

/**
 * Refuses a root that is no cascade root before any SQL: an untyped caller could pass any table.
 *
 * @throws {Error} if `root.entity` is not in `CASCADE_ROOT_ENTITIES`. The message names no value.
 * @throws {EntityWriteRejectedError} `invalidId` if `root.id` is no string.
 */
export function refuseNonCascadeRoot(root: CascadeRoot): void {
  if (!(CASCADE_ROOT_ENTITIES as readonly string[]).includes(root.entity)) {
    throw new Error('a cascade named a table that is no cascade root');
  }
  refuseNonStringId(root.entity, 'id', root.id);
}

/**
 * The counts of what deleting `root` would take along, read outside a write transaction for the
 * delete dialog. It writes nothing. Reads are not one snapshot, so a write in between can change
 * the numbers; `moveToTrash` collects again inside its transaction.
 *
 * @throws {DatabaseError} `entity-not-found` or `entity-deleted` if `root` is missing or in the
 *   trash; `read-failed` if the driver throws.
 * @throws {Error} / {EntityWriteRejectedError} as `refuseNonCascadeRoot`.
 */
export function countCascade(db: MigratedDatabase, root: CascadeRoot): CascadeCounts {
  return countsOf(readCascade(db, root), root);
}

/**
 * `countCascade` and how many of its photos are label photos, collected once. Reads and errors as
 * `countCascade`.
 */
export function previewCascade(db: MigratedDatabase, root: CascadeRoot): CascadePreview {
  const rows = readCascade(db, root);
  const photoIds = (rows.get('photo') ?? []).filter((id) => id !== root.id);
  const reader: GroupReader = { run: (entity, query) => readRows(entity, () => query(db)) };
  return { counts: countsOf(rows, root), labelPhotos: countLabelPhotos(reader, photoIds) };
}

/** The rows of the cascade of the active `root`, read outside a write transaction. */
function readCascade(db: MigratedDatabase, root: CascadeRoot): CascadeRows {
  refuseNonCascadeRoot(root);
  const select: SelectIds = (entity, query) => readRows(entity, () => query(db));
  requireActiveRoot(db, root);
  return collectCascade(select, root);
}

/**
 * Moves `root` and its cascade to the trash, inside the caller's write transaction: every row gets
 * `deleted_at = writer.now` and `trash_group_id = root.id` through `softDeleteEntity`, root first,
 * then table by table (`PURGE_TABLE_ORDER` reversed: parents before children), each with its
 * `delete` entry. Then every active Property whose cover photo went along gets
 * `cover_photo_id = NULL` with an `update` entry.
 *
 * @returns The counts of the rows taken along, the root not counted.
 * @throws {DatabaseError} `entity-not-found` or `entity-deleted` for the root before anything is
 *   written; `write-failed` for a driver error (the transaction rolls back).
 * @throws {Error} / {EntityWriteRejectedError} as `refuseNonCascadeRoot`.
 */
export function moveToTrash(writer: Writer, root: CascadeRoot): CascadeCounts {
  refuseNonCascadeRoot(root);
  readActiveRow(writer, root.entity, root.id);
  const select: SelectIds = (entity, query) => writer.run(entity, query);
  const rows = collectCascade(select, root);
  softDeleteEntity(writer, root.entity, root.id, root.id);
  for (const entity of [...PURGE_TABLE_ORDER].reverse()) {
    for (const id of rows.get(entity) ?? []) {
      if (entity === root.entity && id === root.id) continue;
      softDeleteEntity(writer, entity, id, root.id);
    }
  }
  clearTrashedCoverPhotos(writer, rows.get('photo') ?? []);
  return countsOf(rows, root);
}

/** Throws `entity-not-found` or `entity-deleted` unless `root` is an active row. */
function requireActiveRoot(db: MigratedDatabase, root: CascadeRoot): void {
  const view = tableOf(root.entity);
  const [row] = readRows(root.entity, () =>
    db.select({ deletedAt: view.deletedAt }).from(view.table).where(eq(view.id, root.id)).all(),
  );
  if (row === undefined) {
    throw new DatabaseError({ code: 'entity-not-found', entity: root.entity, id: root.id });
  }
  if (row.deletedAt !== null) {
    throw new DatabaseError({ code: 'entity-deleted', entity: root.entity, id: root.id });
  }
}

/**
 * Every row the cascade of `root` takes, the root included: starting from the root, each round
 * selects the active rows that reference a row of the last round through a cascade reference, until
 * a round finds none. A row is taken once, so damaged data with a cycle still ends.
 */
function collectCascade(select: SelectIds, root: CascadeRoot): CascadeRows {
  const taken = new Map<SyncedEntity, Set<EntityId>>([[root.entity, new Set([root.id])]]);
  let frontier = new Map<SyncedEntity, EntityId[]>([[root.entity, [root.id]]]);
  while (frontier.size > 0) {
    const next = new Map<SyncedEntity, EntityId[]>();
    for (const reference of CASCADE_REFERENCES) {
      const targets = frontier.get(reference.target);
      if (targets === undefined) continue;
      const seen = taken.get(reference.entity) ?? new Set<EntityId>();
      taken.set(reference.entity, seen);
      const found = next.get(reference.entity) ?? [];
      for (const id of selectReferencing(select, reference.entity, reference.column, targets)) {
        if (seen.has(id)) continue;
        seen.add(id);
        found.push(id);
      }
      if (found.length > 0) next.set(reference.entity, found);
    }
    frontier = next;
  }
  return new Map(
    [...taken]
      .filter(([, ids]) => ids.size > 0)
      .map(([entity, ids]) => [entity, [...ids].sort()] as const),
  );
}

/** The IDs of the active rows of `entity` whose `column` names one of `targets`. */
function selectReferencing(
  select: SelectIds,
  entity: SyncedEntity,
  column: string,
  targets: readonly EntityId[],
): EntityId[] {
  const view = tableOf(entity);
  const referencing = view.byName.get(column);
  // Unreachable: `PURGE_REFERENCES` holds only columns of the Drizzle schema.
  if (referencing === undefined) throw new Error('a cascade reference names no column');
  const ids: EntityId[] = [];
  for (let start = 0; start < targets.length; start += IDS_PER_STATEMENT) {
    const slice = targets.slice(start, start + IDS_PER_STATEMENT);
    const rows = select(
      entity,
      (db) =>
        db
          .select({ id: view.id })
          .from(view.table)
          .where(and(isNull(view.deletedAt), inArray(referencing, slice)))
          .orderBy(asc(view.id))
          .all() as { id: string }[],
    );
    ids.push(...rows.map((row) => row.id));
  }
  return ids;
}

/** Clears the cover photo of every active Property whose cover is one of `photoIds`. */
function clearTrashedCoverPhotos(writer: Writer, photoIds: readonly EntityId[]): void {
  for (let start = 0; start < photoIds.length; start += IDS_PER_STATEMENT) {
    const slice = photoIds.slice(start, start + IDS_PER_STATEMENT);
    const covered = writer.run('property', (db) =>
      db
        .select({ id: property.id })
        .from(property)
        .where(and(isNull(property.deletedAt), inArray(property.coverPhotoId, slice)))
        .orderBy(asc(property.id))
        .all(),
    );
    for (const { id } of covered) updateEntity(writer, 'property', id, { coverPhotoId: null });
  }
}

/** The counts per table of `rows` without the root. */
function countsOf(rows: CascadeRows, root: CascadeRoot): CascadeCounts {
  const counts: Partial<Record<SyncedEntity, number>> = {};
  for (const [entity, ids] of rows) {
    const count = entity === root.entity ? ids.filter((id) => id !== root.id).length : ids.length;
    if (count > 0) counts[entity] = count;
  }
  return counts;
}
