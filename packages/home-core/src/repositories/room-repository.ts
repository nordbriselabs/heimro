import { asc, eq } from 'drizzle-orm';
import {
  checkNewRoomInput,
  checkRoomPatch,
  type NewRoomInput,
  type Room,
  type RoomPatch,
} from '../entities/room';
import type { Result, ValidationError } from '../entities/validation';
import { room } from '../schema/tables';
import { insertEntity, refuseNonStringId, updateEntity } from '../store/entity-writes';
import { writeTransaction } from '../store/transaction';
import type { EntityId } from '../sync';
import { requireActiveFloor } from './chain';
import type { RepositoryContext } from './context';
import { entityColumns, readRows, whereActive } from './reads';
import { appendedSortOrder, reorderChildren } from './sibling-order';

/**
 * Stores and reads the Rooms of a Floor (spec F1). Every read sees active rows only; a Room in
 * the trash counts as not there. A write below a Floor checks first that the Floor and its
 * Property are there and not in the trash (`./chain.ts`). Deleting and restoring come with the
 * soft-delete cascade (#55).
 */
export interface RoomRepository {
  /**
   * Checks `input` with the rules of `createRoom` and stores the Room under `id`, with its
   * `change_log` entry, in one transaction.
   *
   * `id` is a lowercase UUID v7 (ADR-0007) from the caller's `IdGenerator`, created before the
   * first try; a retry after a failed write passes the same one. Any other `id` is a programmer
   * error: inside the transaction, after the chain check, `insertEntity` refuses it (`invalidId`)
   * before its own statements; the transaction rolls back and nothing is written.
   *
   * `sortOrder` left out puts the Room after the active Rooms of the Floor: one more than the
   * highest `sort_order` among them, 0 if there is none, read in the same transaction (Rooms in
   * the trash do not count). At `Number.MAX_SAFE_INTEGER` it takes that value again and ties with
   * the last Room; it lists after that one only if the clock has moved forward since. A given
   * `sortOrder` is stored as given; Rooms with an equal one are listed oldest first.
   *
   * @returns The stored Room, or every invalid field; then nothing is written.
   * @throws {DatabaseError} `entity-not-found` or `entity-deleted` naming the first row of the
   *   chain that is missing or in the trash: the `floor`, then its `property`; nothing is
   *   written. `entity-exists` if `id` is stored already: after a retry, the first try landed.
   *   `write-failed` or `rollback-failed` from the write transaction.
   */
  create(id: EntityId, input: NewRoomInput): Result<Room, ValidationError<keyof NewRoomInput>>;

  /**
   * The active Room `id`; null if there is none or it is in the trash.
   *
   * @throws {DatabaseError} `read-failed` if the driver throws.
   * @throws {EntityWriteRejectedError} `invalidId` naming the compared column, before any SQL,
   *   for an ID that is no string (a programmer error). Any string passes: older IDs stay readable.
   */
  findById(id: EntityId): Room | null;

  /**
   * The active Rooms of the Floor `floorId` in their order: by `sort_order`, then oldest first
   * (`created_at`, then `id`). Empty if the Floor has no active Rooms or is missing.
   *
   * @throws {DatabaseError} `read-failed` if the driver throws.
   * @throws {EntityWriteRejectedError} `invalidId` naming the compared column, before any SQL,
   *   for an ID that is no string (a programmer error). Any string passes: older IDs stay readable.
   */
  listByFloor(floorId: EntityId): readonly Room[];

  /**
   * Checks the given fields of `patch` with the rules of `createRoom` and changes them in one
   * transaction, with an `update` entry naming the changed columns. A patch that changes no value
   * writes nothing. The Room stays on its Floor, and its position changes only by `reorder`.
   *
   * @returns The stored Room, or every invalid field; then nothing is written.
   * @throws {DatabaseError} `entity-not-found` or `entity-deleted` if `id` is missing or in the
   *   trash; nothing is written. `write-failed` or `rollback-failed` from the write transaction.
   */
  update(id: EntityId, patch: RoomPatch): Result<Room, ValidationError<keyof RoomPatch>>;

  /**
   * Puts the active Rooms of the Floor `floorId` in the order of `roomIds`, which names each of
   * them exactly once: the Room at index `i` gets `sort_order` `i`. In one transaction, with an
   * `update` entry (`["sort_order"]`) for each Room whose value changed; the others are not
   * written. Rooms in the trash keep theirs.
   *
   * @returns The Rooms in their new order, as stored.
   * @throws {DatabaseError} `entity-not-found` or `entity-deleted` naming the `floor` or its
   *   `property`; `order-mismatch` if `roomIds` leaves an active Room out, names another ID or
   *   one twice. In these cases nothing is written. `write-failed` or `rollback-failed` from the
   *   write transaction, which then leaves every Room as before.
   */
  reorder(floorId: EntityId, roomIds: readonly EntityId[]): readonly Room[];
}

/** Facade: the Room repository over the write path of #47, the chain checks and the central reads. */
export function createRoomRepository(context: RepositoryContext): RoomRepository {
  return {
    create(id, input) {
      const checked = checkNewRoomInput(input);
      if (!checked.ok) return checked;
      const { floorId, name, notes, sortOrder } = checked.value;
      const stored = writeTransaction(context, (writer) => {
        requireActiveFloor(writer, floorId);
        const position =
          sortOrder ?? appendedSortOrder(writer, { entity: 'room', parentId: floorId });
        return insertEntity(writer, 'room', { id, floorId, name, notes, sortOrder: position });
      });
      return { ok: true, value: stored };
    },

    findById(id) {
      refuseNonStringId('room', room.id.name, id);
      const [row] = readRows('room', () =>
        context.db
          .select(entityColumns(room))
          .from(room)
          .where(whereActive(room, eq(room.id, id)))
          .all(),
      );
      return row ?? null;
    },

    listByFloor(floorId) {
      refuseNonStringId('room', room.floorId.name, floorId);
      return readRows('room', () =>
        context.db
          .select(entityColumns(room))
          .from(room)
          .where(whereActive(room, eq(room.floorId, floorId)))
          .orderBy(asc(room.sortOrder), asc(room.createdAt), asc(room.id))
          .all(),
      );
    },

    update(id, patch) {
      const checked = checkRoomPatch(patch);
      if (!checked.ok) return checked;
      const { row } = writeTransaction(context, (writer) =>
        updateEntity(writer, 'room', id, checked.value),
      );
      return { ok: true, value: row };
    },

    reorder(floorId, roomIds) {
      return writeTransaction(context, (writer) => {
        requireActiveFloor(writer, floorId);
        return reorderChildren(writer, { entity: 'room', parentId: floorId, orderedIds: roomIds });
      });
    },
  };
}
