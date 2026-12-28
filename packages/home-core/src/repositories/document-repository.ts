import { desc, eq } from 'drizzle-orm';
import {
  checkDocumentInput,
  checkDocumentPatch,
  checkPatchedDays,
  DOCUMENT_FILE_TYPES,
  DOCUMENT_KINDS,
  vendorOfContact,
  type Document,
  type DocumentChange,
  type DocumentInput,
  type DocumentPatch,
} from '../entities/document';
import { CURRENCIES } from '../entities/money';
import { validationFailure, type Result, type ValidationError } from '../entities/validation';
import { document } from '../schema/records';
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
import { writeTransaction, type Writer } from '../store/transaction';
import type { EntityId } from '../sync';
import { requireActiveDocumentAssignment, requireActiveProperty } from './chain';
import { requireLinkableContact } from './contact-link';
import type { RepositoryContext } from './context';
import { entityColumns, readRows, whereActive } from './reads';
import { trashEntryPoints } from './trash-entry';

/**
 * The order of every list: newest `date` first, then the documents without a date (SQLite sorts
 * NULL below every text, so `desc` puts it last); equal ones newest entry first, then by ID.
 */
const LIST_ORDER = [desc(document.date), desc(document.createdAt), desc(document.id)];

/** A column a list filters by. */
type ListColumn =
  | typeof document.propertyId
  | typeof document.roomId
  | typeof document.deviceId
  | typeof document.contactId;

/** Where in its Property a Document belongs; both `null` for the Property as a whole. */
export interface DocumentAssignment {
  /** With a `deviceId`, the Room of that Device (`null` if it has none). */
  readonly roomId: EntityId | null;
  readonly deviceId: EntityId | null;
}

/** What the invoices of one Contact come to. */
export interface InvoiceSum {
  /**
   * The amounts added up, in cents of EUR, the only currency (`CURRENCIES`). Credit notes are
   * negative and so are taken off; the total can be 0 or below.
   */
  readonly totalCents: number;
  /** How many invoices are not in the total, because no amount is stored for them. */
  readonly withoutAmount: number;
}

/**
 * Stores and reads the Documents of a Property, its Rooms and Devices: quotes, contracts, invoices
 * and manuals, each with one stored file (spec F5, "Data model"). Writing, checking and deleting
 * that file is the app's job (ADR-0060). Every read sees active rows only; a Document in the trash
 * counts as not there, and every read refuses an ID that is no string before any SQL (`invalidId`,
 * a programmer error).
 *
 * The Property, the file and its type never change. `update` changes the form fields only; the
 * Room and the Device change through `setAssignment` and the Contact through `setContact`, each
 * with its full check in the same transaction; `change` does all of it at once. When a Device
 * changes its Room,
 * `DeviceRepository.setRoom` moves its Documents along.
 *
 * Every Document returned has its stored `kind`, `file_type` and `currency` checked (ADR-0011,
 * point 10; ADR-0059 §6): a value this version does not know fails the read with
 * `unknown-enum-value` instead of being mapped to another one, and no method here changes such a
 * Document, except that it can be deleted and restored, which keeps the stored value.
 *
 * Deleting and restoring go through the soft-delete cascade of #1 with the Document as root
 * (#470). Not here yet: creating or changing a `reminder`.
 */
export interface DocumentRepository {
  /**
   * Checks `input` with the rules of #465 (`checkDocumentInput`) and stores the Document under
   * `id`, with its `change_log` entry, in one transaction. A left-out `kind` is stored as `other`.
   *
   * The transaction checks first, from the Device up, that the Device, the Room, its Floor and the
   * Property are there, not in the trash and belong together (`requireActiveDocumentAssignment`),
   * then the Contact as `setContact` does. A `contactId` replaces `vendor` by the Contact's
   * company, or its name without one.
   *
   * `id` is a lowercase UUID v7 (ADR-0007) from the caller's `IdGenerator`, created before the
   * first try. The file is written and synced before the row (ADR-0035). What a retry after a
   * failed create does is the app's decision (ADR-0058, ADR-0060 §1), by what this method throws:
   *
   * - **Certainly nothing stored** by this call; an earlier try with this `id` may still have stored
   *   it (ADR-0058): a failed `Result`; `entity-not-found`, `entity-deleted` or
   *   `assignment-mismatch`; `write-failed` at step `begin` or `statement`.
   * - **The row may be stored:** `write-failed` at step `commit`; `rollback-failed`.
   * - **A row with this `id` is stored**, active or in the trash: `entity-exists`. After a retry,
   *   the first try landed.
   *
   * @returns The stored Document, or every invalid field; then nothing is read or written.
   * @throws {DatabaseError} As above. `entity-not-found` or `entity-deleted` names the first row
   *   that is missing or in the trash: the `device`, the `room`, its `floor`, the `property`, then
   *   the `contact`. `assignment-mismatch` (`document`): `property_id` for a Device or Room of
   *   another Property, `room_id` for a Room that is not the Device's.
   * @throws {EntityWriteRejectedError} A programmer error, after the checks above and with nothing
   *   written: `invalidId` for an `id` that is no lowercase UUID v7, `invalidFilePath` for a
   *   `filePath` that breaks the path rule of ADR-0012 §1.
   */
  create(
    id: EntityId,
    input: DocumentInput,
  ): Result<Document, ValidationError<keyof DocumentInput>>;

  /**
   * The active Document `id`; null if there is none or it is in the trash.
   *
   * @throws {DatabaseError} `read-failed` if the driver throws; `unknown-enum-value` for a stored
   *   `kind`, `file_type` or `currency` this version does not know.
   * @throws {EntityWriteRejectedError} `invalidId` naming the compared column, before any SQL,
   *   for an ID that is no string (a programmer error). Any string passes: older IDs stay readable.
   */
  findById(id: EntityId): Document | null;

  /**
   * Every active Document of the Property `propertyId`, those of its Rooms and Devices included.
   * Newest first by `date`; Documents without a date come last. Equal dates, and all Documents
   * without one, are ordered by `created_at` and then `id`, newest first. Empty if there is none
   * or the Property is missing; the Property itself is not checked.
   *
   * @throws as `findById`; one Document with an unknown stored value fails the whole list.
   */
  listByProperty(propertyId: EntityId): readonly Document[];

  /**
   * Every active Document of the Room `roomId`, those of the Devices in it included. Order and
   * errors as `listByProperty`.
   */
  listByRoom(roomId: EntityId): readonly Document[];

  /** Every active Document of the Device `deviceId`. Order and errors as `listByProperty`. */
  listByDevice(deviceId: EntityId): readonly Document[];

  /**
   * Every active Document linked to the Contact `contactId`, in every Property: a Contact for all
   * can be linked from several. Order and errors as `listByProperty`; the Contact is not checked.
   */
  listByContact(contactId: EntityId): readonly Document[];

  /**
   * What the active Documents of kind `invoice` linked to the Contact `contactId` come to, in every
   * Property. Other kinds never count, whatever their amount.
   *
   * @throws as `listByContact`: a Document whose stored kind is unknown fails the sum, since it may
   *   be an invoice.
   */
  sumInvoicesByContact(contactId: EntityId): InvoiceSum;

  /**
   * Checks the given fields of `patch` with the rules of `create` and changes them in one
   * transaction, with an `update` entry naming the changed columns. Only the fields of
   * `DocumentPatch` change; other keys are dropped. A patch that changes no value writes nothing.
   *
   * If only one of `date` and `warrantyUntil` is given, it is compared with the stored other one,
   * inside the transaction and once every given field is valid on its own.
   *
   * Like every `update`, it checks only the row itself: a Document whose Contact or Device is in
   * the trash can still be changed, and it keeps the links.
   *
   * @returns The stored Document, or every invalid field; then nothing is written.
   * @throws {DatabaseError} `entity-not-found` or `entity-deleted` if `id` is missing or in the
   *   trash; `unknown-enum-value` as `findById`, even if `patch` sets a known value. Nothing is
   *   written after either. `write-failed` or `rollback-failed` from the write transaction.
   */
  update(
    id: EntityId,
    patch: DocumentPatch,
  ): Result<Document, ValidationError<keyof DocumentPatch>>;

  /**
   * Changes the fields, the Room, the Device and the Contact of the Document `id` in one
   * transaction, all or nothing, for a form that saves them together (#475). The fields follow the
   * rules of `update`. One `update` entry names every changed column of the Document; a change
   * without a new value writes nothing.
   *
   * If the Room or the Device changes, both get the full check of `setAssignment` together, the one
   * left out as stored. A new Contact gets the full check of `setContact`, and its company or name
   * replaces `vendor`, also one given here. Removing the Contact keeps the stored `vendor` unless
   * another one is given. Links that stay are not checked again: a Document keeps those into the
   * trash while its other values change.
   *
   * @returns The stored Document, or every invalid field; then nothing is written.
   * @throws as `update`, `setAssignment` and `setContact`. The `document` is checked first, then
   *   the new Device and Room, then the new Contact.
   */
  change(
    id: EntityId,
    change: DocumentChange,
  ): Result<Document, ValidationError<keyof DocumentPatch>>;

  /**
   * Assigns the Document `id` to a Room, to a Device with its Room, or with both `null` to its
   * Property as a whole, in one transaction with an `update` entry naming the changed columns. The
   * Property stays. The assignment it already has writes nothing.
   *
   * Checked in this order, with the full check of `create`, also for `null` and for the assignment
   * it already has: the Document is active; the Device, the Room and its Floor are active and
   * belong together; the Property is active. The stored assignment is not checked, so a Document
   * that no longer fits its Device's Room (restored after the Device moved) can be assigned anew.
   * Only `null` removes a link: `undefined` from an untyped caller is refused.
   *
   * @returns The stored Document. No `Result`, since there is no input to validate.
   * @throws {EntityWriteRejectedError} `invalidId` (`document`, `device` or `room`, `id`) for an ID
   *   that is no string. Nothing is written.
   * @throws {DatabaseError} `entity-not-found`, `entity-deleted` or `assignment-mismatch` as
   *   `create`, or naming the `document`; `unknown-enum-value` as `findById`. Nothing is written
   *   after either. `write-failed` or `rollback-failed` from the write transaction.
   */
  setAssignment(id: EntityId, assignment: DocumentAssignment): Document;

  /**
   * Links the Contact `contactId` to the Document `id`, replaces the linked one, or removes the
   * link with `null`, in one transaction with an `update` entry.
   *
   * Linking copies the Contact's company, or its name without one, into `vendor`, over any text
   * there. The text stays when the link is removed and when the Contact is renamed or deleted
   * later. The Contact the Document already has writes nothing, so it does not copy again.
   *
   * To link, the transaction checks in this order: the Document is active, its Property is active,
   * the Contact is active. A Contact of another Property becomes a Contact for all, with an
   * `update` entry of its own (`requireLinkableContact`). Removing the link checks the Document
   * only, so a link to a Contact in the trash can be removed. Only `null` removes it.
   *
   * @returns The stored Document. No `Result`, since there is no input to validate.
   * @throws {EntityWriteRejectedError} `invalidId` (`document` or `contact`, `id`) for an ID that
   *   is no string. Nothing is written.
   * @throws {DatabaseError} `entity-not-found` or `entity-deleted` naming the `document`, its
   *   `property` or the `contact`; `unknown-enum-value` as `findById`. Nothing is written after
   *   either. `write-failed` or `rollback-failed` from the write transaction.
   */
  setContact(id: EntityId, contactId: EntityId | null): Document;

  /**
   * What deleting the Document `id` would take along, for the delete dialog: the count per table,
   * the Document not counted, tables without rows left out – its reminder and its links to Events
   * (`event_document`), never the Events themselves. The same selection as `moveToTrash`. Reads
   * only; a write in between can change the numbers.
   *
   * @throws {DatabaseError} `entity-not-found` or `entity-deleted` if the Document is missing or
   *   in the trash; `read-failed` if the driver throws.
   * @throws {EntityWriteRejectedError} `invalidId` before any SQL for an `id` that is no string.
   */
  countCascade(id: EntityId): CascadeCounts;

  /**
   * Moves the Document `id` and its cascade (see `countCascade`) to the trash in one write
   * transaction. Rows already in the trash stay in their own group. The stored file is not
   * touched: it stays needed until the Document is deleted for good (ADR-0026, point 4).
   *
   * @returns The counts of the rows taken along, as `countCascade` reports them.
   * @throws {DatabaseError} `entity-not-found` or `entity-deleted` if the Document is missing or
   *   already in the trash; nothing is written. `write-failed` or `rollback-failed` from the
   *   transaction.
   * @throws {EntityWriteRejectedError} `invalidId` before any SQL for an `id` that is no string.
   */
  moveToTrash(id: EntityId): CascadeCounts;

  /**
   * Restores the trash group of the Document `id` in one write transaction, exactly as
   * `TrashRepository.restore` does (ADR-0026, point 6). If its Room lies in another trash group,
   * the Document comes back without a Room, and `clearedAssignments` names the `room_id` cleared.
   * A link to an Event in the trash stays there and comes back with the Event (`movedLinkRows`).
   * Links to a Device or Contact stay as they are, also to one in the trash.
   *
   * @throws {DatabaseError} `entity-not-found` if `id` is no group root; `restore-blocked` (e.g.
   *   its Property lies in another trash group). Both with nothing written. `write-failed` or
   *   `rollback-failed` from the transaction.
   * @throws {EntityWriteRejectedError} `invalidId` before any SQL for an `id` that is no string.
   */
  restore(id: EntityId): RestoreOutcome;
}

/**
 * Facade: the Document repository over the write path of #47, the chain checks and the central
 * reads. Its one write of another table is `contact.property_id` (`requireLinkableContact`).
 */
export function createDocumentRepository(context: RepositoryContext): DocumentRepository {
  /** The active Documents whose `column` is `id`, in `LIST_ORDER`. */
  const listWhere = (column: ListColumn, id: EntityId): readonly Document[] => {
    refuseNonStringId('document', column.name, id);
    const rows = readRows('document', () =>
      context.db
        .select(entityColumns(document))
        .from(document)
        .where(whereActive(document, eq(column, id)))
        .orderBy(...LIST_ORDER)
        .all(),
    );
    return rows.map(toDocument);
  };

  return {
    create(id, input) {
      const checked = checkDocumentInput(input);
      if (!checked.ok) return checked;
      const fields = checked.value;
      const stored = writeTransaction(context, (writer) => {
        requireActiveDocumentAssignment(writer, fields);
        const vendor =
          fields.contactId === null
            ? fields.vendor
            : linkedVendor(writer, fields.contactId, fields.propertyId);
        return toDocument(insertEntity(writer, 'document', { id, ...fields, vendor }));
      });
      return { ok: true, value: stored };
    },

    findById(id) {
      refuseNonStringId('document', document.id.name, id);
      const [row] = readRows('document', () =>
        context.db
          .select(entityColumns(document))
          .from(document)
          .where(whereActive(document, eq(document.id, id)))
          .limit(1)
          .all(),
      );
      return row === undefined ? null : toDocument(row);
    },

    listByProperty: (propertyId) => listWhere(document.propertyId, propertyId),

    listByRoom: (roomId) => listWhere(document.roomId, roomId),

    listByDevice: (deviceId) => listWhere(document.deviceId, deviceId),

    listByContact: (contactId) => listWhere(document.contactId, contactId),

    sumInvoicesByContact(contactId) {
      const amounts = listWhere(document.contactId, contactId)
        .filter(({ kind }) => kind === 'invoice')
        .map(({ amountCents }) => amountCents);
      const known = amounts.filter((amount) => amount !== null);
      return {
        totalCents: known.reduce((total, amount) => total + amount, 0),
        withoutAmount: amounts.length - known.length,
      };
    },

    update(id, patch) {
      const checked = checkDocumentPatch(patch);
      if (!checked.ok) return checked;
      return writeTransaction<Result<Document, ValidationError<keyof DocumentPatch>>>(
        context,
        (writer) => {
          const days = checkPatchedDays(readActiveDocument(writer, id), checked.value);
          // Returned, not thrown: nothing was written, so there is nothing to roll back.
          if (!days.ok) return validationFailure([days]);
          const { row } = updateEntity(writer, 'document', id, checked.value);
          return { ok: true, value: toDocument(row) };
        },
      );
    },

    change(id, change) {
      const checked = checkDocumentPatch(change);
      if (!checked.ok) return checked;
      return writeTransaction<Result<Document, ValidationError<keyof DocumentPatch>>>(
        context,
        (writer) => {
          const stored = readActiveDocument(writer, id);
          const days = checkPatchedDays(stored, checked.value);
          // Returned, not thrown: nothing was written, so there is nothing to roll back.
          if (!days.ok) return validationFailure([days]);
          const { propertyId } = stored;
          const {
            roomId = stored.roomId,
            deviceId = stored.deviceId,
            contactId = stored.contactId,
          } = change;
          if (roomId !== stored.roomId || deviceId !== stored.deviceId) {
            requireActiveDocumentAssignment(writer, { propertyId, roomId, deviceId });
          }
          const values = { ...checked.value, roomId, deviceId, contactId };
          if (contactId !== null && contactId !== stored.contactId) {
            requireActiveProperty(writer, propertyId);
            values.vendor = linkedVendor(writer, contactId, propertyId);
          }
          return { ok: true, value: toDocument(updateEntity(writer, 'document', id, values).row) };
        },
      );
    },

    setAssignment(id, { roomId, deviceId }) {
      return writeTransaction(context, (writer) => {
        const { propertyId } = readActiveDocument(writer, id);
        requireActiveDocumentAssignment(writer, { propertyId, roomId, deviceId });
        return toDocument(updateEntity(writer, 'document', id, { roomId, deviceId }).row);
      });
    },

    setContact(id, contactId) {
      return writeTransaction(context, (writer) => {
        const stored = readActiveDocument(writer, id);
        // Strictly `null`: `undefined` reaches `readActiveRow` and is refused as `invalidId`.
        if (contactId === null) {
          return toDocument(updateEntity(writer, 'document', id, { contactId }).row);
        }
        requireActiveProperty(writer, stored.propertyId);
        const vendor = linkedVendor(writer, contactId, stored.propertyId);
        // Linked already: the text may be older than the Contact's name, or the user's own.
        if (contactId === stored.contactId) return stored;
        return toDocument(updateEntity(writer, 'document', id, { contactId, vendor }).row);
      });
    },

    ...trashEntryPoints(context, 'document'),
  };
}

/**
 * The active Document `id`, read first by every change, so one with a stored value this version
 * does not know is never changed (ADR-0059 §6).
 */
function readActiveDocument(writer: Writer, id: EntityId): Document {
  return toDocument(readActiveRow(writer, 'document', id));
}

/**
 * Checks the Contact for the link (`requireLinkableContact`) and returns what `vendor` gets: its
 * company, or its name without one.
 */
function linkedVendor(writer: Writer, contactId: EntityId, propertyId: EntityId): string {
  return vendorOfContact(requireLinkableContact(writer, contactId, propertyId));
}

/**
 * The stored row as a Document, its enum values checked against their lists (ADR-0011, point 10).
 * Called outside `readRows`, which would turn `unknown-enum-value` into `read-failed`.
 *
 * @throws {DatabaseError} `unknown-enum-value` naming the table, the row's ID and the column.
 */
function toDocument(row: SyncedRow<'document'>): Document {
  const location = { table: 'document', id: row.id };
  return {
    ...row,
    kind: readEnumValue({
      ...location,
      column: document.kind.name,
      value: row.kind,
      values: DOCUMENT_KINDS,
    }),
    fileType: readEnumValue({
      ...location,
      column: document.fileType.name,
      value: row.fileType,
      values: DOCUMENT_FILE_TYPES,
    }),
    currency: readEnumValue({
      ...location,
      column: document.currency.name,
      value: row.currency,
      values: CURRENCIES,
    }),
  };
}
