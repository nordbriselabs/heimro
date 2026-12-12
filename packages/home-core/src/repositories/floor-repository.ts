import { asc, eq } from 'drizzle-orm';
import {
  checkFloorPatch,
  checkNewFloorInput,
  type Floor,
  type FloorPatch,
  type NewFloorInput,
} from '../entities/floor';
import type { Result, ValidationError } from '../entities/validation';
import { floor } from '../schema/tables';
import { insertEntity, refuseNonStringId, updateEntity } from '../store/entity-writes';
import { writeTransaction } from '../store/transaction';
import type { EntityId } from '../sync';
import { requireActiveProperty } from './chain';
import type { RepositoryContext } from './context';
import { entityColumns, readRows, whereActive } from './reads';
import { appendedSortOrder, reorderChildren } from './sibling-order';

/**
 * Stores and reads the Floors of a Property (spec F1). Every read sees active rows only; a Floor
 * in the trash counts as not there. A write below a Property checks first that the Property is
 * there and not in the trash. Deleting and restoring come with the soft-delete cascade (#55).
 */
export interface FloorRepository {
  /**
   * Checks `input` with the rules of `createFloor` and stores the Floor under `id`, with its
   * `change_log` entry, in one transaction.
   *
   * `id` is a lowercase UUID v7 (ADR-0007) from the caller's `IdGenerator`, created before the
   * first try; a retry after a failed write passes the same one. Any other `id` is a programmer
   * error: inside the transaction, after the Property check, `insertEntity` refuses it
   * (`invalidId`) before its own statements; the transaction rolls back and nothing is written.
   *
   * `sortOrder` left out puts the Floor after the active Floors of the Property: one more than
   * the highest `sort_order` among them, 0 if there is none, read in the same transaction (Floors
   * in the trash do not count). At `Number.MAX_SAFE_INTEGER` it takes that value again and ties
   * with the last Floor; it lists after that one only if the clock has moved forward since. A
   * given `sortOrder` is stored as given; Floors with an equal one are listed oldest first.
   *
   * @returns The stored Floor, or every invalid field; then nothing is written.
   * @throws {DatabaseError} `entity-not-found` or `entity-deleted` naming the `property` if the
   *   Property is missing or in the trash; nothing is written. `entity-exists` if `id` is stored
   *   already: after a retry, the first try landed. `write-failed` or `rollback-failed` from the
   *   write transaction.
   */
  create(id: EntityId, input: NewFloorInput): Result<Floor, ValidationError<keyof NewFloorInput>>;

  /**
   * The active Floor `id`; null if there is none or it is in the trash.
   *
   * @throws {DatabaseError} `read-failed` if the driver throws.
   * @throws {EntityWriteRejectedError} `invalidId` naming the compared column, before any SQL,
   *   for an ID that is no string (a programmer error). Any string passes: older IDs stay readable.
   */
  findById(id: EntityId): Floor | null;

  /**
   * The active Floors of the Property `propertyId` in their order: by `sort_order`, then oldest
   * first (`created_at`, then `id`). Empty if the Property has no active Floors or is missing.
   *
   * @throws {DatabaseError} `read-failed` if the driver throws.
   * @throws {EntityWriteRejectedError} `invalidId` naming the compared column, before any SQL,
   *   for an ID that is no string (a programmer error). Any string passes: older IDs stay readable.
   */
  listByProperty(propertyId: EntityId): readonly Floor[];

  /**
   * Checks the given fields of `patch` with the rules of `createFloor` and changes them in one
   * transaction, with an `update` entry naming the changed columns. A patch that changes no value
   * writes nothing.
   *
   * @returns The stored Floor, or every invalid field; then nothing is written.
   * @throws {DatabaseError} `entity-not-found` or `entity-deleted` if `id` is missing or in the
   *   trash; nothing is written. `write-failed` or `rollback-failed` from the write transaction.
   */
  update(id: EntityId, patch: FloorPatch): Result<Floor, ValidationError<keyof FloorPatch>>;

  /**
   * Puts the active Floors of the Property `propertyId` in the order of `floorIds`, which names
   * each of them exactly once: the Floor at index `i` gets `sort_order` `i`. In one transaction,
   * with an `update` entry (`["sort_order"]`) for each Floor whose value changed; the others are
   * not written. Floors in the trash keep theirs.
   *
   * @returns The Floors in their new order, as stored.
   * @throws {DatabaseError} `entity-not-found` or `entity-deleted` naming the `property`;
   *   `order-mismatch` if `floorIds` leaves an active Floor out, names another ID or one twice. In
   *   these cases nothing is written. `write-failed` or `rollback-failed` from the write
   *   transaction, which then leaves every Floor as before.
   */
  reorder(propertyId: EntityId, floorIds: readonly EntityId[]): readonly Floor[];
}

/** Facade: the Floor repository over the write path of #47 and the central reads. */
export function createFloorRepository(context: RepositoryContext): FloorRepository {
  return {
    create(id, input) {
      const checked = checkNewFloorInput(input);
      if (!checked.ok) return checked;
      const { propertyId, name, sortOrder } = checked.value;
      const stored = writeTransaction(context, (writer) => {
        requireActiveProperty(writer, propertyId);
        const position =
          sortOrder ?? appendedSortOrder(writer, { entity: 'floor', parentId: propertyId });
        return insertEntity(writer, 'floor', { id, propertyId, name, sortOrder: position });
      });
      return { ok: true, value: stored };
    },

    findById(id) {
      refuseNonStringId('floor', floor.id.name, id);
      const [row] = readRows('floor', () =>
        context.db
          .select(entityColumns(floor))
          .from(floor)
          .where(whereActive(floor, eq(floor.id, id)))
          .all(),
      );
      return row ?? null;
    },

    listByProperty(propertyId) {
      refuseNonStringId('floor', floor.propertyId.name, propertyId);
      return readRows('floor', () =>
        context.db
          .select(entityColumns(floor))
          .from(floor)
          .where(whereActive(floor, eq(floor.propertyId, propertyId)))
          .orderBy(asc(floor.sortOrder), asc(floor.createdAt), asc(floor.id))
          .all(),
      );
    },

    update(id, patch) {
      const checked = checkFloorPatch(patch);
      if (!checked.ok) return checked;
      const { row } = writeTransaction(context, (writer) =>
        updateEntity(writer, 'floor', id, checked.value),
      );
      return { ok: true, value: row };
    },

    reorder(propertyId, floorIds) {
      return writeTransaction(context, (writer) => {
        requireActiveProperty(writer, propertyId);
        return reorderChildren(writer, {
          entity: 'floor',
          parentId: propertyId,
          orderedIds: floorIds,
        });
      });
    },
  };
}
