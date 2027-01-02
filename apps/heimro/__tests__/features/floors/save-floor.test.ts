import { describe, expect, it, jest } from '@jest/globals';
import { DatabaseError } from '@nordbrise/home-core';

import {
  createFloorOfProperty,
  FloorInputRejectedError,
  recheckCreatedFloor,
  recheckRenamedFloor,
  renameFloor,
} from '../../../features/floors/save-floor';
import { EntryDeletedError } from '../../../services/data-access/entry-deleted';
import { fakeFloorStore } from '../../../test-support/fake-floor-store';
import { syntheticFloor, syntheticProperty } from '../../../test-support/fake-read-access';

const HOUSE_ID = '01900000-0000-7000-8000-0000000000a1';
const GROUND_ID = '01900000-0000-7000-8000-0000000000b1';
const NEW_FLOOR_ID = '01900000-0000-7000-8000-0000000000b9';
const MISSING_ID = '01900000-0000-7000-8000-0000000000ff';

function store() {
  return fakeFloorStore({
    properties: [syntheticProperty(HOUSE_ID, 'Haus Muster')],
    floors: [syntheticFloor(GROUND_ID, HOUSE_ID, 'Erdgeschoss', 0)],
  });
}

const writeFailed = new DatabaseError({
  code: 'write-failed',
  step: 'statement',
  reason: 'error',
  entity: 'floor',
});
const readFailed = new DatabaseError({ code: 'read-failed', entity: 'floor' });

function names(floors: ReturnType<typeof store>) {
  return floors.floors.map((floor) => floor.name);
}

describe('createFloorOfProperty', () => {
  it('creates the floor under the given ID without a sort order, so home-core puts it last', () => {
    const floors = store();

    const outcome = createFloorOfProperty(floors.access.repositories, {
      floorId: NEW_FLOOR_ID,
      propertyId: HOUSE_ID,
      name: 'Keller',
    });

    expect(outcome).toEqual({ kind: 'saved' });
    expect(floors.createCalls).toEqual([
      { id: NEW_FLOOR_ID, input: { propertyId: HOUSE_ID, name: 'Keller' } },
    ]);
    expect(names(floors)).toEqual(['Erdgeschoss', 'Keller']);
  });

  it("reports the name's issue as home-core finds it, and stores nothing", () => {
    const floors = store();

    const outcome = createFloorOfProperty(floors.access.repositories, {
      floorId: NEW_FLOOR_ID,
      propertyId: HOUSE_ID,
      name: ' \n ',
    });

    expect(outcome).toEqual({ kind: 'invalid-name', issue: { field: 'name', code: 'required' } });
    expect(names(floors)).toEqual(['Erdgeschoss']);
  });

  it('reports a refused property ID, which the user never types, as a programming error', () => {
    const outcome = createFloorOfProperty(store().access.repositories, {
      floorId: NEW_FLOOR_ID,
      propertyId: '',
      name: 'Keller',
    });

    expect(outcome.kind === 'failed' && outcome.error).toBeInstanceOf(FloorInputRejectedError);
  });

  it('reports a refused property ID as a programming error also next to a name issue', () => {
    const outcome = createFloorOfProperty(store().access.repositories, {
      floorId: NEW_FLOOR_ID,
      propertyId: '',
      name: '',
    });

    expect(outcome.kind === 'failed' && outcome.error).toBeInstanceOf(FloorInputRejectedError);
    expect(outcome.kind === 'failed' && outcome.error).toHaveProperty('code', 'floorInputRejected');
  });

  it('returns a thrown error as failed instead of throwing', () => {
    const floors = store();
    floors.queueFailure({ kind: 'throw', error: writeFailed });

    const outcome = createFloorOfProperty(floors.access.repositories, {
      floorId: NEW_FLOOR_ID,
      propertyId: HOUSE_ID,
      name: 'Keller',
    });

    expect(outcome).toEqual({ kind: 'failed', error: writeFailed });
    expect(names(floors)).toEqual(['Erdgeschoss']);
  });
});

describe('renameFloor', () => {
  it('stores the cleaned new name', () => {
    const floors = store();

    const outcome = renameFloor(floors.access.repositories, {
      floorId: GROUND_ID,
      name: ' EG ',
    });

    expect(outcome).toEqual({ kind: 'saved' });
    expect(floors.updateCalls).toEqual([{ id: GROUND_ID, patch: { name: ' EG ' } }]);
    expect(names(floors)).toEqual(['EG']);
  });

  it('reports a too long name and keeps the stored one', () => {
    const floors = store();

    const outcome = renameFloor(floors.access.repositories, {
      floorId: GROUND_ID,
      name: 'E'.repeat(121),
    });

    expect(outcome).toEqual({
      kind: 'invalid-name',
      issue: { field: 'name', code: 'tooLong', max: 120, actual: 121 },
    });
    expect(names(floors)).toEqual(['Erdgeschoss']);
  });

  it('returns a thrown error as failed instead of throwing', () => {
    const outcome = renameFloor(store().access.repositories, { floorId: MISSING_ID, name: 'EG' });

    expect(outcome.kind === 'failed' && outcome.error).toBeInstanceOf(DatabaseError);
  });

  it('reports anything but a single name issue as a programming error', () => {
    const floors = store();
    jest.spyOn(floors.access.repositories.floor, 'update').mockReturnValue({
      ok: false,
      error: {
        kind: 'validation',
        issues: [
          { field: 'name', code: 'required' },
          { field: 'name', code: 'required' },
        ],
      },
    });

    const outcome = renameFloor(floors.access.repositories, { floorId: GROUND_ID, name: '' });

    expect(outcome.kind === 'failed' && outcome.error).toBeInstanceOf(FloorInputRejectedError);
  });
});

describe('recheckCreatedFloor', () => {
  const target = { floorId: NEW_FLOOR_ID, propertyId: HOUSE_ID, name: ' Keller ' };

  it('finds the floor saved when it was stored after all, under the cleaned name', () => {
    const floors = store();
    floors.addFloor(syntheticFloor(NEW_FLOOR_ID, HOUSE_ID, 'Keller', 1));

    expect(recheckCreatedFloor(floors.access.repositories, target)).toEqual({ kind: 'saved' });
  });

  it('names what is stored when it landed under another name than typed now (#760)', () => {
    const floors = store();
    floors.addFloor(syntheticFloor(NEW_FLOOR_ID, HOUSE_ID, 'Kelelr', 1));

    expect(recheckCreatedFloor(floors.access.repositories, target)).toEqual({
      kind: 'not-saved',
      createdAs: 'Kelelr',
    });
  });

  it('says that the property is deleted, not that it can be left (#760)', () => {
    const floors = store();
    floors.removeProperty(HOUSE_ID);

    expect(recheckCreatedFloor(floors.access.repositories, target)).toMatchObject({
      kind: 'failed',
      error: { code: 'parentDeleted', parent: 'property' },
    });
  });

  it('says that the floor is in the trash, until it is restored or deleted for good (#763)', () => {
    const floors = store();
    const { repositories } = floors.access;
    createFloorOfProperty(repositories, target);
    floors.removeFloor(NEW_FLOOR_ID);
    expect(recheckCreatedFloor(repositories, target)).toEqual({
      kind: 'failed',
      error: new EntryDeletedError(),
    });

    floors.restoreFloor(NEW_FLOOR_ID);
    expect(recheckCreatedFloor(repositories, target)).toEqual({ kind: 'saved' });

    floors.removeFloor(NEW_FLOOR_ID);
    floors.purgeFloor(NEW_FLOOR_ID);
    expect(recheckCreatedFloor(repositories, target)).toEqual({ kind: 'stay' });
  });

  it('stays when nothing was stored and the property is there', () => {
    expect(recheckCreatedFloor(store().access.repositories, target)).toEqual({ kind: 'stay' });
  });

  it('returns a failed read instead of throwing', () => {
    const floors = store();
    floors.queueReadFailure(readFailed);

    expect(recheckCreatedFloor(floors.access.repositories, target)).toEqual({
      kind: 'failed',
      error: readFailed,
    });
  });
});

describe('recheckRenamedFloor', () => {
  const request = { floorId: GROUND_ID, name: ' Erdgeschoss ' };

  it('finds it saved when the floor holds the typed name, cleaned as home-core stores it (#760)', () => {
    expect(recheckRenamedFloor(store().access.repositories, request)).toEqual({ kind: 'saved' });
  });

  it.each(['EG', '   '])('finds it not saved when the floor holds another name than %j', (name) => {
    expect(recheckRenamedFloor(store().access.repositories, { ...request, name })).toEqual({
      kind: 'not-saved',
    });
  });

  it('says that the floor is deleted, not that it can be left (#756)', () => {
    const floors = store();
    floors.removeFloor(GROUND_ID);

    expect(recheckRenamedFloor(floors.access.repositories, request)).toEqual({
      kind: 'failed',
      error: new EntryDeletedError(),
    });
  });

  it('returns a failed read instead of throwing', () => {
    const floors = store();
    floors.queueReadFailure(readFailed);

    expect(recheckRenamedFloor(floors.access.repositories, request)).toEqual({
      kind: 'failed',
      error: readFailed,
    });
  });
});
