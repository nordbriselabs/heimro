// The rules of the wall for a new photo (#296) that the screen test (assign-photo.test.tsx) does not
// reach: failed reads, and a new wall whose ID is already used. Synthetic data only.
import { describe, expect, it } from '@jest/globals';
import { DatabaseError, type EntityId, type Wall } from '@nordbrise/home-core';

import {
  addWall,
  chooseWall,
  isChosenGone,
  isPickerOpen,
  readPlaces,
  startWallChoice,
  withAddedWall,
  withPlaces,
  type NewWallIds,
} from '../../../features/photos/assign-wall';
import type { Repositories } from '../../../services/data-access/guarded-repositories';
import {
  fakeReadAccess,
  syntheticFloor,
  syntheticProperty,
  syntheticRoom,
  syntheticWall,
} from '../../../test-support/fake-read-access';

const HOME = '01900000-0000-7000-8000-0000000000a1';
const SECOND_HOME = '01900000-0000-7000-8000-0000000000a2';
const FLOOR = '01900000-0000-7000-8000-0000000000b1';
const SECOND_FLOOR = '01900000-0000-7000-8000-0000000000b2';
const ROOM = '01900000-0000-7000-8000-0000000000c1';
const SECOND_ROOM = '01900000-0000-7000-8000-0000000000c2';
const WALL = '01900000-0000-7000-8000-0000000000d1';
const SECOND_WALL = '01900000-0000-7000-8000-0000000000d2';
const NEW_IDS = ['01900000-0000-7000-8000-0000000000e1', '01900000-0000-7000-8000-0000000000e2'];

const NORTH = syntheticWall(WALL, ROOM, 'Nordwand');
const CREATED = { roomId: ROOM, name: 'Ostwand' };
const FAILED = { kind: 'failed', error: new Error('synthetic') } as const;

/** Two homes with a wall each; `over` replaces methods of the wall repository. */
function repositories(over: Partial<Repositories['wall']> = {}): Repositories {
  const access = fakeReadAccess({
    properties: [syntheticProperty(HOME, 'Haus'), syntheticProperty(SECOND_HOME, 'Hütte')],
    floors: [
      syntheticFloor(FLOOR, HOME, 'Erdgeschoss', 0),
      syntheticFloor(SECOND_FLOOR, SECOND_HOME, 'Dach', 0),
    ],
    rooms: [syntheticRoom(ROOM, 'Küche', FLOOR), syntheticRoom(SECOND_ROOM, 'Stube', SECOND_FLOOR)],
    walls: [NORTH, syntheticWall(SECOND_WALL, SECOND_ROOM, 'Südwand')],
  });
  if (access.kind !== 'ready') throw new Error('expected a ready access');
  const { wall } = access.repositories;
  return { ...access.repositories, wall: { ...wall, findLastUsed: () => null, ...over } };
}

const throwing = (): never => {
  throw FAILED.error;
};

describe('the first choice', () => {
  it('offers the home of the wall, also where that is not the first one', () => {
    const wall = syntheticWall(SECOND_WALL, SECOND_ROOM, 'Südwand');

    const { choice, propertyId } = startWallChoice(repositories(), wall);

    expect(propertyId).toBe(SECOND_HOME);
    expect(choice.chosen).toEqual({
      id: SECOND_WALL,
      name: 'Südwand',
      roomId: SECOND_ROOM,
      place: { room: 'Stube', floor: 'Dach' },
    });
  });

  it('offers the walls of a given room instead of the last used wall, and chooses none (#298)', () => {
    const { choice, propertyId } = startWallChoice(
      repositories({ findLastUsed: () => NORTH }),
      null,
      SECOND_ROOM,
    );

    expect(propertyId).toBe(SECOND_HOME);
    expect(choice).toMatchObject({ chosen: null, roomId: SECOND_ROOM });
    expect(isPickerOpen(choice)).toBe(true);
  });

  it('lets the user choose when the last used wall cannot be read', () => {
    const { choice } = startWallChoice(repositories({ findLastUsed: throwing }), null);

    expect(choice).toMatchObject({ chosen: null, roomId: null, read: { propertyId: HOME } });
    expect(isPickerOpen(choice)).toBe(true);
  });

  it('keeps a given wall by its name when the home cannot be read', () => {
    const { choice } = startWallChoice(repositories({ listByRoom: throwing }), NORTH);

    expect(choice.read).toEqual(FAILED);
    expect(choice.chosen).toEqual({ id: WALL, name: 'Nordwand', roomId: ROOM, place: null });
    // Nobody knows whether it is gone, so the user is not told so.
    expect(isChosenGone(choice)).toBe(false);
    expect(isPickerOpen(choice)).toBe(false);
  });
});

describe('a read of the home', () => {
  it('keeps the choice when it fails, and chooses nothing new after it', () => {
    const { choice } = startWallChoice(repositories(), null);

    const failed = withPlaces(choice, FAILED);
    expect(failed).toEqual({ ...choice, read: FAILED });
    // Every room is "new" now; none was made for the photo.
    expect(withPlaces(failed, choice.read)).toEqual(choice);
  });

  it('does not change a wall that is chosen', () => {
    const { choice } = startWallChoice(repositories(), NORTH);
    const more = readPlaces(
      repositories({ listByRoom: () => [NORTH, syntheticWall(NEW_IDS[0] ?? '', ROOM, 'Neu')] }),
      HOME,
    );

    expect(withPlaces(choice, more).chosen).toEqual(choice.chosen);
  });

  it('chooses no wall that it does not hold', () => {
    const { choice } = startWallChoice(repositories(), null);

    expect(chooseWall(choice, 'gone')).toBe(choice);
  });
});

describe('a new wall', () => {
  /** A wall repository with the rules for IDs: one row per ID, `trashed` ones are not found. */
  function store() {
    const stored = new Map<EntityId, Wall>();
    const trashed = new Set<EntityId>();
    const repository = repositories({
      create: (id, { roomId, name }) => {
        if (stored.has(id)) throw new DatabaseError({ code: 'entity-exists', entity: 'wall', id });
        const wall = syntheticWall(id, roomId, name);
        stored.set(id, wall);
        return { ok: true, value: wall };
      },
      findById: (id) => (trashed.has(id) ? null : (stored.get(id) ?? null)),
    });
    const left = [...NEW_IDS];
    const newId = (): EntityId => {
      const id = left.shift();
      if (id === undefined) throw FAILED.error;
      return id;
    };
    return { stored, trashed, repository, newId };
  }

  it('is made again with a new ID once the first one is in the trash', () => {
    const { stored, trashed, repository, newId } = store();
    const ids: NewWallIds = new Map();
    expect(addWall(repository, newId, ids, CREATED)).toEqual({
      kind: 'added',
      wallId: NEW_IDS[0],
    });
    trashed.add(NEW_IDS[0] ?? '');

    expect(addWall(repository, newId, ids, CREATED)).toEqual({
      kind: 'added',
      wallId: NEW_IDS[1],
    });
    expect(stored.size).toBe(2);
  });

  it('fails without a throw when no ID can be made or its name is refused', () => {
    const refused = repositories({
      create: () => ({
        ok: false,
        error: { code: 'validation', issues: [{ field: 'name', code: 'required' }] } as never,
      }),
    });

    expect(addWall(refused, throwing, new Map(), CREATED)).toEqual(FAILED);
    expect(addWall(refused, () => NEW_IDS[0] ?? '', new Map(), CREATED)).toMatchObject({
      kind: 'failed',
    });
  });

  it('is chosen with its place even if the home cannot be read again', () => {
    const { choice } = startWallChoice(repositories(), null);

    expect(withAddedWall(choice, FAILED, 'new', CREATED)).toEqual({
      read: FAILED,
      chosen: { id: 'new', ...CREATED, place: { room: 'Küche', floor: 'Erdgeschoss' } },
      roomId: ROOM,
      isChanging: false,
    });
    expect(
      withAddedWall({ ...choice, read: FAILED }, FAILED, 'new', CREATED).chosen?.place,
    ).toBeNull();
  });
});
