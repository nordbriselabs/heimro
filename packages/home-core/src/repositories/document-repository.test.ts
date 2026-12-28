import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Document, DocumentInput, DocumentPatch } from '../entities/document';
import { CURRENCIES } from '../entities/money';
import { changeLog } from '../schema/change-log';
import { contact, document } from '../schema/records';
import type { EntityId } from '../sync';
import { failingWhen, sqliteDriverError } from '../testing/failing-database';
import { openMigratedDatabase, type MigratedTestDatabase } from '../testing/migrated-database';
import {
  asStoredRow,
  databaseErrorOf,
  errorOf,
  failChangeLogInserts,
  NON_STRING_IDS,
  rejectionOf,
  steppingClock,
  trashRow,
  valueOf,
  type SteppingClock,
} from '../testing/repository-test-kit';
import {
  contactRow,
  deviceRow,
  documentRow,
  floorRow,
  insertRow,
  propertyRow,
  roomRow,
  setColumn,
} from '../testing/trash-seed';
import type { RepositoryContext } from './context';
import { createDocumentRepository, type DocumentRepository } from './document-repository';

// Synthetic data only. The chain: PROPERTY > FLOOR > ROOM and SECOND_ROOM; OTHER_PROPERTY >
// FOREIGN_FLOOR > FOREIGN_ROOM. The devices: BOILER (ROOM), WASHER (SECOND_ROOM), METER (PROPERTY,
// no room), FOREIGN_DEVICE (OTHER_PROPERTY, no room). The contacts: COMPANY (PROPERTY, with a
// company), PERSON (for all, no company), FOREIGN_CONTACT (OTHER_PROPERTY).
const PROPERTY = '019a8f3c-5e2b-7d41-9c3a-000000000001';
const OTHER_PROPERTY = '019a8f3c-5e2b-7d41-9c3a-000000000002';
const FLOOR = '019a8f3c-5e2b-7d41-9c3a-000000000011';
const FOREIGN_FLOOR = '019a8f3c-5e2b-7d41-9c3a-000000000012';
const ROOM = '019a8f3c-5e2b-7d41-9c3a-000000000031';
const SECOND_ROOM = '019a8f3c-5e2b-7d41-9c3a-000000000032';
const FOREIGN_ROOM = '019a8f3c-5e2b-7d41-9c3a-000000000033';
const COMPANY = '019a8f3c-5e2b-7d41-9c3a-0000000000c1';
const PERSON = '019a8f3c-5e2b-7d41-9c3a-0000000000c2';
const FOREIGN_CONTACT = '019a8f3c-5e2b-7d41-9c3a-0000000000c3';
const BOILER = '019a8f3c-5e2b-7d41-9c3a-0000000000d1';
const WASHER = '019a8f3c-5e2b-7d41-9c3a-0000000000d2';
const METER = '019a8f3c-5e2b-7d41-9c3a-0000000000d3';
const FOREIGN_DEVICE = '019a8f3c-5e2b-7d41-9c3a-0000000000d4';
const DOC_A = '019a8f3c-5e2b-7d41-9c3a-0000000000e1';
const DOC_B = '019a8f3c-5e2b-7d41-9c3a-0000000000e2';
const DOC_C = '019a8f3c-5e2b-7d41-9c3a-0000000000e3';
const DOC_D = '019a8f3c-5e2b-7d41-9c3a-0000000000e4';
const DOC_E = '019a8f3c-5e2b-7d41-9c3a-0000000000e5';
const MISSING = '019a8f3c-5e2b-7d41-9c3a-0000000000ff';

const MISMATCH = { code: 'assignment-mismatch', entity: 'document' };

describe('DocumentRepository', () => {
  let opened: MigratedTestDatabase;
  let clock: SteppingClock;
  let context: RepositoryContext;
  let documents: DocumentRepository;

  /** The documents, the contacts and the log as stored; the seeded chain does not change. */
  const contents = () => ({
    documents: opened.database.select().from(document).all(),
    contacts: opened.database.select().from(contact).all(),
    changeLog: opened.database.select().from(changeLog).all(),
  });

  /** The stored `property_id` of the contact `id`. */
  const contactPropertyOf = (id: EntityId): string | null | undefined =>
    contents().contacts.find((row) => row.id === id)?.propertyId;

  /** The log entries written since `before`, reduced to what a test compares. */
  const entriesSince = (before: ReturnType<typeof contents>) =>
    contents()
      .changeLog.slice(before.changeLog.length)
      .map(({ entity, entityId, op, changedFields, changedAt }) => ({
        entity,
        entityId,
        op,
        changedFields,
        changedAt,
      }));

  /** A document of PROPERTY with a title and a file; `input` changes or adds fields. */
  const documentInput = (input: Partial<DocumentInput> = {}): DocumentInput => ({
    propertyId: PROPERTY,
    title: 'Rechnung',
    filePath: 'document/a.pdf',
    fileType: 'pdf',
    ...input,
  });

  /** Creates `documentInput(input)` under `id` and returns the stored Document. */
  const addDocument = (id: EntityId, input: Partial<DocumentInput> = {}): Document =>
    valueOf(documents.create(id, documentInput(input)));

  /** Runs `write`, which must throw, and checks that it left the database as it was. */
  const expectNothingWritten = (write: () => unknown): Error => {
    const before = contents();
    const error = errorOf(write, Error);
    expect(contents()).toEqual(before);
    expect(opened.client.inTransaction).toBe(false);
    return error;
  };

  /** Makes every later change of a `document` row fail, after the statements before it ran. */
  const failDocumentWrites = (): void => {
    opened.client.exec(
      `CREATE TEMP TRIGGER fail_document_insert BEFORE INSERT ON document
       BEGIN SELECT RAISE(ABORT, 'synthetic document failure'); END;
       CREATE TEMP TRIGGER fail_document_update BEFORE UPDATE ON document
       BEGIN SELECT RAISE(ABORT, 'synthetic document failure'); END`,
    );
  };

  beforeEach(() => {
    opened = openMigratedDatabase();
    clock = steppingClock();
    context = { db: opened.database, clock, deviceId: opened.deviceId };
    documents = createDocumentRepository(context);
    const db = opened.database;
    insertRow(db, 'property', propertyRow(PROPERTY));
    insertRow(db, 'property', propertyRow(OTHER_PROPERTY));
    insertRow(db, 'floor', floorRow(FLOOR, PROPERTY));
    insertRow(db, 'floor', floorRow(FOREIGN_FLOOR, OTHER_PROPERTY));
    insertRow(db, 'room', roomRow(ROOM, FLOOR));
    insertRow(db, 'room', roomRow(SECOND_ROOM, FLOOR));
    insertRow(db, 'room', roomRow(FOREIGN_ROOM, FOREIGN_FLOOR));
    insertRow(db, 'contact', { ...contactRow(COMPANY, PROPERTY), company: 'Beispiel GmbH' });
    insertRow(db, 'contact', { ...contactRow(PERSON), name: 'Erika Beispiel' });
    insertRow(db, 'contact', contactRow(FOREIGN_CONTACT, OTHER_PROPERTY));
    insertRow(db, 'device', deviceRow(BOILER, { propertyId: PROPERTY, roomId: ROOM }));
    insertRow(db, 'device', deviceRow(WASHER, { propertyId: PROPERTY, roomId: SECOND_ROOM }));
    insertRow(db, 'device', deviceRow(METER, { propertyId: PROPERTY }));
    insertRow(db, 'device', deviceRow(FOREIGN_DEVICE, { propertyId: OTHER_PROPERTY }));
  });

  afterEach(() => {
    if (opened.client.open) opened.client.close();
  });

  describe('create', () => {
    it('stores a document as given, cleaned, with one clock reading and its insert entry', () => {
      const before = contents();
      const readingsBefore = clock.readings.length;

      const stored = addDocument(DOC_A, {
        roomId: ROOM,
        deviceId: BOILER,
        title: ' Rechnung Heizung\n',
        kind: 'invoice',
        vendor: ' Muster AG ',
        date: '2024-03-01',
        amountCents: 129_900,
        warrantyUntil: '2026-03-01',
      });

      expect(clock.readings).toHaveLength(readingsBefore + 1);
      const writtenAt = clock.readings.at(-1);
      expect(stored).toEqual({
        id: DOC_A,
        propertyId: PROPERTY,
        roomId: ROOM,
        deviceId: BOILER,
        contactId: null,
        title: 'Rechnung Heizung',
        kind: 'invoice',
        vendor: 'Muster AG',
        date: '2024-03-01',
        amountCents: 129_900,
        currency: 'EUR',
        warrantyUntil: '2026-03-01',
        filePath: 'document/a.pdf',
        fileType: 'pdf',
        createdAt: writtenAt,
        updatedAt: writtenAt,
        deletedAt: null,
      });
      expect(contents().documents).toEqual([asStoredRow(stored)]);
      expect(entriesSince(before)).toEqual([
        {
          entity: 'document',
          entityId: DOC_A,
          op: 'insert',
          changedFields: null,
          changedAt: writtenAt,
        },
      ]);
    });

    it('stores the kind other and nulls for what is left out', () => {
      expect(addDocument(DOC_A)).toMatchObject({
        roomId: null,
        deviceId: null,
        contactId: null,
        kind: 'other',
        vendor: null,
        date: null,
        amountCents: null,
        warrantyUntil: null,
      });
    });

    it('names every invalid field before it reads anything, and writes nothing', () => {
      const before = contents();
      const readingsBefore = clock.readings.length;

      const result = documents.create(
        DOC_A,
        documentInput({
          roomId: MISSING,
          title: ' ',
          kind: 'receipt' as 'invoice',
          date: '2024-03-01',
          warrantyUntil: '2024-02-29',
        }),
      );

      expect(result).toMatchObject({
        ok: false,
        error: {
          issues: [
            { field: 'title', code: 'required' },
            { field: 'kind', code: 'unknownValue' },
            { field: 'warrantyUntil', code: 'beforeDay', otherField: 'date' },
          ],
        },
      });
      expect(contents()).toEqual(before);
      expect(clock.readings).toHaveLength(readingsBefore);
    });

    it.each([
      ['a missing room', { roomId: MISSING }, { code: 'entity-not-found', entity: 'room' }],
      ['a missing device', { deviceId: MISSING }, { code: 'entity-not-found', entity: 'device' }],
      [
        'a missing property',
        { propertyId: MISSING },
        { code: 'entity-not-found', entity: 'property' },
      ],
      [
        'a missing contact',
        { contactId: MISSING },
        { code: 'entity-not-found', entity: 'contact' },
      ],
      [
        'a room of another property',
        { roomId: FOREIGN_ROOM },
        { ...MISMATCH, column: 'property_id' },
      ],
      [
        'a device of another property',
        { deviceId: FOREIGN_DEVICE },
        { ...MISMATCH, column: 'property_id' },
      ],
      [
        "another room than the device's",
        { deviceId: BOILER, roomId: SECOND_ROOM },
        { ...MISMATCH, column: 'room_id' },
      ],
      [
        'a device in a room without that room',
        { deviceId: BOILER },
        { ...MISMATCH, column: 'room_id' },
      ],
      [
        'a room with a device that has none',
        { deviceId: METER, roomId: ROOM },
        { ...MISMATCH, column: 'room_id' },
      ],
    ] as const)('refuses %s and writes nothing', (_case, input, detail) => {
      expect(expectNothingWritten(() => addDocument(DOC_A, input))).toMatchObject({ detail });
    });

    it('stores a document of a device without a room', () => {
      expect(addDocument(DOC_A, { deviceId: METER })).toMatchObject({
        deviceId: METER,
        roomId: null,
      });
    });

    it.each([
      ['device', BOILER],
      ['room', ROOM],
      ['floor', FLOOR],
      ['property', PROPERTY],
      ['contact', COMPANY],
    ] as const)('refuses a %s in the trash, naming it', (entity, id) => {
      trashRow(context, entity, id);

      const error = expectNothingWritten(() =>
        addDocument(DOC_A, { roomId: ROOM, deviceId: BOILER, contactId: COMPANY }),
      );

      expect(error).toMatchObject({ detail: { code: 'entity-deleted', entity, id } });
    });

    it("copies the contact's company into vendor, or its name without one", () => {
      expect(addDocument(DOC_A, { contactId: COMPANY, vendor: 'Getippt' }).vendor).toBe(
        'Beispiel GmbH',
      );
      expect(addDocument(DOC_B, { contactId: PERSON }).vendor).toBe('Erika Beispiel');
    });

    it('makes a contact of another property a contact for all, with an entry of its own', () => {
      const before = contents();

      const stored = addDocument(DOC_A, { contactId: FOREIGN_CONTACT });

      expect(stored).toMatchObject({ contactId: FOREIGN_CONTACT, vendor: 'Synthetic contact' });
      expect(contactPropertyOf(FOREIGN_CONTACT)).toBeNull();
      expect(entriesSince(before)).toMatchObject([
        { entity: 'contact', op: 'update', changedFields: '["property_id"]' },
        { entity: 'document', op: 'insert' },
      ]);
    });

    it('leaves the contact of another property as it was when the document fails', () => {
      failDocumentWrites();

      expectNothingWritten(() => addDocument(DOC_A, { contactId: FOREIGN_CONTACT }));

      expect(contactPropertyOf(FOREIGN_CONTACT)).toBe(OTHER_PROPERTY);
    });

    it('refuses a file path that breaks the path rule and an id that is no UUID v7', () => {
      expect(
        expectNothingWritten(() => addDocument(DOC_A, { filePath: '../home.db' })),
      ).toMatchObject({ code: 'invalidFilePath', entity: 'document', column: 'file_path' });
      expect(expectNothingWritten(() => addDocument('not-a-uuid'))).toMatchObject({
        code: 'invalidId',
        entity: 'document',
      });
    });
  });

  // ADR-0058 and ADR-0060 §1: the app tells "certainly stored nothing" from "may have stored the
  // row" by these kinds and steps.
  describe('the failure kinds of create', () => {
    const isCommit = (text: string): boolean => text === 'COMMIT';
    const onFailing = (matches: (text: string) => boolean, afterRunning = false) =>
      createDocumentRepository({
        ...context,
        db: failingWhen(opened.database, {
          matches,
          error: sqliteDriverError('SQLITE_IOERR'),
          afterRunning,
        }),
      });

    it('reports write-failed at begin, with nothing stored', () => {
      const failing = onFailing((text) => text === 'BEGIN IMMEDIATE');

      expect(
        expectNothingWritten(() => failing.create(DOC_A, documentInput({ roomId: MISSING }))),
      ).toMatchObject({ detail: { code: 'write-failed', step: 'begin', entity: null } });
    });

    it('reports write-failed at statement, with nothing stored', () => {
      failDocumentWrites();

      expect(expectNothingWritten(() => addDocument(DOC_A))).toMatchObject({
        detail: { code: 'write-failed', step: 'statement', entity: 'document' },
      });
    });

    it('rolls the document back when its change_log entry fails', () => {
      failChangeLogInserts(opened.client);

      expect(expectNothingWritten(() => addDocument(DOC_A))).toMatchObject({
        detail: { code: 'write-failed', step: 'statement', entity: 'change_log' },
      });
    });

    it('reports write-failed at commit, also when the row landed: a retry then says so', () => {
      const detail = { code: 'write-failed', step: 'commit', entity: null };
      expect(
        expectNothingWritten(() => onFailing(isCommit).create(DOC_A, documentInput())),
      ).toMatchObject({ detail });

      const landed = databaseErrorOf(() =>
        onFailing(isCommit, true).create(DOC_A, documentInput()),
      );

      expect(landed.detail).toMatchObject(detail);
      expect(contents().documents).toHaveLength(1);
      expect(expectNothingWritten(() => addDocument(DOC_A))).toMatchObject({
        detail: { code: 'entity-exists', entity: 'document', id: DOC_A },
      });
    });

    it('reports rollback-failed when the rollback after a failed commit fails too', () => {
      const failing = onFailing((text) => isCommit(text) || text === 'ROLLBACK');

      const error = databaseErrorOf(() => failing.create(DOC_A, documentInput()));

      expect(error.detail).toEqual({ code: 'rollback-failed' });
    });
  });

  describe('reads', () => {
    it('finds an active document by id, and none that is missing or in the trash', () => {
      const stored = addDocument(DOC_A);
      addDocument(DOC_B);
      trashRow(context, 'document', DOC_B);

      expect(documents.findById(DOC_A)).toEqual(stored);
      expect(documents.findById(DOC_A)).not.toHaveProperty('trashGroupId');
      expect(documents.findById(DOC_B)).toBeNull();
      expect(documents.findById(MISSING)).toBeNull();
    });

    it('lists newest first by date, then those without a date, newest entry first', () => {
      addDocument(DOC_E);
      addDocument(DOC_A, { date: '2023-12-31' });
      addDocument(DOC_D, { date: '2024-03-01' });
      addDocument(DOC_B, { date: '2024-03-01' });
      addDocument(DOC_C);

      expect(documents.listByProperty(PROPERTY).map(({ id }) => id)).toEqual([
        DOC_B,
        DOC_D,
        DOC_A,
        DOC_C,
        DOC_E,
      ]);
    });

    it('orders documents of the same date and time by id, highest first', () => {
      for (const id of [DOC_A, DOC_C, DOC_B]) {
        insertRow(opened.database, 'document', documentRow(id, { propertyId: PROPERTY }));
      }

      expect(documents.listByProperty(PROPERTY).map(({ id }) => id)).toEqual([DOC_C, DOC_B, DOC_A]);
    });

    it('lists by property, room, device and contact, without the trash', () => {
      const ofDevice = addDocument(DOC_A, { roomId: ROOM, deviceId: BOILER, date: '2024-01-01' });
      const ofRoom = addDocument(DOC_B, { roomId: ROOM, contactId: PERSON, date: '2024-01-02' });
      addDocument(DOC_C, { roomId: ROOM, deviceId: BOILER, contactId: PERSON });
      trashRow(context, 'document', DOC_C);
      const foreign = addDocument(DOC_D, {
        propertyId: OTHER_PROPERTY,
        roomId: FOREIGN_ROOM,
        contactId: PERSON,
        date: '2024-01-03',
      });

      expect(documents.listByProperty(PROPERTY)).toEqual([ofRoom, ofDevice]);
      expect(documents.listByRoom(ROOM)).toEqual([ofRoom, ofDevice]);
      expect(documents.listByDevice(BOILER)).toEqual([ofDevice]);
      expect(documents.listByContact(PERSON)).toEqual([foreign, ofRoom]);
      expect(documents.listByRoom(SECOND_ROOM)).toEqual([]);
    });

    it.each(NON_STRING_IDS)('refuses %s as invalidId before any SQL', (_case, id) => {
      const bad = id as EntityId;

      expect(rejectionOf(() => documents.findById(bad)).column).toBe('id');
      expect(rejectionOf(() => documents.listByProperty(bad)).column).toBe('property_id');
      expect(rejectionOf(() => documents.listByRoom(bad)).column).toBe('room_id');
      expect(rejectionOf(() => documents.listByDevice(bad)).column).toBe('device_id');
      expect(rejectionOf(() => documents.listByContact(bad)).column).toBe('contact_id');
      expect(rejectionOf(() => documents.sumInvoicesByContact(bad)).column).toBe('contact_id');
    });

    it('reports a driver error as read-failed', () => {
      opened.client.close();
      const detail = { code: 'read-failed', entity: 'document' };

      expect(databaseErrorOf(() => documents.findById(DOC_A)).detail).toEqual(detail);
      expect(databaseErrorOf(() => documents.listByRoom(ROOM)).detail).toEqual(detail);
    });
  });

  describe('a stored value this version does not know', () => {
    it.each([
      ['kind', 'Invoice'],
      ['file_type', 'docx'],
      ['currency', 'CHF'],
    ])('fails every read and change of a document with an unknown %s', (column, value) => {
      addDocument(DOC_A, { contactId: PERSON });
      setColumn(opened.database, 'document', DOC_A, column, value);
      const detail = { code: 'unknown-enum-value', table: 'document', id: DOC_A, column };

      expect(databaseErrorOf(() => documents.findById(DOC_A)).detail).toEqual(detail);
      expect(databaseErrorOf(() => documents.listByProperty(PROPERTY)).detail).toEqual(detail);
      expect(databaseErrorOf(() => documents.sumInvoicesByContact(PERSON)).detail).toEqual(detail);
      for (const change of [
        () => documents.update(DOC_A, { kind: 'invoice' }),
        () => documents.setAssignment(DOC_A, { roomId: ROOM, deviceId: null }),
        () => documents.setContact(DOC_A, null),
      ]) {
        expect(expectNothingWritten(change)).toMatchObject({ detail });
      }
    });
  });

  describe('sumInvoicesByContact', () => {
    it('adds up the invoices only, takes off credit notes and counts those without an amount', () => {
      const invoice = { contactId: PERSON, kind: 'invoice' } as const;
      addDocument(DOC_A, { ...invoice, amountCents: 10_050 });
      addDocument(DOC_B, { ...invoice, amountCents: -1_025 });
      addDocument(DOC_C, invoice);
      addDocument(DOC_D, { ...invoice, amountCents: 77 });
      trashRow(context, 'document', DOC_D);
      addDocument(DOC_E, { ...invoice, contactId: COMPANY, amountCents: 5 });
      ['quote', 'contract', 'manual', 'other'].forEach((kind, index) => {
        const id = `019a8f3c-5e2b-7d41-9c3a-0000000000f${index}`;
        addDocument(id, {
          contactId: PERSON,
          kind: kind as 'quote',
          ...(index === 0 ? {} : { amountCents: 1_000_000 }),
        });
      });

      expect(documents.sumInvoicesByContact(PERSON)).toEqual({
        totalCents: 9_025,
        withoutAmount: 1,
      });
    });

    it('is zero for a contact without invoices', () => {
      expect(documents.sumInvoicesByContact(MISSING)).toEqual({ totalCents: 0, withoutAmount: 0 });
    });

    // One total holds one currency. Whoever adds a second one has to split the result.
    it('relies on EUR being the only currency', () => {
      expect(CURRENCIES).toEqual(['EUR']);
    });
  });

  describe('update', () => {
    it('changes the given fields, with one entry naming the changed columns', () => {
      const created = addDocument(DOC_A, { roomId: ROOM, date: '2024-01-01', vendor: 'Alt' });
      const before = contents();

      const stored = valueOf(
        documents.update(DOC_A, {
          title: ' Vertrag ',
          kind: 'contract',
          vendor: null,
          date: '2024-02-01',
          amountCents: 0,
          warrantyUntil: '2026-02-01',
        }),
      );

      const writtenAt = clock.readings.at(-1);
      expect(stored).toEqual({
        ...created,
        title: 'Vertrag',
        kind: 'contract',
        vendor: null,
        date: '2024-02-01',
        amountCents: 0,
        warrantyUntil: '2026-02-01',
        updatedAt: writtenAt,
      });
      expect(contents().documents).toEqual([asStoredRow(stored)]);
      expect(entriesSince(before)).toEqual([
        {
          entity: 'document',
          entityId: DOC_A,
          op: 'update',
          changedFields: '["amount_cents","date","kind","title","vendor","warranty_until"]',
          changedAt: writtenAt,
        },
      ]);
    });

    it('writes nothing for a patch without a new value or with fixed fields only', () => {
      const created = addDocument(DOC_A);
      const before = contents();
      const fixed = {
        propertyId: OTHER_PROPERTY,
        roomId: ROOM,
        deviceId: BOILER,
        contactId: COMPANY,
        filePath: 'document/b.jpg',
        fileType: 'image',
      } as DocumentPatch;

      expect(valueOf(documents.update(DOC_A, { title: ' Rechnung ' }))).toEqual(created);
      expect(valueOf(documents.update(DOC_A, fixed))).toEqual(created);

      expect(contents()).toEqual(before);
    });

    it('compares a changed day with the stored other one, and writes nothing if it is wrong', () => {
      addDocument(DOC_A, { date: '2024-03-01', warrantyUntil: '2026-03-01' });
      const before = contents();
      const refused = {
        ok: false,
        error: {
          kind: 'validation',
          issues: [{ field: 'warrantyUntil', code: 'beforeDay', otherField: 'date' }],
        },
      };

      expect(documents.update(DOC_A, { warrantyUntil: '2024-02-29' })).toEqual(refused);
      expect(documents.update(DOC_A, { title: 'Neu', date: '2026-03-02' })).toEqual(refused);

      expect(contents()).toEqual(before);
      expect(opened.client.inTransaction).toBe(false);
    });

    it('names every invalid field before it reads anything', () => {
      const readingsBefore = clock.readings.length;

      expect(documents.update(MISSING, { title: '', amountCents: 0.5 })).toMatchObject({
        ok: false,
        error: { issues: [{ field: 'title' }, { field: 'amountCents' }] },
      });
      expect(clock.readings).toHaveLength(readingsBefore);
    });

    it('changes a document whose contact and device are in the trash, and keeps the links', () => {
      addDocument(DOC_A, { roomId: ROOM, deviceId: BOILER, contactId: COMPANY });
      trashRow(context, 'contact', COMPANY);
      trashRow(context, 'device', BOILER);

      expect(valueOf(documents.update(DOC_A, { title: 'Neu' }))).toMatchObject({
        title: 'Neu',
        roomId: ROOM,
        deviceId: BOILER,
        contactId: COMPANY,
        vendor: 'Beispiel GmbH',
      });
    });

    it('refuses a document that is missing or in the trash, and writes nothing', () => {
      addDocument(DOC_A);
      trashRow(context, 'document', DOC_A);

      expect(expectNothingWritten(() => documents.update(DOC_A, { title: 'Neu' }))).toMatchObject({
        detail: { code: 'entity-deleted', entity: 'document', id: DOC_A },
      });
      expect(expectNothingWritten(() => documents.update(MISSING, { title: 'Neu' }))).toMatchObject(
        { detail: { code: 'entity-not-found', entity: 'document', id: MISSING } },
      );
    });
  });

  describe('change', () => {
    it('changes fields, assignment and contact with one document entry', () => {
      const created = addDocument(DOC_A, { vendor: 'Getippt' });
      const before = contents();

      const stored = valueOf(
        documents.change(DOC_A, {
          title: ' Neu ',
          // Replaced: a new link brings the name of the contact.
          vendor: 'Anders',
          roomId: ROOM,
          deviceId: BOILER,
          contactId: FOREIGN_CONTACT,
        }),
      );

      const changedAt = clock.readings.at(-1);
      expect(stored).toEqual({
        ...created,
        title: 'Neu',
        vendor: 'Synthetic contact',
        roomId: ROOM,
        deviceId: BOILER,
        contactId: FOREIGN_CONTACT,
        updatedAt: changedAt,
      });
      expect(contents().documents).toEqual([asStoredRow(stored)]);
      const entry = { op: 'update', changedAt };
      expect(entriesSince(before)).toEqual([
        {
          ...entry,
          entity: 'contact',
          entityId: FOREIGN_CONTACT,
          changedFields: '["property_id"]',
        },
        {
          ...entry,
          entity: 'document',
          entityId: DOC_A,
          changedFields: '["contact_id","device_id","room_id","title","vendor"]',
        },
      ]);
    });

    it('removes the contact and stores the text that takes its place, or keeps the name', () => {
      addDocument(DOC_A, { contactId: COMPANY });
      addDocument(DOC_B, { contactId: COMPANY });
      trashRow(context, 'contact', COMPANY);

      expect(valueOf(documents.change(DOC_A, { contactId: null }))).toMatchObject({
        contactId: null,
        vendor: 'Beispiel GmbH',
      });
      expect(
        valueOf(documents.change(DOC_B, { contactId: null, vendor: 'Beispiel & Co.' })),
      ).toMatchObject({ contactId: null, vendor: 'Beispiel & Co.' });
    });

    it('keeps links into the trash, given again or left out, while other fields change', () => {
      const links = { roomId: ROOM, deviceId: BOILER, contactId: COMPANY };
      addDocument(DOC_A, links);
      setColumn(opened.database, 'contact', COMPANY, 'company', 'Neue Firma');
      trashRow(context, 'contact', COMPANY);
      trashRow(context, 'device', BOILER);
      trashRow(context, 'room', ROOM);

      const kept = { ...links, vendor: 'Beispiel GmbH' };
      expect(valueOf(documents.change(DOC_A, { title: 'Eins' }))).toMatchObject({
        ...kept,
        title: 'Eins',
      });
      expect(valueOf(documents.change(DOC_A, { title: 'Zwei', ...links }))).toMatchObject({
        ...kept,
        title: 'Zwei',
      });
    });

    it('writes nothing for a change without a new value', () => {
      const links = { roomId: ROOM, deviceId: BOILER, contactId: COMPANY };
      const created = addDocument(DOC_A, links);
      const before = contents();

      expect(valueOf(documents.change(DOC_A, { title: ' Rechnung ', ...links }))).toEqual(created);

      expect(contents()).toEqual(before);
    });

    it.each([
      [
        "another room than the device's",
        { roomId: SECOND_ROOM },
        { ...MISMATCH, column: 'room_id' },
      ],
      ['another device alone', { deviceId: WASHER }, { ...MISMATCH, column: 'room_id' }],
      [
        'a room of another property',
        { roomId: FOREIGN_ROOM, deviceId: null },
        { ...MISMATCH, column: 'property_id' },
      ],
      ['a missing device', { deviceId: MISSING }, { code: 'entity-not-found', entity: 'device' }],
      [
        'a missing contact',
        { contactId: MISSING },
        { code: 'entity-not-found', entity: 'contact' },
      ],
    ] as const)('changes no field for %s', (_case, change, detail) => {
      addDocument(DOC_A, { roomId: ROOM, deviceId: BOILER });

      expect(
        expectNothingWritten(() => documents.change(DOC_A, { title: 'Neu', ...change })),
      ).toMatchObject({ detail });
    });

    it('leaves the contact of another property as it was when the document fails', () => {
      addDocument(DOC_A);
      failDocumentWrites();

      expectNothingWritten(() =>
        documents.change(DOC_A, { title: 'Neu', contactId: FOREIGN_CONTACT }),
      );

      expect(contactPropertyOf(FOREIGN_CONTACT)).toBe(OTHER_PROPERTY);
    });

    it('reports refused fields, also against the stored day, and changes no link', () => {
      addDocument(DOC_A, { date: '2024-03-01' });
      const before = contents();

      expect(documents.change(DOC_A, { title: '', contactId: COMPANY })).toMatchObject({
        ok: false,
        error: { issues: [{ field: 'title', code: 'required' }] },
      });
      expect(
        documents.change(DOC_A, { warrantyUntil: '2024-02-29', contactId: COMPANY }),
      ).toMatchObject({
        ok: false,
        error: { issues: [{ field: 'warrantyUntil', code: 'beforeDay' }] },
      });

      expect(contents()).toEqual(before);
    });

    it('refuses a document in the trash', () => {
      addDocument(DOC_A);
      trashRow(context, 'document', DOC_A);

      expect(expectNothingWritten(() => documents.change(DOC_A, { title: 'Neu' }))).toMatchObject({
        detail: { code: 'entity-deleted', entity: 'document', id: DOC_A },
      });
    });
  });

  describe('setAssignment', () => {
    it('moves a document between room, device and property, naming the changed columns', () => {
      const created = addDocument(DOC_A, { contactId: COMPANY });
      const before = contents();

      const toRoom = documents.setAssignment(DOC_A, { roomId: ROOM, deviceId: null });
      const toDevice = documents.setAssignment(DOC_A, { roomId: SECOND_ROOM, deviceId: WASHER });
      const toProperty = documents.setAssignment(DOC_A, { roomId: null, deviceId: null });

      expect(toRoom).toMatchObject({ roomId: ROOM, deviceId: null });
      expect(toDevice).toMatchObject({ roomId: SECOND_ROOM, deviceId: WASHER });
      expect(toProperty).toEqual({ ...created, updatedAt: clock.readings.at(-1) });
      expect(entriesSince(before).map(({ changedFields }) => changedFields)).toEqual([
        '["room_id"]',
        '["device_id","room_id"]',
        '["device_id","room_id"]',
      ]);
    });

    it('writes nothing for the assignment the document already has', () => {
      const created = addDocument(DOC_A, { roomId: ROOM, deviceId: BOILER });
      const before = contents();

      expect(documents.setAssignment(DOC_A, { roomId: ROOM, deviceId: BOILER })).toEqual(created);

      expect(contents()).toEqual(before);
    });

    it.each([
      [
        'a room of another property',
        { roomId: FOREIGN_ROOM, deviceId: null },
        { ...MISMATCH, column: 'property_id' },
      ],
      [
        'a device of another property',
        { roomId: null, deviceId: FOREIGN_DEVICE },
        { ...MISMATCH, column: 'property_id' },
      ],
      [
        "another room than the device's",
        { roomId: SECOND_ROOM, deviceId: BOILER },
        { ...MISMATCH, column: 'room_id' },
      ],
      [
        'a missing device',
        { roomId: null, deviceId: MISSING },
        { code: 'entity-not-found', entity: 'device', id: MISSING },
      ],
    ] as const)('refuses %s and writes nothing', (_case, assignment, detail) => {
      addDocument(DOC_A);

      expect(expectNothingWritten(() => documents.setAssignment(DOC_A, assignment))).toMatchObject({
        detail,
      });
    });

    it('checks in full when the assignment stays or is removed, and takes no trashed device', () => {
      const assigned = { roomId: ROOM, deviceId: BOILER };
      addDocument(DOC_A, assigned);
      trashRow(context, 'device', BOILER);

      expect(expectNothingWritten(() => documents.setAssignment(DOC_A, assigned))).toMatchObject({
        detail: { code: 'entity-deleted', entity: 'device', id: BOILER },
      });
      expect(documents.setAssignment(DOC_A, { roomId: ROOM, deviceId: null }).deviceId).toBeNull();

      trashRow(context, 'property', PROPERTY);
      expect(
        expectNothingWritten(() =>
          documents.setAssignment(DOC_A, { roomId: null, deviceId: null }),
        ),
      ).toMatchObject({ detail: { code: 'entity-deleted', entity: 'property', id: PROPERTY } });
    });

    // As after a restore: the device moved while the document was in the trash.
    it("reads a document that no longer fits its device's room, and assigns it anew", () => {
      insertRow(opened.database, 'document', {
        ...documentRow(DOC_A, { propertyId: PROPERTY, roomId: SECOND_ROOM }),
        device_id: BOILER,
      });

      expect(documents.findById(DOC_A)).toMatchObject({ roomId: SECOND_ROOM, deviceId: BOILER });
      expect(documents.listByDevice(BOILER)).toHaveLength(1);
      expect(documents.setAssignment(DOC_A, { roomId: ROOM, deviceId: BOILER })).toMatchObject({
        roomId: ROOM,
        deviceId: BOILER,
      });
    });

    it('refuses a missing document and undefined as an id', () => {
      addDocument(DOC_A);
      const none = undefined as unknown as null;

      expect(
        expectNothingWritten(() =>
          documents.setAssignment(MISSING, { roomId: null, deviceId: null }),
        ),
      ).toMatchObject({ detail: { code: 'entity-not-found', entity: 'document', id: MISSING } });
      expect(
        expectNothingWritten(() =>
          documents.setAssignment(DOC_A, { roomId: none, deviceId: null }),
        ),
      ).toMatchObject({ code: 'invalidId', entity: 'room' });
      expect(
        expectNothingWritten(() =>
          documents.setAssignment(DOC_A, { roomId: null, deviceId: none }),
        ),
      ).toMatchObject({ code: 'invalidId', entity: 'device' });
    });
  });

  describe('setContact', () => {
    it('links with the vendor copied, and keeps the text when the link is removed', () => {
      const created = addDocument(DOC_A, { vendor: 'Getippt' });
      const before = contents();

      const linked = documents.setContact(DOC_A, COMPANY);
      const replaced = documents.setContact(DOC_A, PERSON);
      const removed = documents.setContact(DOC_A, null);

      expect(linked).toMatchObject({ contactId: COMPANY, vendor: 'Beispiel GmbH' });
      expect(replaced).toMatchObject({ contactId: PERSON, vendor: 'Erika Beispiel' });
      expect(removed).toEqual({
        ...created,
        contactId: null,
        vendor: 'Erika Beispiel',
        updatedAt: clock.readings.at(-1),
      });
      expect(entriesSince(before).map(({ changedFields }) => changedFields)).toEqual([
        '["contact_id","vendor"]',
        '["contact_id","vendor"]',
        '["contact_id"]',
      ]);
    });

    it('keeps the vendor when the contact is renamed, linked again or in the trash', () => {
      addDocument(DOC_A, { contactId: COMPANY });
      setColumn(opened.database, 'contact', COMPANY, 'company', 'Neue Firma');
      const before = contents();

      expect(documents.setContact(DOC_A, COMPANY).vendor).toBe('Beispiel GmbH');
      expect(contents()).toEqual(before);

      trashRow(context, 'contact', COMPANY);
      expect(documents.findById(DOC_A)?.vendor).toBe('Beispiel GmbH');
      expect(documents.setContact(DOC_A, null)).toMatchObject({
        contactId: null,
        vendor: 'Beispiel GmbH',
      });
    });

    it('makes a contact of another property a contact for all, or nothing at all', () => {
      addDocument(DOC_A);
      failChangeLogInserts(opened.client);
      expectNothingWritten(() => documents.setContact(DOC_A, FOREIGN_CONTACT));
      opened.client.exec('DROP TRIGGER fail_change_log');

      expect(documents.setContact(DOC_A, FOREIGN_CONTACT)).toMatchObject({
        contactId: FOREIGN_CONTACT,
        vendor: 'Synthetic contact',
      });
      expect(contactPropertyOf(FOREIGN_CONTACT)).toBeNull();
    });

    it('refuses a contact in the trash, a property in the trash and undefined', () => {
      addDocument(DOC_A);
      trashRow(context, 'contact', COMPANY);

      expect(expectNothingWritten(() => documents.setContact(DOC_A, COMPANY))).toMatchObject({
        detail: { code: 'entity-deleted', entity: 'contact', id: COMPANY },
      });
      expect(
        expectNothingWritten(() => documents.setContact(DOC_A, undefined as unknown as null)),
      ).toMatchObject({ code: 'invalidId', entity: 'contact' });
      trashRow(context, 'property', PROPERTY);
      expect(expectNothingWritten(() => documents.setContact(DOC_A, PERSON))).toMatchObject({
        detail: { code: 'entity-deleted', entity: 'property', id: PROPERTY },
      });
    });
  });
});
