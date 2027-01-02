import { describe, expect, it, jest } from '@jest/globals';
import { DatabaseError, type DatabaseErrorDetail } from '@nordbrise/home-core';

import {
  readStoredInput,
  recheckDevice,
  saveDevice,
  type DeviceFormInput,
  type DeviceTarget,
} from '../../../features/devices/save-device';
import { EntryDeletedError } from '../../../services/data-access/entry-deleted';
import { fakeDeviceStore } from '../../../test-support/fake-device-store';
import {
  syntheticContact,
  syntheticDevice,
  syntheticFloor,
  syntheticProperty,
  syntheticRoom,
} from '../../../test-support/fake-read-access';

const HOUSE_ID = '01900000-0000-7000-8000-0000000000a1';
const FLOOR_ID = '01900000-0000-7000-8000-0000000000b1';
const DEVICE_ID = '01900000-0000-7000-8000-0000000000d1';
const ROOM_ID = '01900000-0000-7000-8000-0000000000e1';
const CONTACT_ID = '01900000-0000-7000-8000-0000000000c1';
const NEW: DeviceTarget = { kind: 'new', id: DEVICE_ID, propertyId: HOUSE_ID };
const STORED: DeviceTarget = { kind: 'stored', id: DEVICE_ID };
const INPUT: DeviceFormInput = {
  name: ' Heizung ',
  manufacturer: 'Beispielwerk',
  model: '',
  serialNumber: ' ',
  installedAt: '3.2.2020',
  roomId: ROOM_ID,
  contactId: CONTACT_ID,
  note: '',
};
const HEATING = {
  ...syntheticDevice(DEVICE_ID, HOUSE_ID, 'Heizung', ROOM_ID),
  manufacturer: 'Beispielwerk',
  installedAt: '2020-02-03',
  contactId: CONTACT_ID,
};
const COMMIT_FAILED = new DatabaseError({
  code: 'write-failed',
  step: 'commit',
  reason: 'error',
  entity: null,
});

const newStore = (devices = [HEATING]) =>
  fakeDeviceStore({
    properties: [syntheticProperty(HOUSE_ID, 'Haus')],
    floors: [syntheticFloor(FLOOR_ID, HOUSE_ID, 'EG', 0)],
    rooms: [syntheticRoom(ROOM_ID, 'Keller', FLOOR_ID)],
    contacts: [syntheticContact(CONTACT_ID, 'Muster GmbH')],
    devices,
  });

describe('saveDevice', () => {
  it('stores a new device for its home, cleaned, and returns it', () => {
    const store = newStore([]);

    const outcome = saveDevice(store.access.repositories, NEW, INPUT);

    expect(outcome).toEqual({ kind: 'saved', device: store.devices()[0] });
    expect(store.devices()).toEqual([HEATING]);
  });

  it('changes a stored device in one call', () => {
    const store = newStore();
    const input = { ...INPUT, name: 'Therme', roomId: null, installedAt: '' };

    expect(saveDevice(store.access.repositories, STORED, input).kind).toBe('saved');

    expect(store.devices()).toEqual([
      { ...HEATING, name: 'Therme', roomId: null, installedAt: null },
    ]);
    expect(store.writeCalls()).toBe(1);
  });

  it('reports an unreadable day with every other issue, without asking the repository', () => {
    const store = newStore();
    const input = { ...INPUT, name: '', model: 'x'.repeat(121), installedAt: 'gestern' };

    expect(saveDevice(store.access.repositories, STORED, input)).toMatchObject({
      kind: 'invalid',
      issues: {
        name: { code: 'required' },
        model: { code: 'tooLong' },
        installedAt: { code: 'unreadable' },
      },
    });
    expect(
      saveDevice(store.access.repositories, STORED, { ...INPUT, installedAt: '3.2.20' }),
    ).toEqual({ kind: 'invalid', issues: { installedAt: { code: 'shortYear' } } });
    expect(store.writeCalls()).toBe(0);
  });

  it('hands over the issues of the repository by field', () => {
    const input = { ...INPUT, installedAt: '30.2.2020' };

    expect(saveDevice(newStore().access.repositories, STORED, input)).toEqual({
      kind: 'invalid',
      issues: { installedAt: { field: 'installedAt', code: 'invalidDay' } },
    });
  });

  it('puts changed input into the device an earlier try of the same form had stored', () => {
    const store = newStore([]);
    store.queueFailure({ kind: 'landThenFail', error: COMMIT_FAILED });
    expect(saveDevice(store.access.repositories, NEW, INPUT)).toEqual({
      kind: 'failed',
      error: COMMIT_FAILED,
    });

    saveDevice(store.access.repositories, NEW, { ...INPUT, note: 'Neu' });

    expect(store.devices()).toEqual([{ ...HEATING, note: 'Neu' }]);
  });

  it.each<[DatabaseErrorDetail, unknown]>([
    [
      { code: 'entity-deleted', entity: 'device', id: DEVICE_ID },
      { kind: 'gone', entity: 'device' },
    ],
    [
      { code: 'entity-not-found', entity: 'property', id: HOUSE_ID },
      { kind: 'gone', entity: 'property' },
    ],
    [
      { code: 'entity-deleted', entity: 'room', id: ROOM_ID },
      { kind: 'invalid', issues: { roomId: { code: 'gone' } } },
    ],
    [
      { code: 'entity-deleted', entity: 'floor', id: FLOOR_ID },
      { kind: 'invalid', issues: { roomId: { code: 'gone' } } },
    ],
    [
      { code: 'entity-not-found', entity: 'contact', id: CONTACT_ID },
      { kind: 'invalid', issues: { contactId: { code: 'gone' } } },
    ],
  ])('says what is gone for %j', (detail, expected) => {
    const store = newStore();
    store.queueFailure({ kind: 'throw', error: new DatabaseError(detail) });

    expect(saveDevice(store.access.repositories, STORED, INPUT)).toEqual(expected);
  });

  it.each([
    new Error('unexpected'),
    new DatabaseError({ code: 'entity-deleted', entity: 'wall', id: ROOM_ID }),
  ])('hands over any other error (%s)', (error) => {
    const store = newStore();
    store.queueFailure({ kind: 'throw', error });

    expect(saveDevice(store.access.repositories, STORED, INPUT)).toEqual({ kind: 'failed', error });
  });
});

describe('readStoredInput', () => {
  it('gives what is stored as the form shows it, and an empty form for a new device', () => {
    const { repositories } = newStore([]).access;
    expect(readStoredInput(repositories, NEW)).toEqual({
      name: '',
      manufacturer: '',
      model: '',
      serialNumber: '',
      installedAt: '',
      roomId: null,
      contactId: null,
      note: '',
    });

    saveDevice(repositories, NEW, INPUT);

    const shown = { ...INPUT, name: 'Heizung', serialNumber: '', installedAt: '03.02.2020' };
    expect(readStoredInput(repositories, NEW)).toEqual(shown);
    expect(readStoredInput(repositories, STORED)).toEqual(shown);
  });

  it('gives null if a stored device is gone or the read fails', () => {
    const store = newStore([]);
    expect(readStoredInput(store.access.repositories, STORED)).toBeNull();

    store.failReads('device', COMMIT_FAILED);
    expect(readStoredInput(store.access.repositories, NEW)).toBeNull();
  });
});

describe('recheckDevice', () => {
  const recheck = (input: Partial<DeviceFormInput> = {}, devices = [HEATING]) =>
    recheckDevice(newStore(devices).access.repositories, STORED, { ...INPUT, ...input }).kind;

  it('compares the stored device with the cleaned input', () => {
    expect(recheck()).toBe('saved');
    expect(recheck({ note: 'Neu' })).toBe('not-saved');
    expect(recheck({ roomId: null })).toBe('not-saved');
    expect(recheck({ contactId: null })).toBe('not-saved');
    // Changed to something refused after the try: never stored.
    expect(recheck({ name: '' })).toBe('not-saved');
    expect(recheck({ installedAt: 'gestern' })).toBe('not-saved');
  });

  it('says that a stored device is deleted, in the trash or for good, not that it is not saved', () => {
    const result = recheckDevice(newStore([]).access.repositories, STORED, INPUT);

    expect(result).toEqual({ kind: 'failed', error: expect.any(EntryDeletedError) });
  });

  it('tells a new device that landed and went to the trash from one that did not land', () => {
    const store = newStore([]);
    const { repositories } = store.access;
    expect(recheckDevice(repositories, NEW, INPUT)).toEqual({ kind: 'not-saved' });

    store.queueFailure({ kind: 'landThenFail', error: COMMIT_FAILED });
    saveDevice(repositories, NEW, INPUT);
    store.remove('device', DEVICE_ID);
    expect(recheckDevice(repositories, NEW, INPUT)).toEqual({
      kind: 'failed',
      error: expect.any(EntryDeletedError),
    });

    store.restoreDevice(HEATING);
    expect(recheckDevice(repositories, NEW, INPUT).kind).toBe('saved');
  });

  it('says that the home of a new device is deleted, also if the device went with it (#763)', () => {
    const store = newStore([]);
    const { repositories } = store.access;
    const homeDeleted = { kind: 'failed', error: { code: 'parentDeleted', parent: 'property' } };
    store.queueFailure({ kind: 'landThenFail', error: COMMIT_FAILED });
    saveDevice(repositories, NEW, INPUT);
    store.remove('property', HOUSE_ID);
    store.remove('device', DEVICE_ID);

    expect(recheckDevice(repositories, NEW, INPUT)).toMatchObject(homeDeleted);
    // A stored device only says that it is deleted itself.
    expect(recheckDevice(repositories, STORED, INPUT)).toEqual({
      kind: 'failed',
      error: expect.any(EntryDeletedError),
    });
  });

  it('hands over a failed read', () => {
    const store = newStore([]);
    const { device } = store.access.repositories;
    jest.spyOn(device, 'countCascade').mockImplementation(() => {
      throw COMMIT_FAILED;
    });
    const failed = { kind: 'failed', error: COMMIT_FAILED };
    expect(recheckDevice(store.access.repositories, NEW, INPUT)).toEqual(failed);

    store.failReads('device', COMMIT_FAILED);
    expect(recheckDevice(store.access.repositories, NEW, INPUT)).toEqual(failed);
  });
});
