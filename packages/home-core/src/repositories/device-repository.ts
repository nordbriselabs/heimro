import { asc, eq } from 'drizzle-orm';
import {
  checkDeviceInput,
  checkDevicePatch,
  type Device,
  type DeviceChange,
  type DeviceInput,
  type DevicePatch,
} from '../entities/device';
import type { Result, ValidationError } from '../entities/validation';
import { device, document } from '../schema/records';
import {
  insertEntity,
  readActiveRow,
  refuseNonStringId,
  updateEntity,
} from '../store/entity-writes';
import type { CascadeCounts } from '../store/trash-cascade';
import type { RestoreOutcome } from '../store/trash-restore';
import { writeTransaction, type Writer } from '../store/transaction';
import type { EntityId } from '../sync';
import { requireActiveAssignment, requireActiveProperty } from './chain';
import { requireLinkableContact } from './contact-link';
import type { RepositoryContext } from './context';
import { entityColumns, readRows, whereActive } from './reads';
import { trashEntryPoints } from './trash-entry';

/** The order of every list: oldest first, equal times by ID. */
const LIST_ORDER = [asc(device.createdAt), asc(device.id)];

/** A column a list filters by. */
type ListColumn = typeof device.propertyId | typeof device.roomId | typeof device.contactId;

/**
 * Stores and reads the Devices of a Property and its Rooms, e.g. a heating or a washing machine
 * (spec F5, "Data model"). Every read sees active rows only; a Device in the trash counts as not
 * there, and every read refuses an ID that is no string before any SQL (`invalidId`, a programmer
 * error).
 *
 * A Device always belongs to one Property, which never changes, and optionally to one Room of it.
 * `update` changes the form fields only. The Room changes through `setRoom` and the Contact who
 * installed it through `setContact`, each with its full check in the same transaction; `change`
 * does all of it at once.
 *
 * Deleting and restoring go through the soft-delete cascade of #1 with the Device as root (#470).
 */
export interface DeviceRepository {
  /**
   * Checks `input` with the rules of #465 (`checkDeviceInput`) and stores the Device under `id`,
   * with its `change_log` entry, in one transaction. Left-out optional fields are stored as
   * `null`.
   *
   * The transaction checks first, from the Room up, that the Room, its Floor and the Property are
   * there, not in the trash and belong together (`requireActiveAssignment`), then the Contact as
   * `setContact` does: a Contact of another Property becomes a Contact for all, with an `update`
   * entry of its own. If the create fails after that, the Contact stays as it was.
   *
   * `id` is a lowercase UUID v7 (ADR-0007) from the caller's `IdGenerator`, created before the
   * first try; a retry after a failed write passes the same one. Any other `id` is a programmer
   * error that `insertEntity` refuses inside the transaction (`invalidId`), after the checks
   * above; the transaction rolls back and nothing is written.
   *
   * @returns The stored Device, or every invalid field; then nothing is read or written.
   * @throws {DatabaseError} `entity-not-found` or `entity-deleted` naming the first row that is
   *   missing or in the trash: the `room`, its `floor`, the `property`, then the `contact`.
   *   `assignment-mismatch` (`device`, `property_id`) for a Room of another Property.
   *   `entity-exists` if `id` is stored already, active or in the trash: after a retry, the first
   *   try landed. Nothing is written after any of them. `write-failed` or `rollback-failed` from
   *   the write transaction.
   */
  create(id: EntityId, input: DeviceInput): Result<Device, ValidationError<keyof DeviceInput>>;

  /**
   * The active Device `id`; null if there is none or it is in the trash.
   *
   * @throws {DatabaseError} `read-failed` if the driver throws.
   * @throws {EntityWriteRejectedError} `invalidId` naming the compared column, before any SQL,
   *   for an ID that is no string (a programmer error). Any string passes: older IDs stay readable.
   */
  findById(id: EntityId): Device | null;

  /**
   * Every active Device of the Property `propertyId`, with or without a Room. Oldest first: by
   * `created_at`, then by `id`, so equal times keep one order. It does not follow the name: SQLite
   * would compare names byte by byte, so a list by name is sorted by the app with the user's
   * locale. Empty if there is none or the Property is missing; the Property itself is not checked.
   *
   * @throws as `findById`.
   */
  listByProperty(propertyId: EntityId): readonly Device[];

  /** Every active Device that stands in the Room `roomId`. Order and errors as `listByProperty`. */
  listByRoom(roomId: EntityId): readonly Device[];

  /**
   * Every active Device the Contact `contactId` installed, in every Property: a Contact for all
   * can be linked from several. Order and errors as `listByProperty`; the Contact itself is not
   * checked, so the Devices linked to a Contact in the trash are listed too.
   */
  listByContact(contactId: EntityId): readonly Device[];

  /**
   * Checks the given fields of `patch` with the rules of `create` and changes them in one
   * transaction, with an `update` entry naming the changed columns. Only the fields of
   * `DevicePatch` change; other keys are dropped, so the Device keeps its Property, its Room and
   * its Contact. A patch that changes no value writes nothing, no row and no entry.
   *
   * Like every `update`, it checks only the row itself: not its Property or Room, and not its
   * Contact. So a Device whose Contact is in the trash can still be changed, and it keeps the
   * link.
   *
   * @returns The stored Device, or every invalid field; then nothing is read or written.
   * @throws {DatabaseError} `entity-not-found` or `entity-deleted` if `id` is missing or in the
   *   trash; nothing is written. `write-failed` or `rollback-failed` from the write transaction.
   */
  update(id: EntityId, patch: DevicePatch): Result<Device, ValidationError<keyof DevicePatch>>;

  /**
   * Changes the fields, the Room and the Contact of the Device `id` in one transaction, all or
   * nothing, for a form that saves them together (#474). The fields follow the rules of `update`.
   * One `update` entry names every changed column of the Device; a change without a new value
   * writes nothing.
   *
   * A new Room or Contact gets the full check of `setRoom` or `setContact`, and the active
   * Documents of the Device move along to a new Room as in `setRoom`. The Room or Contact it
   * already has is not checked again: a Device keeps its link to a Contact in the trash while its
   * other values change.
   *
   * @returns The stored Device, or every invalid field; then nothing is read or written.
   * @throws as `update`, `setRoom` and `setContact`. The `device` is checked first, then the new
   *   Room, then the new Contact.
   */
  change(id: EntityId, change: DeviceChange): Result<Device, ValidationError<keyof DevicePatch>>;

  /**
   * Moves the Device `id` to the Room `roomId`, or takes it out of its Room with `null`, in one
   * transaction with an `update` entry naming `room_id`. The Property stays: only a Room of the
   * Device's own Property is accepted. The Room it already has writes nothing.
   *
   * Checked in this order, with the full check of `create`, also for `null` and for the Room it
   * already has: the Device is active; the Room and its Floor are active and lead to the Device's
   * Property; that Property is active. Only `null` removes the Room: `undefined` from an untyped
   * caller is refused as `invalidId` like any ID that is no string.
   *
   * When the Room changes, the active Documents of the Device move along in the same transaction,
   * each with an `update` entry of its own naming `room_id`. Documents in the trash stay as they
   * are: restored later, they may name another Room than the Device's, and are assigned anew with
   * `DocumentRepository.setAssignment`. Only `room_id` is written, so a Document's stored `kind` is
   * not checked: one this version does not know does not stop the move, and is kept.
   *
   * @returns The stored Device. No `Result`, since there is no input to validate.
   * @throws {EntityWriteRejectedError} `invalidId` (`device` or `room`, `id`) for an ID that is no
   *   string, before its SQL. Nothing is written.
   * @throws {DatabaseError} `entity-not-found` or `entity-deleted` naming the `device` or the
   *   first row of the chain that is missing or in the trash (`room`, `floor`, `property`).
   *   `assignment-mismatch` (`device`, `property_id`) for a Room of another Property. Nothing is
   *   written after either. `write-failed` or `rollback-failed` from the write transaction.
   */
  setRoom(id: EntityId, roomId: EntityId | null): Device;

  /**
   * Links the Contact `contactId` to the Device `id` as the one who installed it, replaces the
   * linked one, or removes the link with `null`, in one transaction with an `update` entry naming
   * `contact_id`. The Contact it already has writes no Device row.
   *
   * To link, the transaction checks in this order: the Device is active, its Property is active,
   * the Contact is active. A Contact of another Property becomes a Contact for all: its
   * `property_id` is set to NULL in the same transaction, with an `update` entry of its own
   * (`requireLinkableContact`), and stays so when the link is removed later. If the transaction
   * fails, the Contact stays as it was.
   *
   * Removing the link checks the Device only, so a link to a Contact in the trash can be removed.
   * Only `null` removes it: `undefined` from an untyped caller is refused as `invalidId`.
   *
   * @returns The stored Device. No `Result`, since there is no input to validate.
   * @throws {EntityWriteRejectedError} `invalidId` (`device` or `contact`, `id`) for an ID that is
   *   no string, before its SQL. Nothing is written.
   * @throws {DatabaseError} `entity-not-found` or `entity-deleted` naming the `device`, its
   *   `property` or the `contact`; nothing is written. `write-failed` or `rollback-failed` from
   *   the write transaction.
   */
  setContact(id: EntityId, contactId: EntityId | null): Device;

  /**
   * What deleting the Device `id` would take along, for the delete dialog: nothing today, so an
   * empty object. Its Documents are linked, not placed below it. The same selection as
   * `moveToTrash`. Reads only.
   *
   * @throws {DatabaseError} `entity-not-found` or `entity-deleted` if the Device is missing or in
   *   the trash; `read-failed` if the driver throws.
   * @throws {EntityWriteRejectedError} `invalidId` before any SQL for an `id` that is no string.
   */
  countCascade(id: EntityId): CascadeCounts;

  /**
   * Moves the Device `id` to the trash in one write transaction, as a trash group of its own. Its
   * Documents stay in their Room or Property and keep `device_id`; only the purge clears that
   * (ADR-0026, point 2).
   *
   * @returns The counts of the rows taken along, as `countCascade` reports them.
   * @throws {DatabaseError} `entity-not-found` or `entity-deleted` if the Device is missing or
   *   already in the trash; nothing is written. `write-failed` or `rollback-failed` from the
   *   transaction.
   * @throws {EntityWriteRejectedError} `invalidId` before any SQL for an `id` that is no string.
   */
  moveToTrash(id: EntityId): CascadeCounts;

  /**
   * Restores the trash group of the Device `id` in one write transaction, exactly as
   * `TrashRepository.restore` does (ADR-0026, point 6): Documents that name it are its own again.
   *
   * If its Room lies in another trash group, the Device comes back without a Room, and
   * `clearedAssignments` names the `room_id` cleared. Unlike `setRoom`, this moves no Document:
   * those of that Room lie in the trash with it and come back to it, and an active one is in
   * another Room that is not in the trash. So a Document can be in a Room its Device is not in;
   * `setRoom` with a Room, or `DocumentRepository.setAssignment`, brings them together again.
   *
   * @throws {DatabaseError} `entity-not-found` if `id` is no group root; `restore-blocked` if its
   *   Property lies in another trash group. Both with nothing written. `write-failed` or
   *   `rollback-failed` from the transaction.
   * @throws {EntityWriteRejectedError} `invalidId` before any SQL for an `id` that is no string.
   */
  restore(id: EntityId): RestoreOutcome;
}

/**
 * Facade: the Device repository over the write path of #47, the chain checks and the central
 * reads. Its writes of other tables are `contact.property_id` (`requireLinkableContact`) and
 * `document.room_id` (`setRoom` and `change`).
 */
export function createDeviceRepository(context: RepositoryContext): DeviceRepository {
  /** The active Devices whose `column` is `id`, in `LIST_ORDER`. */
  const listWhere = (column: ListColumn, id: EntityId): readonly Device[] => {
    refuseNonStringId('device', column.name, id);
    return readRows('device', () =>
      context.db
        .select(entityColumns(device))
        .from(device)
        .where(whereActive(device, eq(column, id)))
        .orderBy(...LIST_ORDER)
        .all(),
    );
  };

  return {
    create(id, input) {
      const checked = checkDeviceInput(input);
      if (!checked.ok) return checked;
      const fields = checked.value;
      const stored = writeTransaction(context, (writer) => {
        requireActiveAssignment(writer, 'device', { ...fields, wallId: null });
        if (fields.contactId !== null) {
          requireLinkableContact(writer, fields.contactId, fields.propertyId);
        }
        return insertEntity(writer, 'device', { id, ...fields });
      });
      return { ok: true, value: stored };
    },

    findById(id) {
      refuseNonStringId('device', device.id.name, id);
      const [row] = readRows('device', () =>
        context.db
          .select(entityColumns(device))
          .from(device)
          .where(whereActive(device, eq(device.id, id)))
          .limit(1)
          .all(),
      );
      return row ?? null;
    },

    listByProperty: (propertyId) => listWhere(device.propertyId, propertyId),

    listByRoom: (roomId) => listWhere(device.roomId, roomId),

    listByContact: (contactId) => listWhere(device.contactId, contactId),

    update(id, patch) {
      const checked = checkDevicePatch(patch);
      if (!checked.ok) return checked;
      const stored = writeTransaction(
        context,
        (writer) => updateEntity(writer, 'device', id, checked.value).row,
      );
      return { ok: true, value: stored };
    },

    change(id, change) {
      const checked = checkDevicePatch(change);
      if (!checked.ok) return checked;
      const stored = writeTransaction(context, (writer) => {
        const current = readActiveRow(writer, 'device', id);
        const { roomId = current.roomId, contactId = current.contactId } = change;
        const moves = roomId !== current.roomId;
        if (moves) requireRoom(writer, current, roomId);
        if (contactId !== current.contactId) requireContact(writer, current, contactId);
        const { row } = updateEntity(writer, 'device', id, { ...checked.value, roomId, contactId });
        if (moves) moveDocuments(writer, row);
        return row;
      });
      return { ok: true, value: stored };
    },

    setRoom(id, roomId) {
      return writeTransaction(context, (writer) => {
        // Also for `null` and an unchanged Room: the full check, up to the Property.
        requireRoom(writer, readActiveRow(writer, 'device', id), roomId);
        const { changed, row } = updateEntity(writer, 'device', id, { roomId });
        if (changed) moveDocuments(writer, row);
        return row;
      });
    },

    setContact(id, contactId) {
      return writeTransaction(context, (writer) => {
        requireContact(writer, readActiveRow(writer, 'device', id), contactId);
        return updateEntity(writer, 'device', id, { contactId }).row;
      });
    },

    ...trashEntryPoints(context, 'device'),
  };
}

/** What a check of a new Room or Contact needs of the stored Device. */
type OfProperty = Pick<Device, 'propertyId'>;

/**
 * The Device may stand in the Room `roomId`: the full check up to the Property. Strictly `null` is
 * no Room; `undefined` reaches `readActiveRow` and is refused as `invalidId`.
 */
function requireRoom(writer: Writer, stored: OfProperty, roomId: EntityId | null): void {
  requireActiveAssignment(writer, 'device', {
    propertyId: stored.propertyId,
    roomId,
    wallId: null,
  });
}

/**
 * The Device may link the Contact `contactId`, which becomes one for all where needed. Strictly
 * `null` is no Contact and checks nothing; `undefined` is refused as in `requireRoom`.
 */
function requireContact(writer: Writer, stored: OfProperty, contactId: EntityId | null): void {
  if (contactId === null) return;
  requireActiveProperty(writer, stored.propertyId);
  requireLinkableContact(writer, contactId, stored.propertyId);
}

/** Puts every active Document of the Device `moved` into that Device's Room, or into none. */
function moveDocuments(writer: Writer, moved: Pick<Device, 'id' | 'roomId'>): void {
  const rows = writer.run('document', (db) =>
    db
      .select({ id: document.id })
      .from(document)
      .where(whereActive(document, eq(document.deviceId, moved.id)))
      .orderBy(asc(document.id))
      .all(),
  );
  for (const { id } of rows) updateEntity(writer, 'document', id, { roomId: moved.roomId });
}
