import { asc, desc, eq } from 'drizzle-orm';
import type { Result, ValidationError } from '../entities/validation';
import {
  checkWallInput,
  checkWallPatch,
  type Wall,
  type WallInput,
  type WallPatch,
} from '../entities/wall';
import { floor, photo, property, room, wall } from '../schema/tables';
import { insertEntity, refuseNonStringId, updateEntity } from '../store/entity-writes';
import type { CascadeCounts } from '../store/trash-cascade';
import type { RestoreOutcome } from '../store/trash-restore';
import { writeTransaction } from '../store/transaction';
import type { EntityId } from '../sync';
import { requireActiveRoom } from './chain';
import type { RepositoryContext } from './context';
import { entityColumns, readRows, whereActive } from './reads';
import { trashEntryPoints } from './trash-entry';

/**
 * Stores and reads the Walls of a Room (spec F1). Every read sees active rows only; a Wall in the
 * trash counts as not there. A write below a Room checks first that the Room, its Floor and their
 * Property are there and not in the trash (`./chain.ts`). Deleting and restoring go through the
 * soft-delete cascade of #1 with the Wall as root (#162).
 *
 * Walls have no `sort_order` (spec → "Data model"), so they keep the order they were created in
 * and there is no reorder.
 */
export interface WallRepository {
  /**
   * Checks `input` with the rules of `createWall` and stores the Wall under `id`, with its
   * `change_log` entry, in one transaction. Left-out dimensions are stored as `null`.
   *
   * `id` is a lowercase UUID v7 (ADR-0007) from the caller's `IdGenerator`, created before the
   * first try; a retry after a failed write passes the same one. Any other `id` is a programmer
   * error: inside the transaction, after the chain check, `insertEntity` refuses it (`invalidId`)
   * before its own statements; the transaction rolls back and nothing is written.
   *
   * @returns The stored Wall, or every invalid field; then nothing is written.
   * @throws {DatabaseError} `entity-not-found` or `entity-deleted` naming the first row of the
   *   chain that is missing or in the trash: the `room`, then its `floor`, then their
   *   `property`; nothing is written. `entity-exists` if `id` is stored already: after a retry,
   *   the first try landed. `write-failed` or `rollback-failed` from the write transaction.
   */
  create(id: EntityId, input: WallInput): Result<Wall, ValidationError<keyof WallInput>>;

  /**
   * The active Wall `id`; null if there is none or it is in the trash.
   *
   * @throws {DatabaseError} `read-failed` if the driver throws.
   * @throws {EntityWriteRejectedError} `invalidId` naming the compared column, before any SQL,
   *   for an ID that is no string (a programmer error). Any string passes: older IDs stay readable.
   */
  findById(id: EntityId): Wall | null;

  /**
   * The active Walls of the Room `roomId`, oldest first (`created_at`, then `id`, so equal times
   * keep one order). Empty if the Room has no active Walls or is missing.
   *
   * @throws {DatabaseError} `read-failed` if the driver throws.
   * @throws {EntityWriteRejectedError} `invalidId` naming the compared column, before any SQL,
   *   for an ID that is no string (a programmer error). Any string passes: older IDs stay readable.
   */
  listByRoom(roomId: EntityId): readonly Wall[];

  /**
   * The last used Wall, which the camera button preselects (spec F2, "Screens and navigation",
   * "Core flows" → "Documenting the first wall"): the Wall of the newest active Photo by
   * `createdAt` – when the Photo was stored, not `takenAt`, which an imported Photo sets to a
   * moment long ago (founder decision, Q3 (a) on #204). Derived on every call, never stored: no
   * `setting` key, no `device_local` value, no column.
   *
   * Only a Photo counts that is active and whose Wall, that Wall's Room, its Floor and their
   * Property are active, along the parent IDs stored in those rows. A Photo in the trash, or one
   * below a row in the trash, is skipped and the next newest decides. Photos without a Wall
   * (Property or Room photos) do not count. Equal `createdAt` times are decided by the higher
   * Photo `id`: for UUID v7 IDs (ADR-0007) the one generated later, and for any IDs one fixed
   * order.
   *
   * @returns The Wall; null if no Photo counts.
   * @throws {DatabaseError} `read-failed` if the driver throws.
   */
  findLastUsed(): Wall | null;

  /**
   * Checks the given fields of `patch` with the rules of `createWall` and changes them in one
   * transaction, with an `update` entry naming the changed columns. A patch that changes no value
   * writes nothing. The Wall stays in its Room.
   *
   * @returns The stored Wall, or every invalid field; then nothing is written.
   * @throws {DatabaseError} `entity-not-found` or `entity-deleted` if `id` is missing or in the
   *   trash; nothing is written. `write-failed` or `rollback-failed` from the write transaction.
   */
  update(id: EntityId, patch: WallPatch): Result<Wall, ValidationError<keyof WallPatch>>;

  /**
   * What deleting the Wall `id` would take along, for the delete dialog: the count per table, the
   * Wall not counted, tables without rows left out – its Photos with their annotations,
   * measurements, calibration and alignments, its Materials and Events (`wall_id`), and every
   * event link touching one of them. The same selection as `moveToTrash`. Reads only; a write in
   * between can change the numbers.
   *
   * @throws {DatabaseError} `entity-not-found` or `entity-deleted` if the Wall is missing or in
   *   the trash; `read-failed` if the driver throws.
   * @throws {EntityWriteRejectedError} `invalidId` before any SQL for an `id` that is no string.
   */
  countCascade(id: EntityId): CascadeCounts;

  /**
   * Moves the Wall `id` and its cascade (see `countCascade`) to the trash in one write
   * transaction: every row with `deleted_at` = the transaction's time, `trash_group_id` = `id` and
   * one `delete` entry. Rows already in the trash stay in their own group. An active Property
   * whose cover photo went along gets `cover_photo_id` NULL with an `update` entry (#132); other
   * links (`material.label_photo_id` …) stay until the purge. An error rolls everything back.
   *
   * @returns The counts of the rows taken along, as `countCascade` reports them.
   * @throws {DatabaseError} `entity-not-found` or `entity-deleted` if the Wall is missing or
   *   already in the trash; nothing is written. `write-failed` or `rollback-failed` from the
   *   transaction.
   * @throws {EntityWriteRejectedError} `invalidId` before any SQL for an `id` that is no string.
   */
  moveToTrash(id: EntityId): CascadeCounts;

  /**
   * Restores the trash group of the Wall `id` in one write transaction, exactly as
   * `TrashRepository.restore` does (ADR-0026, point 6). A Photo trashed on its own before the Wall
   * stays in the trash.
   *
   * @throws {DatabaseError} `entity-not-found` if `id` is no group root; `restore-blocked` (e.g.
   *   its Room lies in another trash group). Both with nothing written. `write-failed` or
   *   `rollback-failed` from the transaction.
   * @throws {EntityWriteRejectedError} `invalidId` before any SQL for an `id` that is no string.
   */
  restore(id: EntityId): RestoreOutcome;
}

/** The order of `findLastUsed`: the newest stored Photo first, equal times by the higher ID. */
const LAST_USED_ORDER = [desc(photo.createdAt), desc(photo.id)];

/** Facade: the Wall repository over the write path of #47, the chain checks and the central reads. */
export function createWallRepository(context: RepositoryContext): WallRepository {
  return {
    create(id, input) {
      const checked = checkWallInput(input);
      if (!checked.ok) return checked;
      const fields = checked.value;
      const stored = writeTransaction(context, (writer) => {
        requireActiveRoom(writer, fields.roomId);
        return insertEntity(writer, 'wall', { id, ...fields });
      });
      return { ok: true, value: stored };
    },

    findById(id) {
      refuseNonStringId('wall', wall.id.name, id);
      const [row] = readRows('wall', () =>
        context.db
          .select(entityColumns(wall))
          .from(wall)
          .where(whereActive(wall, eq(wall.id, id)))
          .all(),
      );
      return row ?? null;
    },

    listByRoom(roomId) {
      refuseNonStringId('wall', wall.roomId.name, roomId);
      return readRows('wall', () =>
        context.db
          .select(entityColumns(wall))
          .from(wall)
          .where(whereActive(wall, eq(wall.roomId, roomId)))
          .orderBy(asc(wall.createdAt), asc(wall.id))
          .all(),
      );
    },

    findLastUsed() {
      const [row] = readRows('wall', () =>
        context.db
          .select(entityColumns(wall))
          .from(wall)
          .innerJoin(photo, eq(photo.wallId, wall.id))
          .innerJoin(room, eq(room.id, wall.roomId))
          .innerJoin(floor, eq(floor.id, room.floorId))
          .innerJoin(property, eq(property.id, floor.propertyId))
          .where(
            whereActive(
              wall,
              whereActive(photo),
              whereActive(room),
              whereActive(floor),
              whereActive(property),
            ),
          )
          .orderBy(...LAST_USED_ORDER)
          .limit(1)
          .all(),
      );
      return row ?? null;
    },

    update(id, patch) {
      const checked = checkWallPatch(patch);
      if (!checked.ok) return checked;
      const { row } = writeTransaction(context, (writer) =>
        updateEntity(writer, 'wall', id, checked.value),
      );
      return { ok: true, value: row };
    },

    ...trashEntryPoints(context, 'wall'),
  };
}
