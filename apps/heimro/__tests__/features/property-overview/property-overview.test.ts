import { describe, expect, it } from '@jest/globals';
import { DatabaseError } from '@nordbrise/home-core';

import { loadPropertyOverview } from '../../../features/property-overview/property-overview';
import type { DataAccess } from '../../../services/data-access/data-access';
import type { Repositories } from '../../../services/data-access/guarded-repositories';
import {
  fakeReadAccess,
  syntheticFloor,
  syntheticProperty,
  syntheticRoom,
} from '../../../test-support/fake-read-access';

const HOUSE_ID = '01900000-0000-7000-8000-0000000000a1';
const FLAT_ID = '01900000-0000-7000-8000-0000000000a2';
const GROUND_ID = '01900000-0000-7000-8000-0000000000b1';
const UPPER_ID = '01900000-0000-7000-8000-0000000000b2';
const FLAT_FLOOR_ID = '01900000-0000-7000-8000-0000000000b3';

const house = syntheticProperty(HOUSE_ID, 'Haus Muster');
const flat = syntheticProperty(FLAT_ID, 'Wohnung Muster');
const ground = syntheticFloor(GROUND_ID, HOUSE_ID, 'Erdgeschoss', 0);
const upper = syntheticFloor(UPPER_ID, HOUSE_ID, 'Obergeschoss', 1);
const flatFloor = syntheticFloor(FLAT_FLOOR_ID, FLAT_ID, 'Wohnung', 0);
// Stored order, not alphabetical: the overview must keep it.
const kitchen = syntheticRoom('01900000-0000-7000-8000-0000000000c1', 'Küche', GROUND_ID);
const hall = syntheticRoom('01900000-0000-7000-8000-0000000000c2', 'Flur', GROUND_ID);
const bedroom = syntheticRoom('01900000-0000-7000-8000-0000000000c3', 'Schlafzimmer', UPPER_ID);
const flatRoom = syntheticRoom('01900000-0000-7000-8000-0000000000c4', 'Bad', FLAT_FLOOR_ID);

const readFailed = new DatabaseError(
  { code: 'read-failed', entity: 'floor' },
  { cause: new Error('SQLITE_IOERR') },
);

/** `access` with one repository replaced; the cast stands for the partial fake. */
function withRepository(access: DataAccess, replaced: Partial<Record<keyof Repositories, object>>) {
  if (access.kind !== 'ready') throw new Error('needs a ready access');
  const repositories = { ...access.repositories, ...replaced } as unknown as Repositories;
  return { ...access, repositories };
}

describe('loadPropertyOverview', () => {
  it('reads each floor of the property with its rooms, in the order the repositories return', () => {
    const access = fakeReadAccess({
      properties: [house],
      floors: [ground, upper],
      rooms: [kitchen, hall, bedroom],
    });

    expect(loadPropertyOverview(access)).toEqual({
      kind: 'ready',
      property: house,
      sections: [
        { floor: ground, rooms: [kitchen, hall] },
        { floor: upper, rooms: [bedroom] },
      ],
    });
  });

  it('shows the first property the repository lists, and nothing of another one', () => {
    const access = fakeReadAccess({
      properties: [flat, house],
      floors: [ground, flatFloor],
      rooms: [kitchen, flatRoom],
    });

    expect(loadPropertyOverview(access)).toEqual({
      kind: 'ready',
      property: flat,
      sections: [{ floor: flatFloor, rooms: [flatRoom] }],
    });
  });

  it('keeps a floor without rooms as a section of its own', () => {
    const access = fakeReadAccess({ properties: [house], floors: [ground], rooms: [] });

    expect(loadPropertyOverview(access)).toEqual({
      kind: 'ready',
      property: house,
      sections: [{ floor: ground, rooms: [] }],
    });
  });

  it('returns no sections for a property without floors', () => {
    const access = fakeReadAccess({ properties: [house] });

    expect(loadPropertyOverview(access)).toEqual({ kind: 'ready', property: house, sections: [] });
  });

  it('reports no-property while there is no active property, with the access to create one', () => {
    const access = fakeReadAccess({});

    const overview = loadPropertyOverview(access);

    expect(overview).toEqual({ kind: 'no-property', access });
    expect(overview.kind === 'no-property' && overview.access).toBe(access);
  });

  it('reports data-unavailable in safe mode, without a repository to ask', () => {
    expect(loadPropertyOverview({ kind: 'unavailable', reason: 'unexpected' })).toEqual({
      kind: 'data-unavailable',
    });
  });

  it.each<[string, Partial<Record<keyof Repositories, object>>]>([
    ['the properties', { property: { list: () => thrown() } }],
    ['the floors', { floor: { listByProperty: () => thrown() } }],
    ['the rooms', { room: { listByFloor: () => thrown() } }],
  ])('returns the error when reading %s throws, never a partial overview', (_case, replaced) => {
    const access = withRepository(
      fakeReadAccess({ properties: [house], floors: [ground], rooms: [kitchen] }),
      replaced,
    );

    expect(loadPropertyOverview(access)).toEqual({ kind: 'failed', error: readFailed });
  });
});

function thrown(): never {
  throw readFailed;
}
