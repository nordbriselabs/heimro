import { asc, eq, isNull, sql } from 'drizzle-orm';
import {
  checkContactInput,
  checkContactPatch,
  CONTACT_TRADES,
  type Contact,
  type ContactInput,
  type ContactPatch,
} from '../entities/contact';
import type { Result, ValidationError } from '../entities/validation';
import { contact } from '../schema/records';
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
import { requireActiveProperty } from './chain';
import type { RepositoryContext } from './context';
import { entityColumns, readRows, whereActive } from './reads';
import { trashEntryPoints } from './trash-entry';

/**
 * Stores and reads Contacts: contractors and companies with their trade (spec F9, "Data model").
 * A Contact belongs to one Property or, with `propertyId` null, to all of them. Every read sees
 * active rows only; a Contact in the trash counts as not there.
 *
 * Every Contact returned has its stored `trade` checked (ADR-0011, point 10): a value this version
 * does not know fails the read with `unknown-enum-value` instead of being mapped to `'other'`, so
 * a later save cannot overwrite its meaning. Every read refuses an ID that is no string before
 * any SQL (`invalidId`, a programmer error).
 *
 * A Device links a Contact through `DeviceRepository.setContact`, a Document through
 * `DocumentRepository.setContact`; linking a Contact of another Property makes it a Contact for all
 * (`requireLinkableContact`). Deleting and restoring go through the soft-delete cascade of #1 with
 * the Contact as root (#470).
 */
export interface ContactRepository {
  /**
   * Checks `input` with the rules of #465 (`checkContactInput`) and stores the Contact under `id`,
   * with its `change_log` entry, in one transaction. With a `propertyId`, the transaction first
   * checks that this Property is there and not in the trash; left out or `null`, the Contact is
   * for all and no Property is read. Left-out optional fields are stored as `null`.
   *
   * `id` is a lowercase UUID v7 (ADR-0007) from the caller's `IdGenerator`, created before the
   * first try; a retry after a failed write passes the same one. Any other `id` is a programmer
   * error: inside the transaction, after the Property check, `insertEntity` refuses it
   * (`invalidId`) before its own statements; the transaction rolls back and nothing is written.
   *
   * @returns The stored Contact, or every invalid field; then nothing is read or written.
   * @throws {DatabaseError} `entity-not-found` or `entity-deleted` naming the `property`; nothing
   *   is written. `entity-exists` if `id` is stored already, active or in the trash: after a
   *   retry, the first try landed, so no second Contact is created. `write-failed` or
   *   `rollback-failed` from the write transaction.
   */
  create(id: EntityId, input: ContactInput): Result<Contact, ValidationError<keyof ContactInput>>;

  /**
   * The active Contact `id`, of a Property or for all; null if there is none or it is in the
   * trash.
   *
   * @throws {DatabaseError} `read-failed` if the driver throws; `unknown-enum-value` for a stored
   *   `trade` this version does not know.
   * @throws {EntityWriteRejectedError} `invalidId` naming the compared column, before any SQL,
   *   for an ID that is no string (a programmer error). Any string passes: older IDs stay readable.
   */
  findById(id: EntityId): Contact | null;

  /**
   * The Contacts the Property `propertyId` can use: its own active ones and the active ones for
   * all (`property_id` null), in one list. Never a Contact of another Property, never one in the
   * trash.
   *
   * The order is fixed: oldest first, by `created_at`, then by `id` so equal times keep one
   * order; the Property's own Contacts and those for all are not grouped. It does not follow the
   * name: SQLite would compare names byte by byte ("Zimmerei" before "Ärmel"), so a list by name
   * is sorted by the app with the user's locale.
   *
   * The Property itself is not checked: for one that is missing or in the trash, the list holds
   * the Contacts for all, plus the still active Contacts of a Property in the trash.
   *
   * @throws {DatabaseError} as `findById`; one Contact with an unknown stored `trade` fails the
   *   whole list.
   * @throws {EntityWriteRejectedError} `invalidId` (`contact`, `property_id`), before any SQL, for
   *   an ID that is no string, `null` included: there is no list of the Contacts for all alone.
   */
  listByProperty(propertyId: EntityId): readonly Contact[];

  /**
   * Checks the given fields of `patch` with the rules of `create` and changes them in one
   * transaction, with an `update` entry naming the changed columns. Only the fields of
   * `ContactPatch` change; other keys are dropped, so `property_id` stays as stored: a Contact of
   * a Property stays there, and a Contact for all stays for all. A patch that changes no value
   * writes nothing, no row and no entry. Like every `update`, it checks only the row itself, not
   * its Property.
   *
   * @returns The stored Contact, or every invalid field; then nothing is read or written.
   * @throws {DatabaseError} `entity-not-found` or `entity-deleted` if `id` is missing or in the
   *   trash; `unknown-enum-value` if the stored `trade` is one this version does not know, even if
   *   `patch` sets a known one. Nothing is written after either. `write-failed` or
   *   `rollback-failed` from the write transaction.
   */
  update(id: EntityId, patch: ContactPatch): Result<Contact, ValidationError<keyof ContactPatch>>;

  /**
   * What deleting the Contact `id` would take along, for the delete dialog: nothing today, so an
   * empty object. Its Devices, Documents and Events are linked, not placed below it. The same
   * selection as `moveToTrash`. Reads only.
   *
   * @throws {DatabaseError} `entity-not-found` or `entity-deleted` if the Contact is missing or in
   *   the trash; `read-failed` if the driver throws.
   * @throws {EntityWriteRejectedError} `invalidId` before any SQL for an `id` that is no string.
   */
  countCascade(id: EntityId): CascadeCounts;

  /**
   * Moves the Contact `id` to the trash in one write transaction, as a trash group of its own.
   * Devices, Documents and Events keep `contact_id`, and Documents the company name in `vendor`;
   * only the purge clears `contact_id`, and it leaves `vendor` (ADR-0026, point 2). The stored
   * `trade` is not checked, and is kept.
   *
   * @returns The counts of the rows taken along, as `countCascade` reports them.
   * @throws {DatabaseError} `entity-not-found` or `entity-deleted` if the Contact is missing or
   *   already in the trash; nothing is written. `write-failed` or `rollback-failed` from the
   *   transaction.
   * @throws {EntityWriteRejectedError} `invalidId` before any SQL for an `id` that is no string.
   */
  moveToTrash(id: EntityId): CascadeCounts;

  /**
   * Restores the trash group of the Contact `id` in one write transaction, exactly as
   * `TrashRepository.restore` does (ADR-0026, point 6): whatever still names it is linked again.
   * If its Property lies in another trash group, the Contact comes back for all, and
   * `clearedAssignments` names the `property_id` cleared.
   *
   * @throws {DatabaseError} `entity-not-found` if `id` is no group root, with nothing written.
   *   `write-failed` or `rollback-failed` from the transaction.
   * @throws {EntityWriteRejectedError} `invalidId` before any SQL for an `id` that is no string.
   */
  restore(id: EntityId): RestoreOutcome;
}

/** Facade: the Contact repository over the write path of #47 and the central reads. */
export function createContactRepository(context: RepositoryContext): ContactRepository {
  return {
    create(id, input) {
      const checked = checkContactInput(input);
      if (!checked.ok) return checked;
      const fields = checked.value;
      const stored = writeTransaction(context, (writer) => {
        if (fields.propertyId !== null) requireActiveProperty(writer, fields.propertyId);
        return toContact(insertEntity(writer, 'contact', { id, ...fields }));
      });
      return { ok: true, value: stored };
    },

    findById(id) {
      refuseNonStringId('contact', contact.id.name, id);
      const [row] = readRows('contact', () =>
        context.db
          .select(entityColumns(contact))
          .from(contact)
          .where(whereActive(contact, eq(contact.id, id)))
          .limit(1)
          .all(),
      );
      return row === undefined ? null : toContact(row);
    },

    listByProperty(propertyId) {
      refuseNonStringId('contact', contact.propertyId.name, propertyId);
      // A `sql` template, not `or()`, whose type allows `undefined`. `whereActive` puts the
      // condition in parentheses, so its `or` cannot widen the trash filter.
      const ofPropertyOrForAll = sql`${eq(contact.propertyId, propertyId)} or ${isNull(contact.propertyId)}`;
      const rows = readRows('contact', () =>
        context.db
          .select(entityColumns(contact))
          .from(contact)
          .where(whereActive(contact, ofPropertyOrForAll))
          .orderBy(asc(contact.createdAt), asc(contact.id))
          .all(),
      );
      return rows.map(toContact);
    },

    update(id, patch) {
      const checked = checkContactPatch(patch);
      if (!checked.ok) return checked;
      const stored = writeTransaction(context, (writer) => {
        // First, so a Contact whose stored trade this version does not know is never changed.
        toContact(readActiveRow(writer, 'contact', id));
        return toContact(updateEntity(writer, 'contact', id, checked.value).row);
      });
      return { ok: true, value: stored };
    },

    ...trashEntryPoints(context, 'contact'),
  };
}

/**
 * The stored row as a Contact, its `trade` checked against `CONTACT_TRADES` (ADR-0011, point 10).
 * Called outside `readRows`, which would turn `unknown-enum-value` into `read-failed`.
 *
 * @throws {DatabaseError} `unknown-enum-value` naming the table, the row's ID and `trade`.
 */
function toContact(row: SyncedRow<'contact'>): Contact {
  const trade = readEnumValue({
    table: 'contact',
    id: row.id,
    column: contact.trade.name,
    value: row.trade,
    values: CONTACT_TRADES,
  });
  return { ...row, trade };
}
