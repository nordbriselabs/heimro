/**
 * The check of a `contact_id` link (Device "installed by", Document): a row links only a
 * Contact that is active and belongs to the row's Property or to all (`packages/home-core/CLAUDE.md`
 * → "Copied parent IDs and repository reads").
 *
 * A Contact of another Property is not refused (decision on #455, from #6 question 2): the link
 * makes it a Contact for all. Its `property_id` becomes NULL in the transaction of the link, so
 * the rule above holds for the stored result, and it shows up in every Property's list from then
 * on. It never goes back on its own: unlinking later leaves it for all.
 */
import { readActiveRow, updateEntity } from '../store/entity-writes';
import type { SyncedRow } from '../store/synced-tables';
import type { Writer } from '../store/transaction';
import type { EntityId } from '../sync';

/**
 * The Contact `contactId` is there and not in the trash, and a row of the Property `propertyId`
 * may link it. A Contact of another Property becomes a Contact for all: its `property_id` is set
 * to NULL with an `update` entry of its own, naming `property_id`. A Contact of `propertyId` or
 * for all is not written.
 *
 * Call it inside the write transaction that stores the link, before or after the linking row's
 * own write: if anything in that transaction fails, the rollback leaves the Contact as it was.
 * Only `property_id` is written, so the Contact's stored `trade` is not checked: a Contact whose
 * trade this version does not know can be linked and keeps that trade.
 *
 * @returns The Contact as stored after the call. Its `trade` is not checked.
 * @throws {EntityWriteRejectedError} `invalidId` (`contact`, `id`) before any statement for a
 *   `contactId` that is no string.
 * @throws {DatabaseError} `entity-not-found` or `entity-deleted` naming the `contact`; nothing is
 *   written and the Writer stays usable. `write-failed` for a driver error.
 */
export function requireLinkableContact(
  writer: Writer,
  contactId: EntityId,
  propertyId: EntityId,
): SyncedRow<'contact'> {
  const stored = readActiveRow(writer, 'contact', contactId);
  if (stored.propertyId === null || stored.propertyId === propertyId) return stored;
  return updateEntity(writer, 'contact', contactId, { propertyId: null }).row;
}
