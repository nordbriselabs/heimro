// The room a new document or device starts with (#479), over in-memory repositories.
import { describe, expect, it } from '@jest/globals';
import { DatabaseError } from '@nordbrise/home-core';

import { startRoomOf } from '../../../features/rooms/start-room';
import { fakeDeviceStore } from '../../../test-support/fake-device-store';
import {
  syntheticFloor,
  syntheticProperty,
  syntheticRoom,
} from '../../../test-support/fake-read-access';

function newStore() {
  return fakeDeviceStore({
    properties: [syntheticProperty('house', 'Haus'), syntheticProperty('barn', 'Scheune')],
    floors: [syntheticFloor('ground', 'house', 'EG', 0), syntheticFloor('loft', 'barn', 'DG', 0)],
    rooms: [syntheticRoom('kitchen', 'Küche', 'ground'), syntheticRoom('hay', 'Heu', 'loft')],
  });
}

describe('startRoomOf', () => {
  it.each([
    ['the room of the route', 'kitchen', 'kitchen'],
    ['none without a room in the route', undefined, null],
    ['none for a repeated one', ['kitchen', 'hay'], null],
    ['none for a room of another home', 'hay', null],
    ['none for an unknown room', 'cellar', null],
  ])('is %s', (_what, param, expected) => {
    expect(startRoomOf(newStore().access.repositories, 'house', param)).toBe(expected);
  });

  it('is none for a room in the trash', () => {
    const store = newStore();
    store.remove('room', 'kitchen');
    expect(startRoomOf(store.access.repositories, 'house', 'kitchen')).toBeNull();
  });

  it('stays the room of the route while the rooms cannot be read', () => {
    const store = newStore();
    store.failReads('floor', new DatabaseError({ code: 'read-failed', entity: 'floor' }));
    expect(startRoomOf(store.access.repositories, 'house', 'kitchen')).toBe('kitchen');
  });
});
