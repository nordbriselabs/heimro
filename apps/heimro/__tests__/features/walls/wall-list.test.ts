import { describe, expect, it, jest } from '@jest/globals';
import { DatabaseError } from '@nordbrise/home-core';

import { findRoomWithWalls, readWalls } from '../../../features/walls/wall-list';
import { syntheticRoom, syntheticWall } from '../../../test-support/fake-read-access';
import { fakeWallStore, syntheticWallPhoto } from '../../../test-support/fake-wall-store';

const PHOTO_A = '01900000-0000-7000-8000-0000000000d1';
const PHOTO_B = '01900000-0000-7000-8000-0000000000d2';
const PHOTO_C = '01900000-0000-7000-8000-0000000000d3';
const PHOTO_D = '01900000-0000-7000-8000-0000000000d4';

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
      wallPhotos: new Map(),
    });
  });

  it('returns the room with no walls when it has none', () => {
    const walls = fakeWallStore({ rooms: [kitchen] });

    expect(findRoomWithWalls(walls.access.repositories, KITCHEN_ID)).toEqual({
      room: kitchen,
      walls: [],
      wallPhotos: new Map(),
    });
  });

  it("keys the room's photo summaries by wall, from one read for the whole room", () => {
    const older = syntheticWallPhoto(PHOTO_A, KITCHEN_ID, north.id, 1_000);
    const newer = syntheticWallPhoto(PHOTO_B, KITCHEN_ID, north.id, 2_000);
    const eastPhoto = syntheticWallPhoto(PHOTO_C, KITCHEN_ID, east.id);
    const bathPhoto = syntheticWallPhoto(PHOTO_D, BATH_ID, bathWall.id);
    const walls = fakeWallStore({
      rooms: [kitchen],
      walls: [north, east],
      photos: [newer, bathPhoto, older, eastPhoto],
    });
    const summaries = jest.spyOn(walls.access.repositories.photo, 'listWallSummariesByRoom');

    const found = findRoomWithWalls(walls.access.repositories, KITCHEN_ID);

    expect(summaries.mock.calls).toEqual([[KITCHEN_ID]]);
    expect(found?.wallPhotos).toEqual(
      new Map([
        [north.id, { wallId: north.id, photoCount: 2, newestPhoto: newer }],
        [east.id, { wallId: east.id, photoCount: 1, newestPhoto: eastPhoto }],
      ]),
    );
  });

  it('lets a failed read of the photo summaries through, so the frame explains it', () => {
    const walls = store();
    const failed = new DatabaseError({ code: 'read-failed', entity: 'photo' });
    walls.queuePhotoReadFailure(failed);

    expect(() => findRoomWithWalls(walls.access.repositories, KITCHEN_ID)).toThrow(failed);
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
