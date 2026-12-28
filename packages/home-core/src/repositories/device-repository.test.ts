import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Device, DeviceInput, DevicePatch } from '../entities/device';
import { changeLog } from '../schema/change-log';
import { contact, device, document } from '../schema/records';
import type { EntityId } from '../sync';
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
import { contactRow, documentRow, insertRow, setColumn } from '../testing/trash-seed';
import type { RepositoryContext } from './context';
import { createDeviceRepository, type DeviceRepository } from './device-repository';
import { createFloorRepository } from './floor-repository';
import { createPropertyRepository } from './property-repository';
import { createRoomRepository } from './room-repository';

// Synthetic data only. Every non-ASCII character is an escape. The chain: PROPERTY > FLOOR >
// ROOM and SECOND_ROOM; OTHER_PROPERTY > FOREIGN_FLOOR > FOREIGN_ROOM. The contacts: OWN_CONTACT
// (PROPERTY), GLOBAL_CONTACT (for all), FOREIGN_CONTACT (OTHER_PROPERTY).
const PROPERTY_ID = '019a8f3c-5e2b-7d41-9c3a-000000000001';
const OTHER_PROPERTY_ID = '019a8f3c-5e2b-7d41-9c3a-000000000002';
const FLOOR_ID = '019a8f3c-5e2b-7d41-9c3a-000000000011';
const FOREIGN_FLOOR_ID = '019a8f3c-5e2b-7d41-9c3a-000000000012';
const ROOM_ID = '019a8f3c-5e2b-7d41-9c3a-000000000031';
const SECOND_ROOM_ID = '019a8f3c-5e2b-7d41-9c3a-000000000032';
const FOREIGN_ROOM_ID = '019a8f3c-5e2b-7d41-9c3a-000000000033';
const OWN_CONTACT_ID = '019a8f3c-5e2b-7d41-9c3a-0000000000c1';
const GLOBAL_CONTACT_ID = '019a8f3c-5e2b-7d41-9c3a-0000000000c2';
const FOREIGN_CONTACT_ID = '019a8f3c-5e2b-7d41-9c3a-0000000000c3';
const DEVICE_A = '019a8f3c-5e2b-7d41-9c3a-0000000000d1';
const DEVICE_B = '019a8f3c-5e2b-7d41-9c3a-0000000000d2';
const DEVICE_C = '019a8f3c-5e2b-7d41-9c3a-0000000000d3';
const DEVICE_D = '019a8f3c-5e2b-7d41-9c3a-0000000000d4';
const DEVICE_E = '019a8f3c-5e2b-7d41-9c3a-0000000000d5';
const DOCUMENT_A = '019a8f3c-5e2b-7d41-9c3a-0000000000e1';
const DOCUMENT_B = '019a8f3c-5e2b-7d41-9c3a-0000000000e2';
const DOCUMENT_C = '019a8f3c-5e2b-7d41-9c3a-0000000000e3';
const DOCUMENT_D = '019a8f3c-5e2b-7d41-9c3a-0000000000e4';
const MISSING_ID = '019a8f3c-5e2b-7d41-9c3a-0000000000ff';

describe('DeviceRepository', () => {
  let opened: MigratedTestDatabase;
  let clock: SteppingClock;
  let context: RepositoryContext;
  let devices: DeviceRepository;

  /** The devices, documents, contacts and the log as stored; the seeded chain does not change. */
  const contents = () => ({
    devices: opened.database.select().from(device).all(),
    documents: opened.database.select().from(document).orderBy(document.id).all(),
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

  /** A device in ROOM with a name; `input` changes or adds fields. */
  const roomDevice = (input: Partial<DeviceInput> = {}): DeviceInput => ({
    propertyId: PROPERTY_ID,
    roomId: ROOM_ID,
    name: 'Heizung',
    ...input,
  });

  /** Creates `roomDevice(input)` under `id` and returns the stored Device. */
  const addDevice = (id: EntityId, input: Partial<DeviceInput> = {}): Device =>
    valueOf(devices.create(id, roomDevice(input)));

  /** Runs `write`, which must throw, and checks that it left the database as it was. */
  const expectNothingWritten = (write: () => unknown): Error => {
    const before = contents();
    const error = errorOf(write, Error);
    expect(contents()).toEqual(before);
    expect(opened.client.inTransaction).toBe(false);
    return error;
  };

  /** Makes every later change of a `device` row fail, after the statements before it ran. */
  const failDeviceWrites = (): void => {
    opened.client.exec(
      `CREATE TEMP TRIGGER fail_device_insert BEFORE INSERT ON device
       BEGIN SELECT RAISE(ABORT, 'synthetic device failure'); END;
       CREATE TEMP TRIGGER fail_device_update BEFORE UPDATE ON device
       BEGIN SELECT RAISE(ABORT, 'synthetic device failure'); END`,
    );
  };

  beforeEach(() => {
    opened = openMigratedDatabase();
    clock = steppingClock();
    context = { db: opened.database, clock, deviceId: opened.deviceId };
    devices = createDeviceRepository(context);
    const properties = createPropertyRepository(context);
    valueOf(properties.create(PROPERTY_ID, { name: 'Haus am See' }));
    valueOf(properties.create(OTHER_PROPERTY_ID, { name: 'Gartenhaus' }));
    const floors = createFloorRepository(context);
    valueOf(floors.create(FLOOR_ID, { propertyId: PROPERTY_ID, name: 'EG' }));
    valueOf(floors.create(FOREIGN_FLOOR_ID, { propertyId: OTHER_PROPERTY_ID, name: 'EG' }));
    const rooms = createRoomRepository(context);
    valueOf(rooms.create(ROOM_ID, { floorId: FLOOR_ID, name: 'Keller' }));
    valueOf(rooms.create(SECOND_ROOM_ID, { floorId: FLOOR_ID, name: 'Bad' }));
    valueOf(rooms.create(FOREIGN_ROOM_ID, { floorId: FOREIGN_FLOOR_ID, name: 'Werkstatt' }));
    insertRow(opened.database, 'contact', contactRow(OWN_CONTACT_ID, PROPERTY_ID));
    insertRow(opened.database, 'contact', contactRow(GLOBAL_CONTACT_ID));
    insertRow(opened.database, 'contact', contactRow(FOREIGN_CONTACT_ID, OTHER_PROPERTY_ID));
  });

  afterEach(() => {
    if (opened.client.open) opened.client.close();
  });

  describe('create', () => {
    it('stores a device as given, cleaned, with one clock reading and its insert entry', () => {
      const before = contents();
      const readingsBefore = clock.readings.length;

      const stored = valueOf(
        devices.create(DEVICE_A, {
          propertyId: PROPERTY_ID,
          roomId: ROOM_ID,
          contactId: OWN_CONTACT_ID,
          name: ' Heizung\n',
          manufacturer: ' Beispielwerk ',
          model: 'B 200',
          serialNumber: 'SN-0001',
          installedAt: '2021-06-15',
          note: ' Wartung im Herbst ',
        }),
      );

      expect(clock.readings).toHaveLength(readingsBefore + 1);
      const writtenAt = clock.readings.at(-1);
      expect(stored).toEqual({
        id: DEVICE_A,
        propertyId: PROPERTY_ID,
        roomId: ROOM_ID,
        contactId: OWN_CONTACT_ID,
        name: 'Heizung',
        manufacturer: 'Beispielwerk',
        model: 'B 200',
        serialNumber: 'SN-0001',
        installedAt: '2021-06-15',
        note: 'Wartung im Herbst',
        createdAt: writtenAt,
        updatedAt: writtenAt,
        deletedAt: null,
      });
      expect(contents().devices).toEqual([asStoredRow(stored)]);
      expect(contents().contacts).toEqual(before.contacts);
      expect(entriesSince(before)).toEqual([
        {
          entity: 'device',
          entityId: DEVICE_A,
          op: 'insert',
          changedFields: null,
          changedAt: writtenAt,
        },
      ]);
    });

    it('stores a device of the property without a room, the left-out fields as null', () => {
      const stored = valueOf(
        devices.create(DEVICE_A, { propertyId: PROPERTY_ID, name: 'Z\u00e4hler' }),
      );

      expect(stored).toMatchObject({
        propertyId: PROPERTY_ID,
        roomId: null,
        contactId: null,
        name: 'Z\u00e4hler',
        manufacturer: null,
        model: null,
        serialNumber: null,
        installedAt: null,
        note: null,
      });
      expect(contents().devices).toEqual([asStoredRow(stored)]);
    });

    it('names every invalid field before it reads anything, and writes nothing', () => {
      const before = contents();
      const readingsBefore = clock.readings.length;

      const result = devices.create(
        DEVICE_A,
        roomDevice({
          roomId: MISSING_ID,
          contactId: MISSING_ID,
          name: ' ',
          model: 'a'.repeat(121),
          installedAt: '15.06.2021',
        }),
      );

      expect(result).toEqual({
        ok: false,
        error: {
          kind: 'validation',
          issues: [
            { field: 'name', code: 'required' },
            { field: 'model', code: 'tooLong', max: 120, actual: 121 },
            { field: 'installedAt', code: 'invalidDay' },
          ],
        },
      });
      expect(contents()).toEqual(before);
      expect(clock.readings).toHaveLength(readingsBefore);
    });

    it.each([
      [
        'a missing room',
        { roomId: MISSING_ID },
        { code: 'entity-not-found', entity: 'room', id: MISSING_ID },
      ],
      [
        'a missing property',
        { propertyId: MISSING_ID, roomId: null },
        { code: 'entity-not-found', entity: 'property', id: MISSING_ID },
      ],
      [
        'a room of another property',
        { roomId: FOREIGN_ROOM_ID },
        { code: 'assignment-mismatch', entity: 'device', column: 'property_id' },
      ],
      [
        'a missing contact',
        { contactId: MISSING_ID },
        { code: 'entity-not-found', entity: 'contact', id: MISSING_ID },
      ],
    ] as const)('refuses %s and writes nothing', (_case, input, detail) => {
      const error = expectNothingWritten(() => addDevice(DEVICE_A, input));

      expect(error).toMatchObject({ detail });
    });

    it.each([
      ['room', ROOM_ID],
      ['floor', FLOOR_ID],
      ['property', PROPERTY_ID],
    ] as const)('refuses a device below a %s in the trash, naming it', (entity, id) => {
      trashRow(context, entity, id);

      const error = expectNothingWritten(() => addDevice(DEVICE_A));

      expect(error).toMatchObject({ detail: { code: 'entity-deleted', entity, id } });
    });

    it('refuses a contact in the trash and writes nothing', () => {
      trashRow(context, 'contact', OWN_CONTACT_ID);

      const error = expectNothingWritten(() => addDevice(DEVICE_A, { contactId: OWN_CONTACT_ID }));

      expect(error).toMatchObject({
        detail: { code: 'entity-deleted', entity: 'contact', id: OWN_CONTACT_ID },
      });
    });

    it('checks the room and the property before the contact', () => {
      trashRow(context, 'contact', OWN_CONTACT_ID);

      const error = databaseErrorOf(() =>
        addDevice(DEVICE_A, { roomId: FOREIGN_ROOM_ID, contactId: OWN_CONTACT_ID }),
      );

      expect(error.detail).toEqual({
        code: 'assignment-mismatch',
        entity: 'device',
        column: 'property_id',
      });
    });

    it('links a contact for all without writing it', () => {
      const before = contents();

      const stored = addDevice(DEVICE_A, { contactId: GLOBAL_CONTACT_ID });

      expect(stored.contactId).toBe(GLOBAL_CONTACT_ID);
      expect(contents().contacts).toEqual(before.contacts);
      expect(entriesSince(before)).toHaveLength(1);
    });

    it('makes a contact of another property a contact for all, with an entry of its own', () => {
      const before = contents();

      const stored = addDevice(DEVICE_A, { contactId: FOREIGN_CONTACT_ID });

      const writtenAt = clock.readings.at(-1);
      expect(stored.contactId).toBe(FOREIGN_CONTACT_ID);
      expect(contents().contacts.find((row) => row.id === FOREIGN_CONTACT_ID)).toMatchObject({
        propertyId: null,
        updatedAt: writtenAt,
        deletedAt: null,
      });
      expect(contactPropertyOf(OWN_CONTACT_ID)).toBe(PROPERTY_ID);
      expect(entriesSince(before)).toEqual([
        {
          entity: 'contact',
          entityId: FOREIGN_CONTACT_ID,
          op: 'update',
          changedFields: '["property_id"]',
          changedAt: writtenAt,
        },
        {
          entity: 'device',
          entityId: DEVICE_A,
          op: 'insert',
          changedFields: null,
          changedAt: writtenAt,
        },
      ]);
    });

    it('leaves the contact of another property as it was when the retry finds the device', () => {
      addDevice(DEVICE_A);

      const error = expectNothingWritten(() =>
        addDevice(DEVICE_A, { contactId: FOREIGN_CONTACT_ID }),
      );

      expect(error).toMatchObject({
        detail: { code: 'entity-exists', entity: 'device', id: DEVICE_A },
      });
      expect(contactPropertyOf(FOREIGN_CONTACT_ID)).toBe(OTHER_PROPERTY_ID);
    });

    it('leaves the contact of another property as it was when the device row fails', () => {
      failDeviceWrites();

      const error = expectNothingWritten(() =>
        addDevice(DEVICE_A, { contactId: FOREIGN_CONTACT_ID }),
      );

      expect(error).toMatchObject({ detail: { code: 'write-failed', entity: 'device' } });
      expect(contactPropertyOf(FOREIGN_CONTACT_ID)).toBe(OTHER_PROPERTY_ID);
    });

    it('rolls the device back when its change_log entry fails', () => {
      failChangeLogInserts(opened.client);

      const error = expectNothingWritten(() => addDevice(DEVICE_A));

      expect(error).toMatchObject({ detail: { code: 'write-failed', entity: 'change_log' } });
    });

    it('refuses an id that is no UUID v7 after the checks, and writes nothing', () => {
      const error = expectNothingWritten(() =>
        addDevice('not-a-uuid', { contactId: FOREIGN_CONTACT_ID }),
      );

      expect(error).toMatchObject({ code: 'invalidId', entity: 'device', column: 'id' });
    });
  });

  describe('reads', () => {
    it('finds an active device by id, and none that is missing or in the trash', () => {
      const stored = addDevice(DEVICE_A);
      addDevice(DEVICE_B);
      trashRow(context, 'device', DEVICE_B);

      expect(devices.findById(DEVICE_A)).toEqual(stored);
      expect(devices.findById(DEVICE_B)).toBeNull();
      expect(devices.findById(MISSING_ID)).toBeNull();
    });

    it('lists by property, room and contact, oldest first and without the trash', () => {
      // Created in this order, each at a later time; the IDs run against it.
      const inSecondRoom = addDevice(DEVICE_D, { roomId: SECOND_ROOM_ID });
      const inRoom = addDevice(DEVICE_C, { contactId: GLOBAL_CONTACT_ID });
      const ofProperty = addDevice(DEVICE_B, { roomId: null, contactId: GLOBAL_CONTACT_ID });
      addDevice(DEVICE_A, { contactId: GLOBAL_CONTACT_ID });
      trashRow(context, 'device', DEVICE_A);
      const foreign = valueOf(
        devices.create(DEVICE_E, {
          propertyId: OTHER_PROPERTY_ID,
          roomId: FOREIGN_ROOM_ID,
          contactId: GLOBAL_CONTACT_ID,
          name: 'Kompressor',
        }),
      );

      expect(devices.listByProperty(PROPERTY_ID)).toEqual([inSecondRoom, inRoom, ofProperty]);
      expect(devices.listByProperty(OTHER_PROPERTY_ID)).toEqual([foreign]);
      expect(devices.listByRoom(ROOM_ID)).toEqual([inRoom]);
      expect(devices.listByRoom(SECOND_ROOM_ID)).toEqual([inSecondRoom]);
      expect(devices.listByContact(GLOBAL_CONTACT_ID)).toEqual([inRoom, ofProperty, foreign]);
      expect(devices.listByContact(OWN_CONTACT_ID)).toEqual([]);
      expect(devices.listByProperty(MISSING_ID)).toEqual([]);
    });

    it('orders devices of the same time by id', () => {
      const at = clock.readings.at(-1) ?? 0;
      for (const id of [DEVICE_B, DEVICE_A]) {
        opened.client
          .prepare(
            `INSERT INTO device (id, property_id, name, created_at, updated_at)
             VALUES (?, ?, 'Synthetic boiler', ?, ?)`,
          )
          .run(id, PROPERTY_ID, at, at);
      }

      expect(devices.listByProperty(PROPERTY_ID).map(({ id }) => id)).toEqual([DEVICE_A, DEVICE_B]);
    });

    it('hands out no trash group marker', () => {
      addDevice(DEVICE_A);

      expect(devices.findById(DEVICE_A)).not.toHaveProperty('trashGroupId');
      expect(devices.listByProperty(PROPERTY_ID)[0]).not.toHaveProperty('trashGroupId');
    });

    it.each(NON_STRING_IDS)('refuses %s as invalidId before any SQL', (_case, id) => {
      const bad = id as EntityId;

      expect(rejectionOf(() => devices.findById(bad))).toMatchObject({
        code: 'invalidId',
        entity: 'device',
        column: 'id',
      });
      expect(rejectionOf(() => devices.listByProperty(bad)).column).toBe('property_id');
      expect(rejectionOf(() => devices.listByRoom(bad)).column).toBe('room_id');
      expect(rejectionOf(() => devices.listByContact(bad)).column).toBe('contact_id');
    });

    it('reports a driver error as read-failed', () => {
      opened.client.close();

      expect(databaseErrorOf(() => devices.findById(DEVICE_A)).detail).toEqual({
        code: 'read-failed',
        entity: 'device',
      });
      expect(databaseErrorOf(() => devices.listByRoom(ROOM_ID)).detail).toEqual({
        code: 'read-failed',
        entity: 'device',
      });
    });
  });

  describe('update', () => {
    it('changes the given fields, with one entry naming the changed columns', () => {
      const created = addDevice(DEVICE_A, { contactId: OWN_CONTACT_ID, model: 'B 200' });
      const before = contents();

      const stored = valueOf(
        devices.update(DEVICE_A, {
          name: ' Therme ',
          manufacturer: 'Beispielwerk',
          model: null,
          serialNumber: 'SN-0002',
          installedAt: '2022-01-31',
          note: 'Neu',
        }),
      );

      const writtenAt = clock.readings.at(-1);
      expect(stored).toEqual({
        ...created,
        name: 'Therme',
        manufacturer: 'Beispielwerk',
        model: null,
        serialNumber: 'SN-0002',
        installedAt: '2022-01-31',
        note: 'Neu',
        updatedAt: writtenAt,
      });
      expect(contents().devices).toEqual([asStoredRow(stored)]);
      expect(entriesSince(before)).toEqual([
        {
          entity: 'device',
          entityId: DEVICE_A,
          op: 'update',
          changedFields: '["installed_at","manufacturer","model","name","note","serial_number"]',
          changedAt: writtenAt,
        },
      ]);
    });

    it('writes nothing for a patch without a new value', () => {
      const created = addDevice(DEVICE_A, { note: 'Alt' });
      const before = contents();

      expect(valueOf(devices.update(DEVICE_A, { name: 'Heizung', note: ' Alt ' }))).toEqual(
        created,
      );
      expect(valueOf(devices.update(DEVICE_A, {}))).toEqual(created);

      expect(contents()).toEqual(before);
    });

    it('names every invalid field before it reads anything, and writes nothing', () => {
      addDevice(DEVICE_A);
      const before = contents();
      const readingsBefore = clock.readings.length;

      const result = devices.update(DEVICE_A, { name: '', installedAt: '2022-02-30' });

      expect(result).toEqual({
        ok: false,
        error: {
          kind: 'validation',
          issues: [
            { field: 'name', code: 'required' },
            { field: 'installedAt', code: 'invalidDay' },
          ],
        },
      });
      expect(contents()).toEqual(before);
      expect(clock.readings).toHaveLength(readingsBefore);
    });

    it('changes a device whose contact is in the trash, and keeps the link', () => {
      addDevice(DEVICE_A, { contactId: OWN_CONTACT_ID });
      trashRow(context, 'contact', OWN_CONTACT_ID);

      const stored = valueOf(devices.update(DEVICE_A, { name: 'Therme' }));

      expect(stored).toMatchObject({ name: 'Therme', contactId: OWN_CONTACT_ID });
      expect(contents().devices).toEqual([asStoredRow(stored)]);
    });

    it('never changes the property, the room or the contact', () => {
      const created = addDevice(DEVICE_A, { contactId: OWN_CONTACT_ID });
      const before = contents();
      const patch = {
        propertyId: OTHER_PROPERTY_ID,
        roomId: FOREIGN_ROOM_ID,
        contactId: FOREIGN_CONTACT_ID,
      } as DevicePatch;

      expect(valueOf(devices.update(DEVICE_A, patch))).toEqual(created);

      expect(contents()).toEqual(before);
    });

    it('refuses a device that is missing or in the trash, and writes nothing', () => {
      addDevice(DEVICE_A);
      trashRow(context, 'device', DEVICE_A);

      expect(expectNothingWritten(() => devices.update(DEVICE_A, { name: 'Neu' }))).toMatchObject({
        detail: { code: 'entity-deleted', entity: 'device', id: DEVICE_A },
      });
      expect(expectNothingWritten(() => devices.update(MISSING_ID, { name: 'Neu' }))).toMatchObject(
        {
          detail: { code: 'entity-not-found', entity: 'device', id: MISSING_ID },
        },
      );
    });

    it('rolls the change back when its change_log entry fails', () => {
      addDevice(DEVICE_A);
      failChangeLogInserts(opened.client);

      const error = expectNothingWritten(() => devices.update(DEVICE_A, { name: 'Neu' }));

      expect(error).toMatchObject({ detail: { code: 'write-failed', entity: 'change_log' } });
    });

    it.each(NON_STRING_IDS)('refuses %s as invalidId and writes nothing', (_case, id) => {
      const error = expectNothingWritten(() => devices.update(id as EntityId, { name: 'Neu' }));

      expect(error).toMatchObject({ code: 'invalidId', entity: 'device', column: 'id' });
    });
  });

  describe('change', () => {
    /** A document of DEVICE_A in ROOM. */
    const seedDocument = (): void =>
      insertRow(opened.database, 'document', {
        ...documentRow(DOCUMENT_A, { propertyId: PROPERTY_ID, roomId: ROOM_ID }),
        device_id: DEVICE_A,
      });

    it('changes fields, room and contact with one device entry and moves the documents', () => {
      const created = addDevice(DEVICE_A);
      seedDocument();
      const before = contents();

      const stored = valueOf(
        devices.change(DEVICE_A, {
          name: ' Therme ',
          roomId: SECOND_ROOM_ID,
          contactId: FOREIGN_CONTACT_ID,
        }),
      );

      const changedAt = clock.readings.at(-1);
      expect(stored).toEqual({
        ...created,
        name: 'Therme',
        roomId: SECOND_ROOM_ID,
        contactId: FOREIGN_CONTACT_ID,
        updatedAt: changedAt,
      });
      expect(contents().devices).toEqual([asStoredRow(stored)]);
      expect(contents().documents[0]?.roomId).toBe(SECOND_ROOM_ID);
      expect(contactPropertyOf(FOREIGN_CONTACT_ID)).toBeNull();
      const entry = { op: 'update', changedAt };
      expect(entriesSince(before)).toEqual([
        {
          ...entry,
          entity: 'contact',
          entityId: FOREIGN_CONTACT_ID,
          changedFields: '["property_id"]',
        },
        {
          ...entry,
          entity: 'device',
          entityId: DEVICE_A,
          changedFields: '["contact_id","name","room_id"]',
        },
        { ...entry, entity: 'document', entityId: DOCUMENT_A, changedFields: '["room_id"]' },
      ]);
    });

    it('keeps room and contact when they are left out, and clears both with null', () => {
      addDevice(DEVICE_A, { contactId: OWN_CONTACT_ID });

      expect(valueOf(devices.change(DEVICE_A, { note: 'Neu' }))).toMatchObject({
        roomId: ROOM_ID,
        contactId: OWN_CONTACT_ID,
        note: 'Neu',
      });
      expect(valueOf(devices.change(DEVICE_A, { roomId: null, contactId: null }))).toMatchObject({
        roomId: null,
        contactId: null,
        name: 'Heizung',
      });
    });

    it('keeps the link to a contact in the trash when it is given again', () => {
      addDevice(DEVICE_A, { contactId: OWN_CONTACT_ID });
      trashRow(context, 'contact', OWN_CONTACT_ID);

      const stored = valueOf(
        devices.change(DEVICE_A, {
          name: 'Therme',
          roomId: SECOND_ROOM_ID,
          contactId: OWN_CONTACT_ID,
        }),
      );

      expect(stored).toMatchObject({
        name: 'Therme',
        roomId: SECOND_ROOM_ID,
        contactId: OWN_CONTACT_ID,
      });
    });

    it('writes nothing when no value is new, also to a document in another room', () => {
      const created = addDevice(DEVICE_A, { contactId: OWN_CONTACT_ID });
      seedDocument();
      // As a restore can leave it.
      setColumn(opened.database, 'document', DOCUMENT_A, 'room_id', SECOND_ROOM_ID);
      const before = contents();

      const stored = valueOf(
        devices.change(DEVICE_A, { name: 'Heizung', roomId: ROOM_ID, contactId: OWN_CONTACT_ID }),
      );

      expect(stored).toEqual(created);
      expect(contents()).toEqual(before);
    });

    it('names every invalid field before it reads anything', () => {
      const before = contents();
      const readingsBefore = clock.readings.length;

      const result = devices.change(MISSING_ID, {
        name: '',
        installedAt: '2022-02-30',
        roomId: MISSING_ID,
      });

      expect(result).toEqual({
        ok: false,
        error: {
          kind: 'validation',
          issues: [
            { field: 'name', code: 'required' },
            { field: 'installedAt', code: 'invalidDay' },
          ],
        },
      });
      expect(contents()).toEqual(before);
      expect(clock.readings).toHaveLength(readingsBefore);
    });

    it.each([
      ['room', SECOND_ROOM_ID, { roomId: SECOND_ROOM_ID }],
      ['contact', OWN_CONTACT_ID, { contactId: OWN_CONTACT_ID }],
      ['device', DEVICE_A, {}],
      ['property', PROPERTY_ID, { contactId: OWN_CONTACT_ID }],
    ] as const)('changes no field when the %s is in the trash', (entity, id, links) => {
      addDevice(DEVICE_A);
      trashRow(context, entity, id);

      const error = expectNothingWritten(() =>
        devices.change(DEVICE_A, { name: 'Therme', ...links }),
      );

      expect(error).toMatchObject({ detail: { code: 'entity-deleted', entity, id } });
    });

    it('refuses a room of another property', () => {
      addDevice(DEVICE_A);

      const error = expectNothingWritten(() =>
        devices.change(DEVICE_A, { roomId: FOREIGN_ROOM_ID }),
      );

      expect(error).toMatchObject({ detail: { code: 'assignment-mismatch', entity: 'device' } });
    });

    it('takes everything back when the last write fails', () => {
      addDevice(DEVICE_A);
      seedDocument();
      opened.client.exec(
        `CREATE TEMP TRIGGER fail_document BEFORE UPDATE ON document
         BEGIN SELECT RAISE(ABORT, 'synthetic document failure'); END`,
      );

      const error = expectNothingWritten(() =>
        devices.change(DEVICE_A, {
          name: 'Therme',
          roomId: SECOND_ROOM_ID,
          contactId: FOREIGN_CONTACT_ID,
        }),
      );

      expect(error).toMatchObject({ detail: { code: 'write-failed', entity: 'document' } });
    });
  });

  describe('setRoom', () => {
    it('moves the device to another room of its property, with one entry naming room_id', () => {
      const created = addDevice(DEVICE_A, { contactId: OWN_CONTACT_ID });
      const before = contents();

      const stored = devices.setRoom(DEVICE_A, SECOND_ROOM_ID);

      const writtenAt = clock.readings.at(-1);
      expect(stored).toEqual({ ...created, roomId: SECOND_ROOM_ID, updatedAt: writtenAt });
      expect(contents().devices).toEqual([asStoredRow(stored)]);
      expect(entriesSince(before)).toEqual([
        {
          entity: 'device',
          entityId: DEVICE_A,
          op: 'update',
          changedFields: '["room_id"]',
          changedAt: writtenAt,
        },
      ]);
    });

    it('takes the device out of its room with null, and puts one without a room into one', () => {
      addDevice(DEVICE_A);

      expect(devices.setRoom(DEVICE_A, null)).toMatchObject({
        propertyId: PROPERTY_ID,
        roomId: null,
      });
      expect(devices.setRoom(DEVICE_A, ROOM_ID)).toMatchObject({
        propertyId: PROPERTY_ID,
        roomId: ROOM_ID,
      });
    });

    it('writes nothing for the room the device already has', () => {
      const created = addDevice(DEVICE_A);
      const before = contents();

      expect(devices.setRoom(DEVICE_A, ROOM_ID)).toEqual(created);

      expect(contents()).toEqual(before);
    });

    it('moves a device whose contact is in the trash, and keeps the link', () => {
      addDevice(DEVICE_A, { contactId: OWN_CONTACT_ID });
      trashRow(context, 'contact', OWN_CONTACT_ID);

      expect(devices.setRoom(DEVICE_A, SECOND_ROOM_ID)).toMatchObject({
        roomId: SECOND_ROOM_ID,
        contactId: OWN_CONTACT_ID,
      });
    });

    it.each([
      [
        'a room of another property',
        FOREIGN_ROOM_ID,
        { code: 'assignment-mismatch', entity: 'device', column: 'property_id' },
      ],
      ['a missing room', MISSING_ID, { code: 'entity-not-found', entity: 'room', id: MISSING_ID }],
    ] as const)('refuses %s and writes nothing', (_case, roomId, detail) => {
      addDevice(DEVICE_A);

      const error = expectNothingWritten(() => devices.setRoom(DEVICE_A, roomId));

      expect(error).toMatchObject({ detail });
    });

    it.each([
      ['room', SECOND_ROOM_ID],
      ['floor', FLOOR_ID],
      ['property', PROPERTY_ID],
    ] as const)('refuses a room below a %s in the trash, naming it', (entity, id) => {
      addDevice(DEVICE_A);
      trashRow(context, entity, id);

      const error = expectNothingWritten(() => devices.setRoom(DEVICE_A, SECOND_ROOM_ID));

      expect(error).toMatchObject({ detail: { code: 'entity-deleted', entity, id } });
    });

    it('checks the property in full when the room is removed or stays the same', () => {
      addDevice(DEVICE_A);
      trashRow(context, 'property', PROPERTY_ID);
      const detail = { code: 'entity-deleted', entity: 'property', id: PROPERTY_ID };

      expect(expectNothingWritten(() => devices.setRoom(DEVICE_A, null))).toMatchObject({ detail });
      expect(expectNothingWritten(() => devices.setRoom(DEVICE_A, ROOM_ID))).toMatchObject({
        detail,
      });
    });

    it('refuses a device that is missing or in the trash, before it reads the room', () => {
      addDevice(DEVICE_A);
      trashRow(context, 'device', DEVICE_A);

      expect(expectNothingWritten(() => devices.setRoom(DEVICE_A, MISSING_ID))).toMatchObject({
        detail: { code: 'entity-deleted', entity: 'device', id: DEVICE_A },
      });
      expect(expectNothingWritten(() => devices.setRoom(MISSING_ID, ROOM_ID))).toMatchObject({
        detail: { code: 'entity-not-found', entity: 'device', id: MISSING_ID },
      });
    });

    it('refuses undefined and other values that are no string as invalidId', () => {
      addDevice(DEVICE_A);

      expect(
        expectNothingWritten(() => devices.setRoom(DEVICE_A, undefined as unknown as null)),
      ).toMatchObject({ code: 'invalidId', entity: 'room', column: 'id' });
      for (const [, id] of NON_STRING_IDS) {
        expect(expectNothingWritten(() => devices.setRoom(DEVICE_A, id as EntityId))).toMatchObject(
          { code: 'invalidId', entity: 'room', column: 'id' },
        );
        expect(expectNothingWritten(() => devices.setRoom(id as EntityId, ROOM_ID))).toMatchObject({
          code: 'invalidId',
          entity: 'device',
          column: 'id',
        });
      }
    });

    /** A document of `deviceId` (null for none) in ROOM, stored as it is. */
    const seedDocument = (id: EntityId, deviceId: EntityId | null): void =>
      insertRow(opened.database, 'document', {
        ...documentRow(id, { propertyId: PROPERTY_ID, roomId: ROOM_ID }),
        device_id: deviceId,
      });

    /** The stored rooms of the documents, by ID. */
    const documentRooms = () => contents().documents.map(({ roomId }) => roomId);

    it('moves its active documents along, each with an entry, and no other document', () => {
      addDevice(DEVICE_A);
      addDevice(DEVICE_B);
      seedDocument(DOCUMENT_A, DEVICE_A);
      seedDocument(DOCUMENT_B, DEVICE_A);
      seedDocument(DOCUMENT_C, DEVICE_B);
      seedDocument(DOCUMENT_D, null);
      // One with a kind this version does not know moves along and keeps it.
      setColumn(opened.database, 'document', DOCUMENT_B, 'kind', 'receipt');
      const before = contents();

      devices.setRoom(DEVICE_A, SECOND_ROOM_ID);

      expect(documentRooms()).toEqual([SECOND_ROOM_ID, SECOND_ROOM_ID, ROOM_ID, ROOM_ID]);
      expect(contents().documents[1]?.kind).toBe('receipt');
      const entry = {
        op: 'update',
        changedFields: '["room_id"]',
        changedAt: clock.readings.at(-1),
      };
      expect(entriesSince(before)).toEqual([
        { ...entry, entity: 'device', entityId: DEVICE_A },
        { ...entry, entity: 'document', entityId: DOCUMENT_A },
        { ...entry, entity: 'document', entityId: DOCUMENT_B },
      ]);

      devices.setRoom(DEVICE_A, null);
      expect(documentRooms()).toEqual([null, null, ROOM_ID, ROOM_ID]);
    });

    it('leaves its documents in the trash as they are', () => {
      addDevice(DEVICE_A);
      seedDocument(DOCUMENT_A, DEVICE_A);
      trashRow(context, 'document', DOCUMENT_A);
      const before = contents().documents;

      devices.setRoom(DEVICE_A, SECOND_ROOM_ID);

      expect(contents().documents).toEqual(before);
    });

    it('moves neither the device nor any document when one document fails', () => {
      addDevice(DEVICE_A);
      seedDocument(DOCUMENT_A, DEVICE_A);
      seedDocument(DOCUMENT_B, DEVICE_A);
      opened.client.exec(
        `CREATE TEMP TRIGGER fail_second_document BEFORE UPDATE ON document
         WHEN OLD.id = '${DOCUMENT_B}'
         BEGIN SELECT RAISE(ABORT, 'synthetic document failure'); END`,
      );

      const error = expectNothingWritten(() => devices.setRoom(DEVICE_A, SECOND_ROOM_ID));

      expect(error).toMatchObject({ detail: { code: 'write-failed', entity: 'document' } });
    });

    it('rolls the move back when its change_log entry fails', () => {
      addDevice(DEVICE_A);
      failChangeLogInserts(opened.client);

      const error = expectNothingWritten(() => devices.setRoom(DEVICE_A, SECOND_ROOM_ID));

      expect(error).toMatchObject({ detail: { code: 'write-failed', entity: 'change_log' } });
    });
  });

  describe('setContact', () => {
    it('links, replaces and removes the contact, each with one entry naming contact_id', () => {
      const created = addDevice(DEVICE_A);
      const before = contents();

      const linked = devices.setContact(DEVICE_A, OWN_CONTACT_ID);
      const linkedAt = clock.readings.at(-1);
      const replaced = devices.setContact(DEVICE_A, GLOBAL_CONTACT_ID);
      const replacedAt = clock.readings.at(-1);
      const removed = devices.setContact(DEVICE_A, null);
      const removedAt = clock.readings.at(-1);

      expect(linked).toEqual({ ...created, contactId: OWN_CONTACT_ID, updatedAt: linkedAt });
      expect(replaced).toEqual({ ...created, contactId: GLOBAL_CONTACT_ID, updatedAt: replacedAt });
      expect(removed).toEqual({ ...created, contactId: null, updatedAt: removedAt });
      expect(contents().devices).toEqual([asStoredRow(removed)]);
      expect(contents().contacts).toEqual(before.contacts);
      const entry = { entity: 'device', entityId: DEVICE_A, op: 'update' };
      expect(entriesSince(before)).toEqual([
        { ...entry, changedFields: '["contact_id"]', changedAt: linkedAt },
        { ...entry, changedFields: '["contact_id"]', changedAt: replacedAt },
        { ...entry, changedFields: '["contact_id"]', changedAt: removedAt },
      ]);
    });

    it('makes a contact of another property a contact for all, in the same transaction', () => {
      addDevice(DEVICE_A);
      const before = contents();
      const readingsBefore = clock.readings.length;

      const stored = devices.setContact(DEVICE_A, FOREIGN_CONTACT_ID);

      const writtenAt = clock.readings.at(-1);
      expect(clock.readings).toHaveLength(readingsBefore + 1);
      expect(stored.contactId).toBe(FOREIGN_CONTACT_ID);
      expect(contactPropertyOf(FOREIGN_CONTACT_ID)).toBeNull();
      expect(entriesSince(before)).toEqual([
        {
          entity: 'contact',
          entityId: FOREIGN_CONTACT_ID,
          op: 'update',
          changedFields: '["property_id"]',
          changedAt: writtenAt,
        },
        {
          entity: 'device',
          entityId: DEVICE_A,
          op: 'update',
          changedFields: '["contact_id"]',
          changedAt: writtenAt,
        },
      ]);
    });

    it('keeps the contact for all when the link is removed again', () => {
      addDevice(DEVICE_A);
      devices.setContact(DEVICE_A, FOREIGN_CONTACT_ID);

      devices.setContact(DEVICE_A, null);

      expect(contactPropertyOf(FOREIGN_CONTACT_ID)).toBeNull();
    });

    it('writes nothing for the contact the device already has', () => {
      const created = addDevice(DEVICE_A, { contactId: OWN_CONTACT_ID });
      const before = contents();

      expect(devices.setContact(DEVICE_A, OWN_CONTACT_ID)).toEqual(created);

      expect(contents()).toEqual(before);
    });

    it('refuses a contact in the trash or missing, and keeps the stored link', () => {
      addDevice(DEVICE_A, { contactId: GLOBAL_CONTACT_ID });
      trashRow(context, 'contact', OWN_CONTACT_ID);

      expect(
        expectNothingWritten(() => devices.setContact(DEVICE_A, OWN_CONTACT_ID)),
      ).toMatchObject({
        detail: { code: 'entity-deleted', entity: 'contact', id: OWN_CONTACT_ID },
      });
      expect(expectNothingWritten(() => devices.setContact(DEVICE_A, MISSING_ID))).toMatchObject({
        detail: { code: 'entity-not-found', entity: 'contact', id: MISSING_ID },
      });
      expect(devices.findById(DEVICE_A)?.contactId).toBe(GLOBAL_CONTACT_ID);
    });

    it('removes the link to a contact in the trash, but does not set it again', () => {
      addDevice(DEVICE_A, { contactId: OWN_CONTACT_ID });
      trashRow(context, 'contact', OWN_CONTACT_ID);

      expect(
        expectNothingWritten(() => devices.setContact(DEVICE_A, OWN_CONTACT_ID)),
      ).toMatchObject({ detail: { code: 'entity-deleted', entity: 'contact' } });
      expect(devices.setContact(DEVICE_A, null).contactId).toBeNull();
    });

    it('leaves the contact of another property as it was when the device row fails', () => {
      addDevice(DEVICE_A);
      failDeviceWrites();

      const error = expectNothingWritten(() => devices.setContact(DEVICE_A, FOREIGN_CONTACT_ID));

      expect(error).toMatchObject({ detail: { code: 'write-failed', entity: 'device' } });
      expect(contactPropertyOf(FOREIGN_CONTACT_ID)).toBe(OTHER_PROPERTY_ID);
    });

    it('leaves the contact of another property as it was when its own entry fails', () => {
      addDevice(DEVICE_A);
      failChangeLogInserts(opened.client);

      const error = expectNothingWritten(() => devices.setContact(DEVICE_A, FOREIGN_CONTACT_ID));

      expect(error).toMatchObject({ detail: { code: 'write-failed', entity: 'change_log' } });
      expect(contactPropertyOf(FOREIGN_CONTACT_ID)).toBe(OTHER_PROPERTY_ID);
    });

    it('refuses to link below a property in the trash, but removes a link there', () => {
      addDevice(DEVICE_A, { contactId: OWN_CONTACT_ID });
      trashRow(context, 'property', PROPERTY_ID);

      expect(
        expectNothingWritten(() => devices.setContact(DEVICE_A, FOREIGN_CONTACT_ID)),
      ).toMatchObject({
        detail: { code: 'entity-deleted', entity: 'property', id: PROPERTY_ID },
      });
      expect(contactPropertyOf(FOREIGN_CONTACT_ID)).toBe(OTHER_PROPERTY_ID);
      expect(devices.setContact(DEVICE_A, null).contactId).toBeNull();
    });

    it('refuses a device that is missing or in the trash, before it reads the contact', () => {
      addDevice(DEVICE_A);
      trashRow(context, 'device', DEVICE_A);

      expect(
        expectNothingWritten(() => devices.setContact(DEVICE_A, FOREIGN_CONTACT_ID)),
      ).toMatchObject({ detail: { code: 'entity-deleted', entity: 'device', id: DEVICE_A } });
      expect(expectNothingWritten(() => devices.setContact(MISSING_ID, null))).toMatchObject({
        detail: { code: 'entity-not-found', entity: 'device', id: MISSING_ID },
      });
    });

    it('refuses undefined and other values that are no string as invalidId', () => {
      addDevice(DEVICE_A);

      expect(
        expectNothingWritten(() => devices.setContact(DEVICE_A, undefined as unknown as null)),
      ).toMatchObject({ code: 'invalidId', entity: 'contact', column: 'id' });
      for (const [, id] of NON_STRING_IDS) {
        expect(
          expectNothingWritten(() => devices.setContact(DEVICE_A, id as EntityId)),
        ).toMatchObject({ code: 'invalidId', entity: 'contact', column: 'id' });
        expect(
          expectNothingWritten(() => devices.setContact(id as EntityId, OWN_CONTACT_ID)),
        ).toMatchObject({ code: 'invalidId', entity: 'device', column: 'id' });
      }
    });
  });
});
