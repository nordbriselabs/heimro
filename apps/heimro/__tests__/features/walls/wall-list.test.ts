import { describe, expect, it } from '@jest/globals';
import { DatabaseError } from '@nordbrise/home-core';

import { findRoomWithWalls, readWalls } from '../../../features/walls/wall-list';
import { syntheticRoom, syntheticWall } from '../../../test-support/fake-read-access';
import { fakeWallStore } from '../../../test-support/fake-wall-store';

const KITCHEN_ID = '01900000-0000-7000-8000-000000000001';
const BATH_ID = '01900000-0000-7000-8000-000000000003';
const MISSING_ID = '01900000-0000-7000-8000-0000000000ff';
const kitchen = syntheticRoom(KITCHEN_ID, 'Küche');
const north = syntheticWall('01900000-0000-7000-8000-000000000002', KITCHEN_ID, 'Nordwand');
const east = syntheticWall('01900000-0000-7000-8000-000000000004', KITCHEN_ID, 'Ostwand');
const bathWall = syntheticWall('01900000-0000-7000-8000-000000000005', BATH_ID, 'Südwand');
const readFailed = new DatabaseError({ code: 'read-failed', entity: 'wall' });

function store() {
  return fakeWallStore({
    rooms: [kitchen, syntheticRoom(BATH_ID, 'Bad')],
    walls: [north, bathWall, east],
  });
}

describe('readWalls', () => {
  it("reads the room's walls in the order the repository returns them", () => {
    expect(readWalls(store().access.repositories, KITCHEN_ID)).toEqual({
      kind: 'read',
      walls: [north, east],
    });
  });

  it('returns a failed read instead of throwing', () => {
    const walls = store();
    walls.queueReadFailure(readFailed);

    expect(readWalls(walls.access.repositories, KITCHEN_ID)).toEqual({
      kind: 'failed',
      error: readFailed,
    });
  });
});

describe('findRoomWithWalls', () => {
  it('returns the room with only its own walls', () => {
    expect(findRoomWithWalls(store().access.repositories, KITCHEN_ID)).toEqual({
      room: kitchen,
      walls: [north, east],
    });
  });

  it('returns the room with no walls when it has none', () => {
    const walls = fakeWallStore({ rooms: [kitchen] });

    expect(findRoomWithWalls(walls.access.repositories, KITCHEN_ID)).toEqual({
      room: kitchen,
      walls: [],
    });
  });

  it('returns null for a room that is not there, without reading walls', () => {
    const walls = store();
    walls.queueReadFailure(readFailed);

    expect(findRoomWithWalls(walls.access.repositories, MISSING_ID)).toBeNull();
  });

  it('lets a failed read of the walls through, so the frame explains it', () => {
    const walls = store();
    walls.queueReadFailure(readFailed);

    expect(() => findRoomWithWalls(walls.access.repositories, KITCHEN_ID)).toThrow(readFailed);
  });
});
