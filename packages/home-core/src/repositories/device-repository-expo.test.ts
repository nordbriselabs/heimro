/**
 * The Device repository on `openExpoLikeDatabase`, which keeps statements active as expo-sqlite
 * does (#127): every read and write works there, commits and leaves no statement active.
 * Synthetic data only.
 */
import { randomFillSync } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setUpConnection } from '../database/connection';
import { runMigrations } from '../migrations/runner';
import { ensureDeviceId } from '../store/device-id';
import { openExpoLikeDatabase, type ExpoLikeDatabase } from '../testing/expo-like-database';
import { databaseErrorOf, steppingClock, valueOf } from '../testing/repository-test-kit';
import {
  contactRow,
  floorRow,
  insertRow,
  loggedChanges,
  moveToTrash,
  propertyRow,
  roomRow,
  storedRow,
} from '../testing/trash-seed';
import { createUuidV7Generator } from '../uuid';
import { createDeviceRepository, type DeviceRepository } from './device-repository';

const PROPERTY = '019a8f3c-5e2b-7d41-9c3a-000000000001';
const OTHER_PROPERTY = '019a8f3c-5e2b-7d41-9c3a-000000000002';
const FLOOR = '019a8f3c-5e2b-7d41-9c3a-000000000011';
const FOREIGN_FLOOR = '019a8f3c-5e2b-7d41-9c3a-000000000012';
const ROOM = '019a8f3c-5e2b-7d41-9c3a-000000000031';
const SECOND_ROOM = '019a8f3c-5e2b-7d41-9c3a-000000000032';
const FOREIGN_ROOM = '019a8f3c-5e2b-7d41-9c3a-000000000033';
const OWN_CONTACT = '019a8f3c-5e2b-7d41-9c3a-0000000000c1';
const FOREIGN_CONTACT = '019a8f3c-5e2b-7d41-9c3a-0000000000c3';
const SECOND_FOREIGN_CONTACT = '019a8f3c-5e2b-7d41-9c3a-0000000000c4';
const TRASHED_CONTACT = '019a8f3c-5e2b-7d41-9c3a-0000000000c5';
const DEVICE_A = '019a8f3c-5e2b-7d41-9c3a-0000000000d1';
const DEVICE_B = '019a8f3c-5e2b-7d41-9c3a-0000000000d2';

describe('DeviceRepository on the expo-sqlite stand-in', () => {
  let opened: ExpoLikeDatabase;
  let devices: DeviceRepository;

  /** How many rows `device` holds, active or in the trash. */
  const storedDevices = (): number =>
    opened.db.all<{ n: number }>(sql`SELECT count(*) AS n FROM device`)[0]?.n ?? -1;

  beforeEach(() => {
    opened = openExpoLikeDatabase(':memory:');
    setUpConnection(opened.db);
    const clock = steppingClock();
    const database = runMigrations(opened.db, {
      clock,
      copyBeforeMigrating: { kind: 'none' },
    }).database;
    if (database === null) throw new Error('the bundled migrations did not run to the end');
    const deviceId = ensureDeviceId(
      database,
      createUuidV7Generator({ clock, randomValues: (bytes) => randomFillSync(bytes) }),
    );
    devices = createDeviceRepository({ db: database, clock, deviceId });
    insertRow(database, 'property', propertyRow(PROPERTY));
    insertRow(database, 'property', propertyRow(OTHER_PROPERTY));
    insertRow(database, 'floor', floorRow(FLOOR, PROPERTY));
    insertRow(database, 'floor', floorRow(FOREIGN_FLOOR, OTHER_PROPERTY));
    insertRow(database, 'room', roomRow(ROOM, FLOOR));
    insertRow(database, 'room', roomRow(SECOND_ROOM, FLOOR));
    insertRow(database, 'room', roomRow(FOREIGN_ROOM, FOREIGN_FLOOR));
    insertRow(database, 'contact', contactRow(OWN_CONTACT, PROPERTY));
    insertRow(database, 'contact', contactRow(FOREIGN_CONTACT, OTHER_PROPERTY));
    insertRow(database, 'contact', contactRow(SECOND_FOREIGN_CONTACT, OTHER_PROPERTY));
    insertRow(database, 'contact', contactRow(TRASHED_CONTACT, PROPERTY));
    moveToTrash(database, 'contact', TRASHED_CONTACT, { marker: TRASHED_CONTACT });
  });

  afterEach(() => {
    opened.close();
  });

  it('creates, finds, lists and updates devices and leaves no statement active', () => {
    const inRoom = valueOf(
      devices.create(DEVICE_A, {
        propertyId: PROPERTY,
        roomId: ROOM,
        contactId: OWN_CONTACT,
        name: 'Heizung',
        installedAt: '2021-06-15',
      }),
    );
    expect(opened.activeStatements()).toBe(0);
    const ofProperty = valueOf(
      devices.create(DEVICE_B, { propertyId: PROPERTY, name: 'Waschmaschine' }),
    );
    expect(opened.activeStatements()).toBe(0);

    expect(devices.findById(DEVICE_A)).toEqual(inRoom);
    expect(opened.activeStatements()).toBe(0);
    expect(devices.listByProperty(PROPERTY)).toEqual([inRoom, ofProperty]);
    expect(opened.activeStatements()).toBe(0);
    expect(devices.listByRoom(ROOM)).toEqual([inRoom]);
    expect(opened.activeStatements()).toBe(0);
    expect(devices.listByContact(OWN_CONTACT)).toEqual([inRoom]);
    expect(opened.activeStatements()).toBe(0);

    const updated = valueOf(devices.update(DEVICE_A, { name: 'Therme', installedAt: null }));
    expect(opened.activeStatements()).toBe(0);
    expect(storedRow(opened.db, 'device', DEVICE_A)).toMatchObject({
      property_id: PROPERTY,
      room_id: ROOM,
      contact_id: OWN_CONTACT,
      name: 'Therme',
      installed_at: null,
      deleted_at: null,
    });

    // An update without a new value commits too, and writes nothing.
    const entriesBefore = loggedChanges(opened.db).length;
    expect(valueOf(devices.update(DEVICE_A, { name: 'Therme' }))).toEqual(updated);
    expect(opened.activeStatements()).toBe(0);
    expect(loggedChanges(opened.db)).toHaveLength(entriesBefore);
  });

  it('changes and removes the room, each in a committed transaction', () => {
    valueOf(devices.create(DEVICE_A, { propertyId: PROPERTY, roomId: ROOM, name: 'Heizung' }));
    const entriesBefore = loggedChanges(opened.db).length;

    expect(devices.setRoom(DEVICE_A, SECOND_ROOM).roomId).toBe(SECOND_ROOM);
    expect(opened.activeStatements()).toBe(0);
    expect(devices.setRoom(DEVICE_A, null).roomId).toBeNull();
    expect(opened.activeStatements()).toBe(0);

    expect(storedRow(opened.db, 'device', DEVICE_A)).toMatchObject({
      property_id: PROPERTY,
      room_id: null,
    });
    expect(loggedChanges(opened.db).slice(entriesBefore)).toEqual([
      expect.objectContaining({ entity: 'device', op: 'update', changed_fields: '["room_id"]' }),
      expect.objectContaining({ entity: 'device', op: 'update', changed_fields: '["room_id"]' }),
    ]);

    const mismatch = databaseErrorOf(() => devices.setRoom(DEVICE_A, FOREIGN_ROOM));
    expect(mismatch.detail).toEqual({
      code: 'assignment-mismatch',
      entity: 'device',
      column: 'property_id',
    });
    expect(opened.activeStatements()).toBe(0);
    expect(storedRow(opened.db, 'device', DEVICE_A)).toMatchObject({ room_id: null });
  });

  it('changes fields, room and contact in one committed transaction', () => {
    valueOf(devices.create(DEVICE_A, { propertyId: PROPERTY, roomId: ROOM, name: 'Heizung' }));

    valueOf(
      devices.change(DEVICE_A, {
        name: 'Therme',
        roomId: SECOND_ROOM,
        contactId: FOREIGN_CONTACT,
      }),
    );

    expect(opened.activeStatements()).toBe(0);
    expect(storedRow(opened.db, 'device', DEVICE_A)).toMatchObject({
      name: 'Therme',
      room_id: SECOND_ROOM,
      contact_id: FOREIGN_CONTACT,
    });

    const refused = databaseErrorOf(() =>
      devices.change(DEVICE_A, { name: 'Anders', contactId: TRASHED_CONTACT }),
    );
    expect(refused.detail).toMatchObject({ code: 'entity-deleted', entity: 'contact' });
    expect(opened.activeStatements()).toBe(0);
    expect(storedRow(opened.db, 'device', DEVICE_A)).toMatchObject({ name: 'Therme' });
  });

  it('links a contact of another property and makes it a contact for all, in one commit', () => {
    const entriesBefore = loggedChanges(opened.db).length;

    valueOf(
      devices.create(DEVICE_A, {
        propertyId: PROPERTY,
        contactId: FOREIGN_CONTACT,
        name: 'Heizung',
      }),
    );
    expect(opened.activeStatements()).toBe(0);
    expect(devices.setContact(DEVICE_A, SECOND_FOREIGN_CONTACT).contactId).toBe(
      SECOND_FOREIGN_CONTACT,
    );
    expect(opened.activeStatements()).toBe(0);
    expect(devices.setContact(DEVICE_A, null).contactId).toBeNull();
    expect(opened.activeStatements()).toBe(0);

    expect(storedRow(opened.db, 'contact', FOREIGN_CONTACT)).toMatchObject({ property_id: null });
    expect(storedRow(opened.db, 'contact', SECOND_FOREIGN_CONTACT)).toMatchObject({
      property_id: null,
    });
    expect(
      loggedChanges(opened.db)
        .slice(entriesBefore)
        .map(({ entity, entity_id: id, op, changed_fields: fields }) => ({
          entity,
          id,
          op,
          fields,
        })),
    ).toEqual([
      { entity: 'contact', id: FOREIGN_CONTACT, op: 'update', fields: '["property_id"]' },
      { entity: 'device', id: DEVICE_A, op: 'insert', fields: null },
      { entity: 'contact', id: SECOND_FOREIGN_CONTACT, op: 'update', fields: '["property_id"]' },
      { entity: 'device', id: DEVICE_A, op: 'update', fields: '["contact_id"]' },
      { entity: 'device', id: DEVICE_A, op: 'update', fields: '["contact_id"]' },
    ]);
  });

  it('rolls back a refused create and a refused link, and stays usable', () => {
    const inTrash = databaseErrorOf(() =>
      devices.create(DEVICE_A, {
        propertyId: PROPERTY,
        contactId: TRASHED_CONTACT,
        name: 'Heizung',
      }),
    );
    expect(inTrash.detail).toEqual({
      code: 'entity-deleted',
      entity: 'contact',
      id: TRASHED_CONTACT,
    });
    expect(opened.activeStatements()).toBe(0);
    expect(storedDevices()).toBe(0);

    valueOf(devices.create(DEVICE_A, { propertyId: PROPERTY, name: 'Heizung' }));
    // The retry writes the contact first and then finds the device: the rollback takes both back.
    const retry = databaseErrorOf(() =>
      devices.create(DEVICE_A, {
        propertyId: PROPERTY,
        contactId: FOREIGN_CONTACT,
        name: 'Heizung',
      }),
    );
    expect(retry.detail).toEqual({ code: 'entity-exists', entity: 'device', id: DEVICE_A });
    expect(opened.activeStatements()).toBe(0);
    expect(storedRow(opened.db, 'contact', FOREIGN_CONTACT)).toMatchObject({
      property_id: OTHER_PROPERTY,
    });

    expect(
      databaseErrorOf(() => devices.setContact(DEVICE_A, TRASHED_CONTACT)).detail,
    ).toMatchObject({ code: 'entity-deleted', entity: 'contact' });
    expect(opened.activeStatements()).toBe(0);
    expect(storedDevices()).toBe(1);
    expect(devices.setContact(DEVICE_A, OWN_CONTACT).contactId).toBe(OWN_CONTACT);
    expect(opened.activeStatements()).toBe(0);
  });
});
