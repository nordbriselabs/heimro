import { asc, eq, isNotNull, ne, sql } from 'drizzle-orm';
import {
  checkPhotoInput,
  checkPhotoPatch,
  checkStageChange,
  LABEL_STAGE,
  PHOTO_STAGES,
  type Photo,
  type PhotoInput,
  type PhotoPatch,
} from '../entities/photo';
import type { Property } from '../entities/property';
import type { Result, ValidationError } from '../entities/validation';
import { photo, property } from '../schema/tables';
import {
  insertEntity,
  readActiveRow,
  refuseNonStringId,
  updateEntity,
} from '../store/entity-writes';
import { readEnumValue } from '../store/enum-value';
import type { SyncedRow } from '../store/synced-tables';
import type { CascadeCounts } from '../store/trash-cascade';
import type { RestoreOutcome } from '../store/trash-restore';
import { writeTransaction } from '../store/transaction';
import type { EntityId } from '../sync';
import { assignmentMismatch, requireActiveAssignment, requireActiveProperty } from './chain';
import type { RepositoryContext } from './context';
import { entityColumns, readRows, whereActive } from './reads';
import { trashEntryPoints } from './trash-entry';

/** The order of every list: oldest moment first, equal ones by creation and then by ID. */
const LIST_ORDER = [asc(photo.takenAt), asc(photo.createdAt), asc(photo.id)];

/**
 * Leaves label photos out of a list (ADR-0062 §4). Only the exact value: a photo with a stage this
 * version does not know stays in the result, so the read fails on it instead of hiding it.
 */
const IS_NO_LABEL = ne(photo.stage, LABEL_STAGE);

/** A parent column a list filters by. */
type ParentColumn = typeof photo.propertyId | typeof photo.roomId | typeof photo.wallId;

/** The photos of one Wall at a glance, as the room detail shows them (#141). */
export interface WallPhotoSummary {
  /** The Wall these photos belong to. */
  readonly wallId: EntityId;
  /** The number of its active Photos; at least 1, since a Wall without one has no summary. */
  readonly photoCount: number;
  /** Its newest active Photo: the last one of `listByWall`. */
  readonly newestPhoto: Photo;
}

/**
 * Stores and reads the Photos of a Property, its Rooms and their Walls (spec F2, "Data model").
 * Every read sees active rows only; a Photo in the trash counts as not there. A create checks
 * first, in its transaction, that the chain of its parents is active and agrees with the IDs the
 * Photo copies (`requireActiveAssignment`). A Photo never changes its parents or its file.
 * It also sets and clears the cover photo of a Property (`setCoverPhoto`). Deleting and restoring
 * go through the soft-delete cascade of #1 with the Photo as root (#162); deleting the files
 * themselves is the purge's (#51).
 *
 * Every Photo returned has its stored `stage` checked (ADR-0011, point 10): a value this version
 * does not know fails the read with `unknown-enum-value` instead of being mapped to another one.
 * Every read refuses an ID that is no string before any SQL (`invalidId`, a programmer error).
 */
export interface PhotoRepository {
  /**
   * Checks `input` (D4, #40) and stores the Photo under `id`, with its `change_log` entry, in one
   * transaction. Left-out `roomId`, `wallId` and `note` are stored as `null`. A wall photo names
   * its wall's room as `roomId`, and a room or wall photo the room's Property as `propertyId`.
   *
   * `id` is a lowercase UUID v7 (ADR-0007) from the caller's `IdGenerator`, created before the
   * first try; a retry after a failed write passes the same one. The file is written before the
   * row (ADR-0011, point 8); how the photo file service names it is #129's. Any other `id` is a
   * programmer error that `insertEntity` refuses inside the transaction, after the chain check:
   * another string is `invalidId`, a value that is no string `wrongValueType`, a missing one
   * `missingField`. The transaction rolls back and nothing is written. So does a `filePath` that
   * breaks the path rule of ADR-0012 §1 (`invalidFilePath`).
   *
   * @returns The stored Photo, or every invalid field; then nothing is read or written.
   * @throws {DatabaseError} `entity-not-found` or `entity-deleted` naming the first row of the
   *   chain that is missing or in the trash, from the most specific parent up: the `wall`, the
   *   `room`, its `floor`, the `property`. `assignment-mismatch` (`photo`, `room_id` or
   *   `property_id`) if a copied ID disagrees with the stored chain. Nothing is written after
   *   either. `entity-exists` if `id` is stored already: after a retry, the first try landed.
   *   `write-failed` or `rollback-failed` from the write transaction.
   */
  create(id: EntityId, input: PhotoInput): Result<Photo, ValidationError<keyof PhotoInput>>;

  /**
   * The active Photo `id`; null if there is none or it is in the trash.
   *
   * @throws {DatabaseError} `read-failed` if the driver throws; `unknown-enum-value` for a stored
   *   `stage` this version does not know.
   */
  findById(id: EntityId): Photo | null;

  /**
   * Every active Photo of the Property `propertyId`, at every level: its own, its Rooms' and
   * their Walls'. Label photos are left out of every list (stage `label`, ADR-0062 §4). Ordered by
   * `takenAt`, then `createdAt`, then `id`, each ascending. Empty if there is none or the Property
   * is missing; the Property itself is not checked.
   *
   * @throws {DatabaseError} as `findById`.
   */
  listByProperty(propertyId: EntityId): readonly Photo[];

  /**
   * Every active Photo of the Room `roomId`: its own and its Walls' (a wall photo carries its
   * room's ID). The Room's own are those with `wallId` null. Order and errors as `listByProperty`.
   */
  listByRoom(roomId: EntityId): readonly Photo[];

  /** Every active Photo of the Wall `wallId`. Order and errors as `listByProperty`. */
  listByWall(wallId: EntityId): readonly Photo[];

  /**
   * Per Wall of the Room `roomId` that has active Photos: their number and the newest of them, in
   * one query for the whole Room (#141), so the room detail needs no read per Wall. The newest is
   * the last in the order of `listByWall`: the latest `takenAt`, then the latest `createdAt`, then
   * the highest `id`. Photos in the trash count as not there; the Room's own Photos (`wallId`
   * null) and label photos (ADR-0062 §4) are left out. A Wall without other active Photos has no
   * entry. Ordered by `wallId`. Empty if there is none or the Room is missing; neither the Room nor
   * the Walls are checked, so the caller matches the entries to the Walls it shows.
   *
   * Only the newest Photo of each Wall is returned and so has its `stage` checked; an unknown
   * stage of an older one does not fail the read.
   *
   * @throws {DatabaseError} as `findById`.
   */
  listWallSummariesByRoom(roomId: EntityId): readonly WallPhotoSummary[];

  /**
   * Checks the given fields of `patch` with the rules of `create` and changes them in one
   * transaction, with an `update` entry naming the changed columns. Only `stage`, `takenAt` and
   * `note` change; other keys are dropped, so the Photo keeps its parents and its file. A patch
   * that changes no value writes nothing. Like every `update`, it checks only the row itself, not
   * its parents.
   *
   * @returns The stored Photo, or every invalid field; then nothing is written. A `stage` that
   *   would make a label photo another one or the other way round is `unknownValue` with the stages
   *   the Photo can have (ADR-0062 §3), reported once every field is valid on its own.
   * @throws {DatabaseError} `entity-not-found` or `entity-deleted` if `id` is missing or in the
   *   trash; `unknown-enum-value` if the stored `stage` is one this version does not know, even if
   *   `patch` sets a known one. Nothing is written after either. `write-failed` or
   *   `rollback-failed` from the write transaction.
   */
  update(id: EntityId, patch: PhotoPatch): Result<Photo, ValidationError<keyof PhotoPatch>>;

  /**
   * Sets the Photo `photoId` as the cover photo of the Property `propertyId`, or clears it with
   * `null`, in one transaction (`Property.coverPhotoId`). A change writes exactly one `update`
   * entry for the `property`, naming `cover_photo_id`; the Photo row is not written. The value it
   * already has writes nothing.
   *
   * Checked first, in this order, also for `null`: the Property is active. Then, unless `photoId`
   * is `null`: the Photo is active, its `property_id` is `propertyId` (the database does not
   * enforce it: the foreign key only says the Photo exists), and its stored chain is active and
   * consistent (`requireActiveAssignment`). The Photo may belong to the Property, a Room or a
   * Wall. Only `null` clears the cover: `undefined` from an untyped caller is refused as
   * `invalidId` like any ID that is no string. The stored Photo is neither written nor returned,
   * so its `stage` is only compared with `label`: a Photo whose stored stage this version does not
   * know can be the cover.
   *
   * @returns The stored Property. No `Result`, since there is no input to validate.
   * @throws {EntityWriteRejectedError} `invalidId` (`property` or `photo`, `id`) for an ID that is
   *   no string, before its SQL. Nothing is written.
   * @throws {DatabaseError} `entity-not-found` or `entity-deleted` naming the `property`, the
   *   `photo` or the first row of the Photo's chain that is missing or in the trash (`wall`,
   *   `room`, `floor`, `property`). `assignment-mismatch` (`property`, `cover_photo_id`) for a
   *   Photo of another Property or a label photo (ADR-0062 §4); (`photo`, `room_id` or
   *   `property_id`) for a Photo whose stored chain is inconsistent. Nothing is written after
   *   either. `write-failed` or `rollback-failed` from the write transaction.
   */
  setCoverPhoto(propertyId: EntityId, photoId: EntityId | null): Property;

  /**
   * What deleting the Photo `id` would take along, for the delete dialog: the count per table, the
   * Photo not counted, tables without rows left out – its annotations, measurements, calibration,
   * alignments (as base or overlay) and event links. An Event itself never goes along. The same
   * selection as `moveToTrash`. Reads only; a write in between can change the numbers.
   *
   * @throws {DatabaseError} `entity-not-found` or `entity-deleted` if the Photo is missing or in
   *   the trash; `read-failed` if the driver throws.
   * @throws {EntityWriteRejectedError} `invalidId` before any SQL for an `id` that is no string.
   */
  countCascade(id: EntityId): CascadeCounts;

  /**
   * Moves the Photo `id` and its cascade (see `countCascade`) to the trash in one write
   * transaction: every row with `deleted_at` = the transaction's time, `trash_group_id` = `id` and
   * one `delete` entry. If the Photo is the cover of its active Property, `cover_photo_id` becomes
   * NULL with an `update` entry (#132); `material.label_photo_id` stays until the purge. An error
   * rolls everything back.
   *
   * @returns The counts of the rows taken along, as `countCascade` reports them.
   * @throws {DatabaseError} `entity-not-found` or `entity-deleted` if the Photo is missing or
   *   already in the trash; nothing is written. `write-failed` or `rollback-failed` from the
   *   transaction.
   * @throws {EntityWriteRejectedError} `invalidId` before any SQL for an `id` that is no string.
   */
  moveToTrash(id: EntityId): CascadeCounts;

  /**
   * Restores the trash group of the Photo `id` in one write transaction, exactly as
   * `TrashRepository.restore` does (ADR-0026, point 6): a Room or Wall that lies in another trash
   * group is cleared from the Photo and returned; an alignment or event link whose other parent
   * lies in another trash group moves to that group. The cover photo is not set again.
   *
   * @throws {DatabaseError} `entity-not-found` if `id` is no group root; `restore-blocked` (see its
   *   detail). Both with nothing written. `write-failed` or `rollback-failed` from the transaction.
   * @throws {EntityWriteRejectedError} `invalidId` before any SQL for an `id` that is no string.
   */
  restore(id: EntityId): RestoreOutcome;
}

/**
 * Facade: the Photo repository over the write path of #47, the chain checks and the central
 * reads. Its one write of another table is `property.cover_photo_id` (`setCoverPhoto`).
 */
export function createPhotoRepository(context: RepositoryContext): PhotoRepository {
  /** The active Photos whose `parentColumn` is `parentId`, in `LIST_ORDER`. */
  const listUnder = (parentColumn: ParentColumn, parentId: EntityId): readonly Photo[] => {
    refuseNonStringId('photo', parentColumn.name, parentId);
    const rows = readRows('photo', () =>
      context.db
        .select(entityColumns(photo))
        .from(photo)
        .where(whereActive(photo, eq(parentColumn, parentId), IS_NO_LABEL))
        .orderBy(...LIST_ORDER)
        .all(),
    );
    return rows.map(toPhoto);
  };

  return {
    create(id, input) {
      const checked = checkPhotoInput(input);
      if (!checked.ok) return checked;
      const fields = checked.value;
      const stored = writeTransaction(context, (writer) => {
        requireActiveAssignment(writer, 'photo', fields);
        return toPhoto(insertEntity(writer, 'photo', { id, ...fields }));
      });
      return { ok: true, value: stored };
    },

    findById(id) {
      refuseNonStringId('photo', photo.id.name, id);
      const [row] = readRows('photo', () =>
        context.db
          .select(entityColumns(photo))
          .from(photo)
          .where(whereActive(photo, eq(photo.id, id)))
          .limit(1)
          .all(),
      );
      return row === undefined ? null : toPhoto(row);
    },

    listByProperty: (propertyId) => listUnder(photo.propertyId, propertyId),

    listByRoom: (roomId) => listUnder(photo.roomId, roomId),

    listByWall: (wallId) => listUnder(photo.wallId, wallId),

    listWallSummariesByRoom(roomId) {
      refuseNonStringId('photo', photo.roomId.name, roomId);
      const rows = readRows('photo', () => {
        // Each active wall photo of the Room with its Wall's count and its rank, newest first.
        const byWall = sql`partition by ${photo.wallId}`;
        const newestFirst = sql`order by ${photo.takenAt} desc, ${photo.createdAt} desc, ${photo.id} desc`;
        const ranked = context.db.$with('wall_photo_rank').as(
          context.db
            .select({
              ...entityColumns(photo),
              photoCount: sql<number>`count(*) over (${byWall})`.as('photo_count'),
              newestRank: sql<number>`row_number() over (${byWall} ${newestFirst})`.as(
                'newest_rank',
              ),
            })
            .from(photo)
            .where(
              whereActive(photo, eq(photo.roomId, roomId), isNotNull(photo.wallId), IS_NO_LABEL),
            ),
        );
        return context.db
          .with(ranked)
          .select()
          .from(ranked)
          .where(eq(ranked.newestRank, 1))
          .orderBy(asc(ranked.wallId))
          .all();
      });
      return rows.map(({ photoCount, newestRank: _rank, ...row }) => {
        const newestPhoto = toPhoto(row);
        // `isNotNull` above: every row of the query is a wall photo.
        return { wallId: newestPhoto.wallId as EntityId, photoCount, newestPhoto };
      });
    },

    update(id, patch) {
      const checked = checkPhotoPatch(patch);
      if (!checked.ok) return checked;
      const stored = writeTransaction(context, (writer) => {
        // First, so a Photo whose stored stage this version does not know is never changed.
        const current = toPhoto(readActiveRow(writer, 'photo', id));
        const stageChange = checkStageChange(current.stage, checked.value.stage);
        if (!stageChange.ok) return stageChange;
        const row = toPhoto(updateEntity(writer, 'photo', id, checked.value).row);
        return { ok: true as const, value: row };
      });
      return stored;
    },

    setCoverPhoto(propertyId, photoId) {
      return writeTransaction(context, (writer) => {
        // The Property first, so a Property in the trash refuses clearing too.
        requireActiveProperty(writer, propertyId);
        // Strictly `null`: `undefined` reaches `readActiveRow` and is refused as `invalidId`.
        if (photoId !== null) {
          const stored = readActiveRow(writer, 'photo', photoId);
          if (stored.propertyId !== propertyId || stored.stage === LABEL_STAGE) {
            throw assignmentMismatch('property', property.coverPhotoId.name);
          }
          requireActiveAssignment(writer, 'photo', stored);
        }
        return updateEntity(writer, 'property', propertyId, { coverPhotoId: photoId }).row;
      });
    },

    ...trashEntryPoints(context, 'photo'),
  };
}

/**
 * The stored row as a Photo, its `stage` checked against `PHOTO_STAGES` (ADR-0011, point 10).
 * Called outside `readRows`, which would turn `unknown-enum-value` into `read-failed`.
 *
 * @throws {DatabaseError} `unknown-enum-value` naming the table, the row's ID and `stage`.
 */
function toPhoto(row: SyncedRow<'photo'>): Photo {
  const stage = readEnumValue({
    table: 'photo',
    id: row.id,
    column: photo.stage.name,
    value: row.stage,
    values: PHOTO_STAGES,
  });
  return { ...row, stage };
}
