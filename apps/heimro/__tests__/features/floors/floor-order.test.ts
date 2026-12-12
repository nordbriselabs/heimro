import { describe, expect, it } from '@jest/globals';
import { DatabaseError } from '@nordbrise/home-core';

import { movedFloorOrder, readFloors, saveFloorOrder } from '../../../features/floors/floor-order';
import { fakeFloorStore } from '../../../test-support/fake-floor-store';
import { syntheticFloor, syntheticProperty } from '../../../test-support/fake-read-access';

const HOUSE_ID = '01900000-0000-7000-8000-0000000000a1';
const BASEMENT_ID = '01900000-0000-7000-8000-0000000000b0';
const GROUND_ID = '01900000-0000-7000-8000-0000000000b1';
const UPPER_ID = '01900000-0000-7000-8000-0000000000b2';

const floors = [
  syntheticFloor(GROUND_ID, HOUSE_ID, 'Erdgeschoss', 0),
  syntheticFloor(UPPER_ID, HOUSE_ID, 'Obergeschoss', 1),
  syntheticFloor(BASEMENT_ID, HOUSE_ID, 'Keller', 2),
];

function store() {
  return fakeFloorStore({ properties: [syntheticProperty(HOUSE_ID, 'Haus Muster')], floors });
}

describe('movedFloorOrder', () => {
  it('swaps a floor with the one above', () => {
    expect(movedFloorOrder(floors, 2, 'up')).toEqual([GROUND_ID, BASEMENT_ID, UPPER_ID]);
  });

  it('swaps a floor with the one below', () => {
    expect(movedFloorOrder(floors, 0, 'down')).toEqual([UPPER_ID, GROUND_ID, BASEMENT_ID]);
  });

  it.each<[number, 'up' | 'down']>([
    [0, 'up'],
    [2, 'down'],
    [3, 'up'],
    [-1, 'down'],
  ])('cannot move the floor at %i %s', (index, direction) => {
    expect(movedFloorOrder(floors, index, direction)).toBeNull();
  });

  it('leaves the given list as it is', () => {
    const before = floors.map((floor) => floor.id);

    movedFloorOrder(floors, 1, 'up');

    expect(floors.map((floor) => floor.id)).toEqual(before);
  });
});

describe('readFloors', () => {
  it('reads the floors of the property in their stored order', () => {
    expect(readFloors(store().access.repositories, HOUSE_ID)).toEqual({ kind: 'read', floors });
  });

  it('returns a thrown error as failed instead of throwing', () => {
    const floorStore = store();
    const error = new DatabaseError({ code: 'read-failed', entity: 'floor' });
    floorStore.queueReadFailure(error);

    expect(readFloors(floorStore.access.repositories, HOUSE_ID)).toEqual({
      kind: 'failed',
      error,
    });
  });
});

describe('saveFloorOrder', () => {
  it('stores the whole order in one call and returns the floors as stored', () => {
    const floorStore = store();
    const orderedIds = [BASEMENT_ID, GROUND_ID, UPPER_ID];

    const outcome = saveFloorOrder(floorStore.access.repositories, {
      propertyId: HOUSE_ID,
      orderedIds,
    });

    expect(floorStore.reorderCalls).toEqual([{ propertyId: HOUSE_ID, floorIds: orderedIds }]);
    expect(outcome.kind === 'saved' && outcome.floors.map((floor) => floor.name)).toEqual([
      'Keller',
      'Erdgeschoss',
      'Obergeschoss',
    ]);
    expect(floorStore.floors.map((floor) => [floor.name, floor.sortOrder])).toEqual([
      ['Keller', 0],
      ['Erdgeschoss', 1],
      ['Obergeschoss', 2],
    ]);
  });

  it('returns the refusal of a stale list as failed, and nothing changes', () => {
    const floorStore = store();

    const outcome = saveFloorOrder(floorStore.access.repositories, {
      propertyId: HOUSE_ID,
      orderedIds: [UPPER_ID, GROUND_ID],
    });

    expect(outcome.kind === 'failed' && outcome.error).toEqual(
      new DatabaseError({ code: 'order-mismatch', entity: 'floor' }),
    );
    expect(floorStore.floors).toEqual(floors);
  });
});
