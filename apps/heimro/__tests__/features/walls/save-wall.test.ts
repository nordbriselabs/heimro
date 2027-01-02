import { describe, expect, it } from '@jest/globals';
import { DatabaseError } from '@nordbrise/home-core';

import {
  createWallInRoom,
  recheckCreatedWall,
  renameWall,
  WallInputRejectedError,
} from '../../../features/walls/save-wall';
import { EntryDeletedError } from '../../../services/data-access/entry-deleted';
import { syntheticRoom, syntheticWall } from '../../../test-support/fake-read-access';
import { fakeWallStore } from '../../../test-support/fake-wall-store';

const KITCHEN_ID = '01900000-0000-7000-8000-000000000001';
const NORTH_WALL_ID = '01900000-0000-7000-8000-000000000002';
const NEW_WALL_ID = '01900000-0000-7000-8000-0000000000c9';

function store() {
  return fakeWallStore({
    rooms: [syntheticRoom(KITCHEN_ID, 'Küche')],
    walls: [syntheticWall(NORTH_WALL_ID, KITCHEN_ID, 'Nordwand')],
  });
}

const writeFailed = new DatabaseError({
  code: 'write-failed',
  step: 'statement',
  reason: 'error',
  entity: 'wall',
});
const readFailed = new DatabaseError({ code: 'read-failed', entity: 'wall' });

function names(walls: ReturnType<typeof store>) {
  return walls.walls.map((wall) => wall.name);
}

describe('createWallInRoom', () => {
  it('creates the wall under the given ID in its room, with the name only', () => {
    const walls = store();

    const outcome = createWallInRoom(walls.access.repositories, {
      wallId: NEW_WALL_ID,
      roomId: KITCHEN_ID,
      name: ' Wand mit Tür ',
    });

    expect(outcome).toEqual({ kind: 'saved' });
    expect(walls.createCalls).toEqual([
      { id: NEW_WALL_ID, input: { roomId: KITCHEN_ID, name: ' Wand mit Tür ' } },
    ]);
    expect(names(walls)).toEqual(['Nordwand', 'Wand mit Tür']);
  });

  it('stores a second wall with a name the room has already, as the repository allows it', () => {
    const walls = store();

    const outcome = createWallInRoom(walls.access.repositories, {
      wallId: NEW_WALL_ID,
      roomId: KITCHEN_ID,
      name: 'Nordwand',
    });

    expect(outcome).toEqual({ kind: 'saved' });
    expect(names(walls)).toEqual(['Nordwand', 'Nordwand']);
  });

  it("reports the name's issue as home-core finds it, and stores nothing", () => {
    const walls = store();

    const outcome = createWallInRoom(walls.access.repositories, {
      wallId: NEW_WALL_ID,
      roomId: KITCHEN_ID,
      name: ' \n ',
    });

    expect(outcome).toEqual({ kind: 'invalid-name', issue: { field: 'name', code: 'required' } });
    expect(names(walls)).toEqual(['Nordwand']);
  });

  it('reports a refused room ID, which the user never types, as a programming error', () => {
    const outcome = createWallInRoom(store().access.repositories, {
      wallId: NEW_WALL_ID,
      roomId: '',
      name: 'Ostwand',
    });

    expect(outcome.kind === 'failed' && outcome.error).toBeInstanceOf(WallInputRejectedError);
    expect(outcome.kind === 'failed' && outcome.error).toHaveProperty('code', 'wallInputRejected');
  });

  it('reports a refused room ID as a programming error also next to a name issue', () => {
    const outcome = createWallInRoom(store().access.repositories, {
      wallId: NEW_WALL_ID,
      roomId: '',
      name: '',
    });

    expect(outcome.kind === 'failed' && outcome.error).toBeInstanceOf(WallInputRejectedError);
  });

  it('returns a thrown error as failed instead of throwing, and stores nothing', () => {
    const walls = store();
    walls.queueFailure({ kind: 'throw', error: writeFailed });

    const outcome = createWallInRoom(walls.access.repositories, {
      wallId: NEW_WALL_ID,
      roomId: KITCHEN_ID,
      name: 'Ostwand',
    });

    expect(outcome).toEqual({ kind: 'failed', error: writeFailed });
    expect(names(walls)).toEqual(['Nordwand']);
  });

  it('answers a retry of a try that landed with entity-exists, so no second wall is stored', () => {
    const walls = store();
    walls.queueFailure({ kind: 'landThenFail', error: writeFailed });
    const request = { wallId: NEW_WALL_ID, roomId: KITCHEN_ID, name: 'Ostwand' };
    createWallInRoom(walls.access.repositories, request);

    const outcome = createWallInRoom(walls.access.repositories, request);

    expect(outcome.kind === 'failed' && outcome.error).toHaveProperty(
      'detail.code',
      'entity-exists',
    );
    expect(names(walls)).toEqual(['Nordwand', 'Ostwand']);
  });
});

describe('renameWall', () => {
  it('stores the cleaned new name and nothing else', () => {
    const walls = store();

    const outcome = renameWall(walls.access.repositories, {
      wallId: NORTH_WALL_ID,
      name: ' Ostwand ',
    });

    expect(outcome).toEqual({ kind: 'saved' });
    expect(walls.updateCalls).toEqual([{ id: NORTH_WALL_ID, patch: { name: ' Ostwand ' } }]);
    expect(names(walls)).toEqual(['Ostwand']);
  });

  it("reports the name's issue and keeps the stored name", () => {
    const walls = store();

    expect(renameWall(walls.access.repositories, { wallId: NORTH_WALL_ID, name: '  ' })).toEqual({
      kind: 'invalid-name',
      issue: { field: 'name', code: 'required' },
    });
    expect(names(walls)).toEqual(['Nordwand']);
  });

  it('returns a thrown error as failed instead of throwing', () => {
    const walls = store();
    walls.queueFailure({ kind: 'throw', error: writeFailed });

    expect(
      renameWall(walls.access.repositories, { wallId: NORTH_WALL_ID, name: 'Ostwand' }),
    ).toEqual({ kind: 'failed', error: writeFailed });
  });
});

describe('recheckCreatedWall', () => {
  const target = { wallId: NEW_WALL_ID, roomId: KITCHEN_ID, name: ' Ostwand ' };

  it('finds the wall saved when it was stored after all, under the cleaned name', () => {
    const walls = store();
    createWallInRoom(walls.access.repositories, target);

    expect(recheckCreatedWall(walls.access.repositories, target)).toEqual({ kind: 'saved' });
  });

  it('names what is stored when it landed under another name than typed now (#760)', () => {
    const walls = store();
    createWallInRoom(walls.access.repositories, { ...target, name: 'Ostwnad' });

    expect(recheckCreatedWall(walls.access.repositories, target)).toEqual({
      kind: 'not-saved',
      createdAs: 'Ostwnad',
    });
  });

  it('says that the room is deleted, not that it can be left (#760)', () => {
    const walls = store();
    walls.removeRoom(KITCHEN_ID);

    expect(recheckCreatedWall(walls.access.repositories, target)).toMatchObject({
      kind: 'failed',
      error: { code: 'parentDeleted', parent: 'room' },
    });
  });

  it('says that the wall is in the trash, until it is restored or deleted for good (#763)', () => {
    const walls = store();
    const { repositories } = walls.access;
    createWallInRoom(repositories, target);
    walls.removeWall(NEW_WALL_ID);
    expect(recheckCreatedWall(repositories, target)).toEqual({
      kind: 'failed',
      error: new EntryDeletedError(),
    });

    walls.restoreWall(NEW_WALL_ID);
    expect(recheckCreatedWall(repositories, target)).toEqual({ kind: 'saved' });

    walls.removeWall(NEW_WALL_ID);
    walls.purgeWall(NEW_WALL_ID);
    expect(recheckCreatedWall(repositories, target)).toEqual({ kind: 'stay' });
  });

  it('stays when neither the wall is stored nor the room gone, so the same ID saves again', () => {
    expect(recheckCreatedWall(store().access.repositories, target)).toEqual({ kind: 'stay' });
  });

  it('returns a failed read instead of throwing', () => {
    const walls = store();
    walls.queueReadFailure(readFailed);

    expect(recheckCreatedWall(walls.access.repositories, target)).toEqual({
      kind: 'failed',
      error: readFailed,
    });
  });
});
