/**
 * A `ready` data access for Jest whose Device repository can create and change Devices, over the
 * Contact store (`fake-contact-store.ts`), so "Neuer Kontakt" works from the form of a device.
 * `device.create` and `device.change` store into memory, all or nothing like the real transaction:
 * texts are checked with `home-core`'s own rules (`checkDevicePatch`), a new Room or Contact must
 * be there, one that did not change is not checked. A queued failure is thrown before anything is
 * stored; `landThenFail` stores first and then throws, like a `COMMIT` that reported an error but
 * landed. Every other method is missing, so a test that needs more fails loudly. Outside
 * `__tests__/`, because Jest runs every file there as a test file. Import it from tests only.
 * Synthetic data only.
 */
import {
  checkDevicePatch,
  DatabaseError,
  type Contact,
  type Device,
  type DevicePatch,
  type Document,
  type EntityId,
  type Floor,
  type Property,
  type Room,
} from '@nordbrise/home-core';

import type { ReadyDataAccess } from '../services/data-access/data-access';
import type { Repositories } from '../services/data-access/guarded-repositories';
import { fakeContactStore } from './fake-contact-store';
import type { QueuedFailure } from './fake-property-store';
import { syntheticDevice } from './fake-read-access';

/** What the store starts with. */
export interface FakeDeviceStoreData {
  readonly properties: readonly Property[];
  readonly floors?: readonly Floor[];
  readonly rooms?: readonly Room[];
  readonly contacts?: readonly Contact[];
  readonly devices?: readonly Device[];
  readonly documents?: readonly Document[];
}

/** The rows a test can move to the trash. */
type Removable = 'property' | 'room' | 'contact' | 'device';

/** The reads a test can make fail. */
type FailingRead = 'device' | 'floor' | 'contact' | 'document';

/** The fake access with what the test inspects and steers. */
export interface FakeDeviceStore {
  readonly access: ReadyDataAccess;
  /** The active Devices as stored now. */
  readonly devices: () => readonly Device[];
  /** The active Contacts as stored now. */
  readonly contacts: () => readonly Contact[];
  /** How many calls of `create` and `change` there were. */
  readonly writeCalls: () => number;
  /** Makes the next calls of `create` or `change` fail, one entry per call. */
  queueFailure(failure: QueuedFailure): void;
  /** Makes every read of `entity` throw `error` until it is called with null. */
  failReads(entity: FailingRead, error: unknown): void;
  /** Moves the row to the trash, as deleting it on another screen would. */
  remove(entity: Removable, id: EntityId): void;
  /** Takes the Device `device` out of the trash. */
  restoreDevice(device: Device): void;
}

/** A store over `data`; `newId` as in `fakeContactStore`. */
export function fakeDeviceStore(data: FakeDeviceStoreData): FakeDeviceStore {
  const base = fakeContactStore(data);
  let devices = [...(data.devices ?? [])];
  let rooms = [...(data.rooms ?? [])];
  const trashedDevices = new Set<EntityId>();
  const failures: QueuedFailure[] = [];
  const readErrors = new Map<FailingRead, unknown>();
  let writeCalls = 0;

  const read = <T>(entity: FailingRead, value: () => T): T => {
    const error = readErrors.get(entity);
    if (error !== undefined) throw error;
    return value();
  };
  const requireRow = (entity: Removable, id: EntityId, found: boolean): void => {
    if (!found) throw new DatabaseError({ code: 'entity-deleted', entity, id });
  };
  const requireRoom = (id: EntityId | null): void => {
    if (id !== null) {
      requireRow(
        'room',
        id,
        rooms.some((room) => room.id === id),
      );
    }
  };
  const requireContact = (id: EntityId | null): void => {
    if (id !== null) {
      requireRow(
        'contact',
        id,
        base.contacts().some((contact) => contact.id === id),
      );
    }
  };

  /** Checks `patch`, then stores what `write` makes of the cleaned values unless a failure waits. */
  const run = (patch: DevicePatch, write: (cleaned: DevicePatch) => Device) => {
    writeCalls += 1;
    const checked = checkDevicePatch(patch);
    if (!checked.ok) return checked;
    const failure = failures.shift();
    if (failure?.kind === 'throw') throw failure.error;
    const device = write(checked.value);
    devices = [...devices.filter(({ id }) => id !== device.id), device];
    if (failure?.kind === 'landThenFail') throw failure.error;
    return { ok: true, value: device } as const;
  };

  const create: Repositories['device']['create'] = (
    id,
    { propertyId, roomId = null, contactId = null, ...fields },
  ) =>
    run(fields, ({ name = '', ...cleaned }) => {
      const home = base.access.repositories.property.findById(propertyId);
      requireRow('property', propertyId, home !== null);
      requireRoom(roomId);
      requireContact(contactId);
      if (devices.some((device) => device.id === id)) {
        throw new DatabaseError({ code: 'entity-exists', entity: 'device', id });
      }
      return { ...syntheticDevice(id, propertyId, name, roomId), ...cleaned, contactId };
    });

  const change: Repositories['device']['change'] = (id, { roomId, contactId, ...fields }) =>
    run(fields, (cleaned) => {
      const current = devices.find((device) => device.id === id);
      if (current === undefined) {
        throw new DatabaseError({ code: 'entity-deleted', entity: 'device', id });
      }
      if (roomId !== undefined && roomId !== current.roomId) requireRoom(roomId);
      if (contactId !== undefined && contactId !== current.contactId) requireContact(contactId);
      return {
        ...current,
        ...cleaned,
        roomId: roomId === undefined ? current.roomId : roomId,
        contactId: contactId === undefined ? current.contactId : contactId,
      };
    });

  const { property, contact, document } = base.access.repositories;
  const repositories = {
    property,
    contact: {
      ...contact,
      findById: (id: EntityId) => read('contact', () => contact.findById(id)),
      listByProperty: (id: EntityId) => read('contact', () => contact.listByProperty(id)),
    },
    floor: {
      listByProperty: (propertyId: EntityId) =>
        read('floor', () => (data.floors ?? []).filter((floor) => floor.propertyId === propertyId)),
    },
    room: { listByFloor: (floorId: EntityId) => rooms.filter((room) => room.floorId === floorId) },
    device: {
      create,
      change,
      findById: (id: EntityId) =>
        read('device', () => devices.find((device) => device.id === id) ?? null),
      listByProperty: (propertyId: EntityId) =>
        read('device', () => devices.filter((device) => device.propertyId === propertyId)),
      listByContact: (contactId: EntityId) =>
        devices.filter((device) => device.contactId === contactId),
      countCascade: (id: EntityId) => {
        if (devices.some((device) => device.id === id)) return {};
        const code = trashedDevices.has(id) ? 'entity-deleted' : 'entity-not-found';
        throw new DatabaseError({ code, entity: 'device', id });
      },
    },
    document: {
      ...document,
      listByProperty: () => data.documents ?? [],
      listByDevice: (deviceId: EntityId) =>
        read('document', () => (data.documents ?? []).filter((one) => one.deviceId === deviceId)),
    },
  };

  return {
    // Only the listed methods exist; the cast is the point of a partial fake.
    access: { ...base.access, repositories: repositories as unknown as Repositories },
    devices: () => devices,
    contacts: base.contacts,
    writeCalls: () => writeCalls,
    queueFailure: (failure) => failures.push(failure),
    failReads: (entity, error) => {
      if (error === null) readErrors.delete(entity);
      else readErrors.set(entity, error);
    },
    remove: (entity, id) => {
      if (entity === 'property') base.removeProperty(id);
      if (entity === 'contact') base.removeContact(id);
      if (entity === 'room') rooms = rooms.filter((room) => room.id !== id);
      if (entity === 'device') {
        devices = devices.filter((device) => device.id !== id);
        trashedDevices.add(id);
      }
    },
    restoreDevice: (device) => {
      trashedDevices.delete(device.id);
      devices = [...devices, device];
    },
  };
}
