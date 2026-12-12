import { describe, expect, it } from '@jest/globals';
import { DatabaseError } from '@nordbrise/home-core';

import { lookUpRouteEntity, routeIdOf } from '../../../features/objects/route-entity';
import type { DataAccess } from '../../../services/data-access/data-access';
import { fakeReadAccess, syntheticRoom } from '../../../test-support/fake-read-access';

const KITCHEN_ID = '01900000-0000-7000-8000-000000000001';
const MISSING_ID = '01900000-0000-7000-8000-0000000000ff';
const kitchen = syntheticRoom(KITCHEN_ID, 'Küche');
const access = fakeReadAccess({ rooms: [kitchen] });
const findRoom = lookUpRoomWith(access);

function lookUpRoomWith(dataAccess: DataAccess) {
  return (param: Parameters<typeof routeIdOf>[0]) =>
    lookUpRouteEntity(dataAccess, param, (repositories, id) => repositories.room.findById(id));
}

describe('routeIdOf', () => {
  it('returns a single, non-empty parameter as it is', () => {
    expect(routeIdOf(KITCHEN_ID)).toBe(KITCHEN_ID);
  });

  it.each([
    ['missing', undefined],
    ['empty', ''],
    ['repeated', [KITCHEN_ID, MISSING_ID]],
    ['repeated once', [KITCHEN_ID]],
  ])('returns null for a %s parameter', (_case, param) => {
    expect(routeIdOf(param)).toBeNull();
  });
});

describe('lookUpRouteEntity', () => {
  it('returns the entity the ID names', () => {
    expect(findRoom(KITCHEN_ID)).toEqual({ kind: 'found', entity: kitchen, access });
  });

  it('reports not-found for an ID without an active entity', () => {
    expect(findRoom(MISSING_ID)).toEqual({ kind: 'not-found' });
  });

  it('reports not-found without asking the repository when the route has no single ID', () => {
    let asked = false;
    const lookup = lookUpRouteEntity(access, [KITCHEN_ID, MISSING_ID], () => {
      asked = true;
      return kitchen;
    });

    expect(lookup).toEqual({ kind: 'not-found' });
    expect(asked).toBe(false);
  });

  it('reports data-unavailable in safe mode, whatever the ID', () => {
    const findInSafeMode = lookUpRoomWith({ kind: 'unavailable', reason: 'migration-failed' });

    expect(findInSafeMode(KITCHEN_ID)).toEqual({ kind: 'data-unavailable' });
    expect(findInSafeMode(undefined)).toEqual({ kind: 'data-unavailable' });
  });

  it('hands over what the repository threw instead of throwing', () => {
    const error = new DatabaseError({ code: 'read-failed', entity: 'room' });

    const lookup = lookUpRouteEntity(access, KITCHEN_ID, () => {
      throw error;
    });

    expect(lookup).toEqual({ kind: 'failed', error });
  });
});
