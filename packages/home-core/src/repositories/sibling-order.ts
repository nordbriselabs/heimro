/**
 * The rule of a reorder (Floor and Room, `sort_order`): the caller names every active child of
 * one parent exactly once, in the new order, and the repository stores each child's index in
 * that list as its `sort_order` (0, 1, 2 …). The spec leaves the mechanism open; this one is
 * deterministic, its result does not depend on the old values (gaps or ties written before are
 * simply replaced), and every value it stores is a small integer ≥ 0, within the range
 * `sort_order` has always had (spec → "Field types and conventions").
 *
 * The steps here run on the caller's Writer, inside its write transaction, so a repository can
 * put them together with its chain check (`./chain.ts`) in one transaction. They check no parent:
 * the caller checks the chain first.
 */
import { desc, eq } from 'drizzle-orm';
import { DatabaseError } from '../database/errors';
import type { Floor } from '../entities/floor';
import type { Room } from '../entities/room';
import { floor, room } from '../schema/tables';
import { refuseNonStringId, updateEntity } from '../store/entity-writes';
import type { Writer } from '../store/transaction';
import type { EntityId } from '../sync';
import { whereActive } from './reads';

/** The entities with a `sort_order` among the active children of one parent. */
export type OrderedEntity = 'floor' | 'room';

/** Each ordered entity's table, and its column that names the parent. */
const ORDERED_TABLES = {
  floor: { table: floor, parentId: floor.propertyId },
  room: { table: room, parentId: room.floorId },
} as const satisfies Record<OrderedEntity, unknown>;

/** The active children of one parent. */
export interface ChildrenOf<E extends OrderedEntity = OrderedEntity> {
  /** The table of the children: `floor` below a Property, `room` below a Floor. */
  readonly entity: E;
  /** The parent's ID; the caller has checked its chain. */
  readonly parentId: EntityId;
}

/** A new order of the active children of one parent. */
export interface ChildOrder<E extends OrderedEntity = OrderedEntity> extends ChildrenOf<E> {
  /** Every active child exactly once, in the new order. */
  readonly orderedIds: readonly EntityId[];
}

/**
 * True if `orderedIds` holds every ID of `activeIds` exactly once and no other. A list the app
 * showed before a child was added or trashed is no such list, so a reorder never drops a child or
 * lifts one from the trash.
 */
export function isPermutationOf(
  orderedIds: readonly EntityId[],
  activeIds: readonly EntityId[],
): boolean {
  if (orderedIds.length !== activeIds.length) return false;
  const named = new Set(orderedIds);
  return named.size === orderedIds.length && activeIds.every((id) => named.has(id));
}

/**
 * The `sort_order` that puts a new child after the active children of the parent: one more than
 * the highest, 0 if there is none. Children in the trash do not count. Capped at
 * `Number.MAX_SAFE_INTEGER`, so the stored value stays a safe integer (ADR-0012 R6); the new child
 * then ties with the last one, and lists after it only if the clock has moved forward since (ties
 * list by `created_at`, then `id`).
 *
 * @throws {EntityWriteRejectedError} `invalidId` naming `entity` and the parent column, before any
 *   SQL, if `parentId` is no string (see `refuseNonStringId`).
 * @throws {DatabaseError} `write-failed` for a driver error, as every read in a write transaction.
 */
export function appendedSortOrder(writer: Writer, { entity, parentId }: ChildrenOf): number {
  const { table, parentId: parentColumn } = ORDERED_TABLES[entity];
  refuseNonStringId(entity, parentColumn.name, parentId);
  const [last] = writer.run(entity, (db) =>
    db
      .select({ sortOrder: table.sortOrder })
      .from(table)
      .where(whereActive(table, eq(parentColumn, parentId)))
      .orderBy(desc(table.sortOrder))
      .limit(1)
      .all(),
  );
  if (last === undefined) return 0;
  return Math.min(last.sortOrder + 1, Number.MAX_SAFE_INTEGER);
}

/**
 * Puts the active children of one parent in the order of `orderedIds`: the child at index `i`
 * gets `sort_order` `i` through `updateEntity`, so each child whose value changes gets an `update`
 * entry (`["sort_order"]`) and the others are not written. Children in the trash keep theirs.
 *
 * One signature per entity, so each caller gets its own row type back without a cast: a generic
 * `E` would not let the compiler check the `sortOrder` patch against the table of `E`.
 *
 * @returns The children in their new order, as stored.
 * @throws {EntityWriteRejectedError} `invalidId` naming `entity` and the parent column, before any
 *   SQL, if `parentId` is no string (see `refuseNonStringId`).
 * @throws {DatabaseError} `order-mismatch` naming `entity` if `orderedIds` leaves an active child
 *   out, names another ID or one twice; nothing is written and the Writer stays usable.
 *   `write-failed` for a driver error, after which `writeTransaction` rolls back every child.
 */
export function reorderChildren(writer: Writer, order: ChildOrder<'floor'>): readonly Floor[];
export function reorderChildren(writer: Writer, order: ChildOrder<'room'>): readonly Room[];
export function reorderChildren(
  writer: Writer,
  { entity, parentId, orderedIds }: ChildOrder,
): readonly (Floor | Room)[] {
  if (!isPermutationOf(orderedIds, activeChildIds(writer, { entity, parentId }))) {
    throw new DatabaseError({ code: 'order-mismatch', entity });
  }
  return orderedIds.map((id, sortOrder) => updateEntity(writer, entity, id, { sortOrder }).row);
}

/** The IDs of the active children of the parent, read in the caller's transaction. */
function activeChildIds(writer: Writer, { entity, parentId }: ChildrenOf): readonly EntityId[] {
  const { table, parentId: parentColumn } = ORDERED_TABLES[entity];
  refuseNonStringId(entity, parentColumn.name, parentId);
  const rows = writer.run(entity, (db) =>
    db
      .select({ id: table.id })
      .from(table)
      .where(whereActive(table, eq(parentColumn, parentId)))
      .all(),
  );
  return rows.map((row) => row.id);
}
