import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Contact, ContactInput, ContactPatch } from '../entities/contact';
import { changeLog } from '../schema/change-log';
import { contact } from '../schema/records';
import type { EntityId } from '../sync';
import { openMigratedDatabase, type MigratedTestDatabase } from '../testing/migrated-database';
import {
  asStoredRow,
  databaseErrorOf,
  failChangeLogInserts,
  NON_STRING_IDS,
  rejectionOf,
  steppingClock,
  TEST_START,
  trashRow,
  valueOf,
  type SteppingClock,
} from '../testing/repository-test-kit';
import { createContactRepository, type ContactRepository } from './contact-repository';
import type { RepositoryContext } from './context';
import { createPropertyRepository } from './property-repository';

// Synthetic data only.
const PROPERTY_ID = '019a8f3c-5e2b-7d41-9c3a-000000000001';
const OTHER_PROPERTY_ID = '019a8f3c-5e2b-7d41-9c3a-000000000002';
const CONTACT_A = '019a8f3c-5e2b-7d41-9c3a-0000000000c1';
const CONTACT_B = '019a8f3c-5e2b-7d41-9c3a-0000000000c2';
const CONTACT_C = '019a8f3c-5e2b-7d41-9c3a-0000000000c3';
const CONTACT_D = '019a8f3c-5e2b-7d41-9c3a-0000000000c4';
const CONTACT_E = '019a8f3c-5e2b-7d41-9c3a-0000000000c5';
const MISSING_ID = '019a8f3c-5e2b-7d41-9c3a-0000000000ff';

describe('ContactRepository', () => {
  let opened: MigratedTestDatabase;
  let clock: SteppingClock;
  let context: RepositoryContext;
  let contacts: ContactRepository;

  /** The contacts and the log as stored; the seeded properties do not change. */
  const contents = () => ({
    contacts: opened.database.select().from(contact).all(),
    changeLog: opened.database.select().from(changeLog).all(),
  });

  /** Creates a contact of PROPERTY unless `input` says otherwise, and returns it as stored. */
  const addContact = (id: EntityId, input: Partial<ContactInput> = {}): Contact =>
    valueOf(
      contacts.create(id, {
        propertyId: PROPERTY_ID,
        name: 'Erika Beispiel',
        trade: 'electrical',
        ...input,
      }),
    );

  /** Stores a contact with `trade` past the write helpers, as a newer app version could have. */
  const seedStoredTrade = (id: EntityId, trade: string): void => {
    opened.client
      .prepare(
        `INSERT INTO contact (id, property_id, name, trade, created_at, updated_at)
         VALUES (?, ?, 'Synthetic contact', ?, ?, ?)`,
      )
      .run(id, PROPERTY_ID, trade, TEST_START, TEST_START);
  };

  beforeEach(() => {
    opened = openMigratedDatabase();
    clock = steppingClock();
    context = { db: opened.database, clock, deviceId: opened.deviceId };
    contacts = createContactRepository(context);
    const properties = createPropertyRepository(context);
    valueOf(properties.create(PROPERTY_ID, { name: 'Haus am See' }));
    valueOf(properties.create(OTHER_PROPERTY_ID, { name: 'Gartenhaus' }));
  });

  afterEach(() => {
    if (opened.client.open) opened.client.close();
  });

  describe('create', () => {
    it('stores the cleaned contact of a property, with its insert entry', () => {
      const readingsBefore = clock.readings.length;

      const stored = valueOf(
        contacts.create(CONTACT_A, {
          propertyId: PROPERTY_ID,
          name: ' Erika\r\nBeispiel ',
          company: ' Beispiel Elektro GmbH ',
          trade: 'electrical',
          phone: ' +49 30 0000000 ',
          email: ' erika@beispiel.example ',
          website: ' https://beispiel.example ',
          note: ' Zeile 1\nZeile 2 ',
        }),
      );

      // One clock reading, the transaction's: its time is on the row and on the entry.
      expect(clock.readings).toHaveLength(readingsBefore + 1);
      const writtenAt = clock.readings.at(-1);
      expect(stored).toEqual({
        id: CONTACT_A,
        propertyId: PROPERTY_ID,
        name: 'Erika Beispiel',
        company: 'Beispiel Elektro GmbH',
        trade: 'electrical',
        phone: '+49 30 0000000',
        email: 'erika@beispiel.example',
        website: 'https://beispiel.example',
        note: 'Zeile 1\nZeile 2',
        createdAt: writtenAt,
        updatedAt: writtenAt,
        deletedAt: null,
      });
      expect(contents().contacts).toEqual([asStoredRow(stored)]);
      expect(contents().changeLog.at(-1)).toEqual({
        id: 3,
        entity: 'contact',
        entityId: CONTACT_A,
        op: 'insert',
        changedFields: null,
        changedAt: writtenAt,
        deviceId: opened.deviceId,
        syncedAt: null,
      });
    });

    it.each([
      ['left out', {}],
      ['null', { propertyId: null }],
    ])('stores a contact for all with property_id NULL when propertyId is %s', (_case, owner) => {
      const stored = valueOf(
        contacts.create(CONTACT_A, { name: 'Erika Beispiel', trade: 'other', ...owner }),
      );

      expect(stored).toMatchObject({
        propertyId: null,
        company: null,
        phone: null,
        email: null,
        website: null,
        note: null,
      });
      expect(contents().contacts).toEqual([asStoredRow(stored)]);
    });

    it('refuses a missing property with entity-not-found naming it, and writes nothing', () => {
      const before = contents();

      const error = databaseErrorOf(() => addContact(CONTACT_A, { propertyId: MISSING_ID }));

      expect(error.detail).toEqual({
        code: 'entity-not-found',
        entity: 'property',
        id: MISSING_ID,
      });
      expect(contents()).toEqual(before);
      expect(opened.client.inTransaction).toBe(false);
    });

    it('refuses a property in the trash with entity-deleted naming it, and writes nothing', () => {
      trashRow(context, 'property', PROPERTY_ID);
      const before = contents();

      const error = databaseErrorOf(() => addContact(CONTACT_A));

      expect(error.detail).toEqual({ code: 'entity-deleted', entity: 'property', id: PROPERTY_ID });
      expect(contents()).toEqual(before);
      expect(opened.client.inTransaction).toBe(false);
    });

    it('stores a contact for all while every property is in the trash', () => {
      trashRow(context, 'property', PROPERTY_ID);
      trashRow(context, 'property', OTHER_PROPERTY_ID);

      expect(addContact(CONTACT_A, { propertyId: null }).propertyId).toBeNull();
    });

    it('names every invalid field before it reads the property, and writes nothing', () => {
      const before = contents();
      const readingsBefore = clock.readings.length;

      const result = contacts.create(CONTACT_A, {
        propertyId: MISSING_ID,
        name: '',
        company: 'a'.repeat(121),
        trade: 'gardening',
        phone: '1'.repeat(81),
        email: 'a'.repeat(255),
        website: 'a'.repeat(2_001),
        note: 'a'.repeat(5_001),
      } as unknown as ContactInput);

      expect(result).toEqual({
        ok: false,
        error: {
          kind: 'validation',
          issues: [
            { field: 'name', code: 'required' },
            { field: 'company', code: 'tooLong', max: 120, actual: 121 },
            expect.objectContaining({ field: 'trade', code: 'unknownValue' }),
            { field: 'phone', code: 'tooLong', max: 80, actual: 81 },
            { field: 'email', code: 'tooLong', max: 254, actual: 255 },
            { field: 'website', code: 'tooLong', max: 2_000, actual: 2_001 },
            { field: 'note', code: 'tooLong', max: 5_000, actual: 5_001 },
          ],
        },
      });
      expect(contents()).toEqual(before);
      expect(clock.readings).toHaveLength(readingsBefore);
    });

    it('turns a retry with the same id into entity-exists, so the contact is stored once', () => {
      addContact(CONTACT_A);
      const before = contents();

      const error = databaseErrorOf(() => addContact(CONTACT_A, { name: 'Erika Beispiel' }));

      expect(error.detail).toEqual({ code: 'entity-exists', entity: 'contact', id: CONTACT_A });
      expect(contents()).toEqual(before);
      expect(opened.client.inTransaction).toBe(false);
    });

    it('turns a retry into entity-exists also when the first contact is in the trash', () => {
      addContact(CONTACT_A);
      trashRow(context, 'contact', CONTACT_A);
      const before = contents();

      const error = databaseErrorOf(() => addContact(CONTACT_A));

      expect(error.detail).toEqual({ code: 'entity-exists', entity: 'contact', id: CONTACT_A });
      expect(contents()).toEqual(before);
    });

    it.each([
      ['an empty id', ''],
      ['an uppercase id', CONTACT_A.toUpperCase()],
      ['a UUID v4', '0b7f2c1e-4d3a-4f6b-9c2d-8e1f0a3b5c7d'],
    ])('refuses %s as invalidId: nothing written, no open transaction', (_case, id) => {
      const before = contents();

      const error = rejectionOf(() => addContact(id));

      expect(error).toMatchObject({ code: 'invalidId', entity: 'contact', column: 'id' });
      expect(contents()).toEqual(before);
      expect(opened.client.inTransaction).toBe(false);
    });

    it('leaves neither the row nor its entry when writing the entry fails', () => {
      const before = contents();
      failChangeLogInserts(opened.client);

      const error = databaseErrorOf(() => addContact(CONTACT_A));

      expect(error.detail).toEqual({
        code: 'write-failed',
        step: 'statement',
        reason: 'error',
        entity: 'change_log',
      });
      expect(contents()).toEqual(before);
      expect(opened.client.inTransaction).toBe(false);
    });
  });

  describe('findById', () => {
    it('returns the active contact as stored, of a property and for all', () => {
      const ofProperty = addContact(CONTACT_A);
      const forAll = addContact(CONTACT_B, { propertyId: null });

      expect(contacts.findById(CONTACT_A)).toEqual(ofProperty);
      expect(contacts.findById(CONTACT_B)).toEqual(forAll);
    });

    it('returns null for a missing id and for a contact in the trash', () => {
      addContact(CONTACT_A);
      trashRow(context, 'contact', CONTACT_A);

      expect(contacts.findById(MISSING_ID)).toBeNull();
      expect(contacts.findById(CONTACT_A)).toBeNull();
    });

    it('throws read-failed if the driver throws', () => {
      opened.client.close();

      const error = databaseErrorOf(() => contacts.findById(CONTACT_A));

      expect(error.detail).toEqual({ code: 'read-failed', entity: 'contact' });
    });

    it('throws unknown-enum-value, not read-failed, for a stored trade it does not know', () => {
      seedStoredTrade(CONTACT_A, 'gardening');

      const error = databaseErrorOf(() => contacts.findById(CONTACT_A));

      expect(error.detail).toEqual({
        code: 'unknown-enum-value',
        table: 'contact',
        id: CONTACT_A,
        column: 'trade',
      });
    });

    it.each(NON_STRING_IDS)('refuses %s as invalidId before any SQL', (_case, id) => {
      // With the connection closed, any query would be read-failed.
      opened.client.close();

      const error = rejectionOf(() => contacts.findById(id as EntityId));

      expect(error).toMatchObject({ code: 'invalidId', entity: 'contact', column: 'id' });
    });
  });

  describe('listByProperty', () => {
    it('lists the contacts of the property and those for all, oldest first', () => {
      const forAll = addContact(CONTACT_C, { propertyId: null, name: 'Zimmerei Beispiel' });
      const own = addContact(CONTACT_B, { name: 'Anton Beispiel' });
      addContact(CONTACT_D, { propertyId: OTHER_PROPERTY_ID });
      const later = addContact(CONTACT_A, { name: 'Malerei Beispiel', trade: 'painting' });

      // By creation, neither by name nor by ID, and the two kinds mixed.
      expect(contacts.listByProperty(PROPERTY_ID)).toEqual([forAll, own, later]);
    });

    it('never lists a contact of another property', () => {
      const foreign = addContact(CONTACT_A, { propertyId: OTHER_PROPERTY_ID });

      expect(contacts.listByProperty(PROPERTY_ID)).toEqual([]);
      expect(contacts.listByProperty(OTHER_PROPERTY_ID)).toEqual([foreign]);
    });

    it('never lists a contact in the trash, of the property or for all', () => {
      addContact(CONTACT_A);
      addContact(CONTACT_B, { propertyId: null });
      const kept = addContact(CONTACT_C);
      const keptForAll = addContact(CONTACT_D, { propertyId: null });
      addContact(CONTACT_E, { propertyId: OTHER_PROPERTY_ID });
      trashRow(context, 'contact', CONTACT_A);
      trashRow(context, 'contact', CONTACT_B);
      trashRow(context, 'contact', CONTACT_E);

      expect(contacts.listByProperty(PROPERTY_ID)).toEqual([kept, keptForAll]);
      expect(contacts.listByProperty(OTHER_PROPERTY_ID)).toEqual([keptForAll]);
    });

    it('orders contacts created at the same time by id', () => {
      const sameTime = new Date(TEST_START);
      contacts = createContactRepository({ ...context, clock: { now: () => sameTime } });
      const second = addContact(CONTACT_B, { propertyId: null });
      const first = addContact(CONTACT_A);

      expect(contacts.listByProperty(PROPERTY_ID)).toEqual([first, second]);
    });

    it('lists only the contacts for all for a property that is missing', () => {
      addContact(CONTACT_A);
      const forAll = addContact(CONTACT_B, { propertyId: null });

      expect(contacts.listByProperty(MISSING_ID)).toEqual([forAll]);
    });

    it('is empty without contacts', () => {
      expect(contacts.listByProperty(PROPERTY_ID)).toEqual([]);
    });

    it('throws read-failed if the driver throws', () => {
      opened.client.close();

      const error = databaseErrorOf(() => contacts.listByProperty(PROPERTY_ID));

      expect(error.detail).toEqual({ code: 'read-failed', entity: 'contact' });
    });

    it('throws unknown-enum-value, not read-failed, for a stored trade it does not know', () => {
      addContact(CONTACT_A);
      seedStoredTrade(CONTACT_B, 'gardening');

      const error = databaseErrorOf(() => contacts.listByProperty(PROPERTY_ID));

      expect(error.detail).toEqual({
        code: 'unknown-enum-value',
        table: 'contact',
        id: CONTACT_B,
        column: 'trade',
      });
    });

    it.each<readonly [string, unknown]>([
      ...NON_STRING_IDS,
      ['null', null],
      ['undefined', undefined],
    ])('refuses %s as invalidId before any SQL', (_case, id) => {
      // With the connection closed, any query would be read-failed.
      opened.client.close();

      const error = rejectionOf(() => contacts.listByProperty(id as EntityId));

      expect(error).toMatchObject({
        code: 'invalidId',
        entity: 'contact',
        column: 'property_id',
      });
    });
  });

  describe('update', () => {
    let created: Contact;

    beforeEach(() => {
      created = addContact(CONTACT_A, { company: 'Beispiel Elektro GmbH', phone: '030 0000000' });
    });

    it('changes the given fields cleaned and logs the changed columns', () => {
      const updated = valueOf(
        contacts.update(CONTACT_A, {
          name: ' Erika\tMuster ',
          company: null,
          trade: 'heating',
          phone: ' 030 1111111 ',
          email: ' erika@muster.example ',
          website: ' muster.example ',
          note: ' Ruft zur\u00fcck\n',
        }),
      );

      const writtenAt = clock.readings.at(-1);
      expect(updated).toEqual({
        ...created,
        name: 'Erika Muster',
        company: null,
        trade: 'heating',
        phone: '030 1111111',
        email: 'erika@muster.example',
        website: 'muster.example',
        note: 'Ruft zur\u00fcck',
        updatedAt: writtenAt,
      });
      expect(contents().contacts).toEqual([asStoredRow(updated)]);
      expect(contents().changeLog.at(-1)).toMatchObject({
        entity: 'contact',
        entityId: CONTACT_A,
        op: 'update',
        // Sorted by column name, as the write helpers log them.
        changedFields: '["company","email","name","note","phone","trade","website"]',
        changedAt: writtenAt,
      });
    });

    it('keeps a left-out field and clears an optional one with null', () => {
      const updated = valueOf(contacts.update(CONTACT_A, { phone: null }));

      expect(updated).toMatchObject({
        name: 'Erika Beispiel',
        company: 'Beispiel Elektro GmbH',
        phone: null,
      });
      expect(contents().changeLog.at(-1)?.changedFields).toBe('["phone"]');
    });

    it('writes nothing for a patch that changes no value', () => {
      const before = contents();
      const unchanged: ContactPatch = {
        name: ' Erika Beispiel ',
        company: 'Beispiel Elektro GmbH',
        trade: 'electrical',
        phone: '030 0000000',
        email: ' ',
        website: null,
        note: '',
      };

      expect(valueOf(contacts.update(CONTACT_A, unchanged))).toEqual(created);
      expect(valueOf(contacts.update(CONTACT_A, {}))).toEqual(created);
      expect(contents()).toEqual(before);
    });

    it.each([
      ['to another property', OTHER_PROPERTY_ID],
      ['to all', null],
    ])('never moves a contact %s: property_id stays as stored', (_case, propertyId) => {
      const patch = { name: 'Erika Muster', propertyId };

      const updated = valueOf(contacts.update(CONTACT_A, patch as ContactPatch));

      expect(updated).toMatchObject({ propertyId: PROPERTY_ID, name: 'Erika Muster' });
      expect(contents().changeLog.at(-1)?.changedFields).toBe('["name"]');
    });

    it('keeps a contact for all for all', () => {
      addContact(CONTACT_B, { propertyId: null });
      const patch = { phone: '030 2222222', propertyId: PROPERTY_ID };

      const updated = valueOf(contacts.update(CONTACT_B, patch as ContactPatch));

      expect(updated).toMatchObject({ propertyId: null, phone: '030 2222222' });
    });

    it('changes a contact whose property is in the trash: an update checks only the row itself', () => {
      trashRow(context, 'property', PROPERTY_ID);

      expect(valueOf(contacts.update(CONTACT_A, { note: 'Neu' }))).toMatchObject({ note: 'Neu' });
    });

    it('names every invalid field and writes nothing', () => {
      const before = contents();
      const readingsBefore = clock.readings.length;

      const result = contacts.update(CONTACT_A, {
        name: ' ',
        trade: 'gardening',
        email: 'a\u202Eb',
      } as unknown as ContactPatch);

      expect(result).toEqual({
        ok: false,
        error: {
          kind: 'validation',
          issues: [
            { field: 'name', code: 'required' },
            expect.objectContaining({ field: 'trade', code: 'unknownValue' }),
            { field: 'email', code: 'invalidCharacters', codePoints: [0x202e] },
          ],
        },
      });
      expect(contents()).toEqual(before);
      expect(clock.readings).toHaveLength(readingsBefore);
    });

    it.each([
      ['entity-not-found', MISSING_ID],
      ['entity-deleted', CONTACT_A],
    ])('throws %s and writes nothing', (code, id) => {
      trashRow(context, 'contact', CONTACT_A);
      const before = contents();

      const error = databaseErrorOf(() => contacts.update(id, { name: 'Erika Muster' }));

      expect(error.detail).toEqual({ code, entity: 'contact', id });
      expect(contents()).toEqual(before);
      expect(opened.client.inTransaction).toBe(false);
    });

    it('throws unknown-enum-value for a stored trade it does not know, even if the patch sets a known one, and writes nothing', () => {
      seedStoredTrade(CONTACT_B, 'gardening');
      const before = contents();

      const error = databaseErrorOf(() =>
        contacts.update(CONTACT_B, { trade: 'other', note: 'Neu' }),
      );

      expect(error.detail).toEqual({
        code: 'unknown-enum-value',
        table: 'contact',
        id: CONTACT_B,
        column: 'trade',
      });
      expect(contents()).toEqual(before);
      expect(opened.client.inTransaction).toBe(false);
    });

    it('leaves the row as it was when writing the entry fails', () => {
      const before = contents();
      failChangeLogInserts(opened.client);

      const error = databaseErrorOf(() => contacts.update(CONTACT_A, { name: 'Erika Muster' }));

      expect(error.detail).toMatchObject({ code: 'write-failed', entity: 'change_log' });
      expect(contents()).toEqual(before);
      expect(opened.client.inTransaction).toBe(false);
    });

    it.each(NON_STRING_IDS)('refuses %s as invalidId and writes nothing', (_case, id) => {
      const before = contents();

      const error = rejectionOf(() => contacts.update(id as EntityId, { name: 'Erika Muster' }));

      expect(error).toMatchObject({ code: 'invalidId', entity: 'contact', column: 'id' });
      expect(contents()).toEqual(before);
      expect(opened.client.inTransaction).toBe(false);
    });
  });
});
