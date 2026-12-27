import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { changeLog } from '../schema/change-log';
import { contact } from '../schema/records';
import { readActiveRow } from '../store/entity-writes';
import { writeTransaction } from '../store/transaction';
import type { EntityId } from '../sync';
import { openMigratedDatabase, type MigratedTestDatabase } from '../testing/migrated-database';
import {
  databaseErrorOf,
  NON_STRING_IDS,
  rejectionOf,
  steppingClock,
  trashRow,
} from '../testing/repository-test-kit';
import { contactRow, insertRow, propertyRow } from '../testing/trash-seed';
import { requireLinkableContact } from './contact-link';
import type { RepositoryContext } from './context';

// Synthetic data only.
const PROPERTY_ID = '019a8f3c-5e2b-7d41-9c3a-000000000001';
const OTHER_PROPERTY_ID = '019a8f3c-5e2b-7d41-9c3a-000000000002';
const OWN_CONTACT_ID = '019a8f3c-5e2b-7d41-9c3a-0000000000c1';
const GLOBAL_CONTACT_ID = '019a8f3c-5e2b-7d41-9c3a-0000000000c2';
const FOREIGN_CONTACT_ID = '019a8f3c-5e2b-7d41-9c3a-0000000000c3';
const MISSING_ID = '019a8f3c-5e2b-7d41-9c3a-0000000000ff';

describe('requireLinkableContact', () => {
  let opened: MigratedTestDatabase;
  let context: RepositoryContext;

  const contents = () => ({
    contacts: opened.database.select().from(contact).all(),
    changeLog: opened.database.select().from(changeLog).all(),
  });

  /** Checks the contact `contactId` for a link from PROPERTY, in a transaction of its own. */
  const link = (contactId: EntityId): void =>
    writeTransaction(context, (writer) => {
      const linked = requireLinkableContact(writer, contactId, PROPERTY_ID);
      expect(linked).toEqual(readActiveRow(writer, 'contact', contactId));
    });

  beforeEach(() => {
    opened = openMigratedDatabase();
    context = { db: opened.database, clock: steppingClock(), deviceId: opened.deviceId };
    insertRow(opened.database, 'property', propertyRow(PROPERTY_ID));
    insertRow(opened.database, 'property', propertyRow(OTHER_PROPERTY_ID));
    insertRow(opened.database, 'contact', contactRow(OWN_CONTACT_ID, PROPERTY_ID));
    insertRow(opened.database, 'contact', contactRow(GLOBAL_CONTACT_ID));
    insertRow(opened.database, 'contact', contactRow(FOREIGN_CONTACT_ID, OTHER_PROPERTY_ID));
  });

  afterEach(() => {
    opened.client.close();
  });

  it.each([
    ['of the property', OWN_CONTACT_ID],
    ['for all', GLOBAL_CONTACT_ID],
  ])('accepts a contact %s and writes nothing', (_case, contactId) => {
    const before = contents();

    link(contactId);

    expect(contents()).toEqual(before);
  });

  it('makes a contact of another property a contact for all, with one update entry', () => {
    const before = contents();

    link(FOREIGN_CONTACT_ID);

    const after = contents();
    expect(after.contacts.find((row) => row.id === FOREIGN_CONTACT_ID)).toMatchObject({
      propertyId: null,
      deletedAt: null,
    });
    expect(after.contacts.filter((row) => row.id !== FOREIGN_CONTACT_ID)).toEqual(
      before.contacts.filter((row) => row.id !== FOREIGN_CONTACT_ID),
    );
    expect(after.changeLog).toHaveLength(before.changeLog.length + 1);
    expect(after.changeLog.at(-1)).toMatchObject({
      entity: 'contact',
      entityId: FOREIGN_CONTACT_ID,
      op: 'update',
      changedFields: '["property_id"]',
    });
  });

  it('keeps a stored trade this version does not know', () => {
    // Past the write helpers, as a newer app version could have stored it.
    opened.client
      .prepare('UPDATE contact SET trade = ? WHERE id = ?')
      .run('gardening', FOREIGN_CONTACT_ID);

    link(FOREIGN_CONTACT_ID);

    expect(
      opened.client
        .prepare('SELECT trade, property_id FROM contact WHERE id = ?')
        .get(FOREIGN_CONTACT_ID),
    ).toEqual({ trade: 'gardening', property_id: null });
  });

  it('refuses a contact that is missing or in the trash, and writes nothing', () => {
    trashRow(context, 'contact', FOREIGN_CONTACT_ID);
    const before = contents();

    expect(databaseErrorOf(() => link(FOREIGN_CONTACT_ID)).detail).toEqual({
      code: 'entity-deleted',
      entity: 'contact',
      id: FOREIGN_CONTACT_ID,
    });
    expect(databaseErrorOf(() => link(MISSING_ID)).detail).toEqual({
      code: 'entity-not-found',
      entity: 'contact',
      id: MISSING_ID,
    });
    expect(contents()).toEqual(before);
  });

  it.each(NON_STRING_IDS)('refuses %s as invalidId', (_case, id) => {
    expect(rejectionOf(() => link(id as EntityId))).toMatchObject({
      code: 'invalidId',
      entity: 'contact',
      column: 'id',
    });
  });
});
