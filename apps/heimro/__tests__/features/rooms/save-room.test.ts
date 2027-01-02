import { describe, expect, it } from '@jest/globals';
import { DatabaseError } from '@nordbrise/home-core';

import {
  createRoomOnFloor,
  readStoredName,
  recheckCreatedRoom,
  recheckRenamedRoom,
  renameRoom,
  RoomInputRejectedError,
} from '../../../features/rooms/save-room';
import { EntryDeletedError } from '../../../services/data-access/entry-deleted';
import {
  syntheticFloor,
  syntheticProperty,
  syntheticRoom,
} from '../../../test-support/fake-read-access';
import { fakeRoomStore } from '../../../test-support/fake-room-store';

const HOUSE_ID = '01900000-0000-7000-8000-0000000000a1';
const GROUND_ID = '01900000-0000-7000-8000-0000000000b1';
const KITCHEN_ID = '01900000-0000-7000-8000-0000000000c1';
const NEW_ROOM_ID = '01900000-0000-7000-8000-0000000000c9';
const MISSING_ID = '01900000-0000-7000-8000-0000000000ff';

function store() {
  return fakeRoomStore({
    properties: [syntheticProperty(HOUSE_ID, 'Haus Muster')],
    floors: [syntheticFloor(GROUND_ID, HOUSE_ID, 'Erdgeschoss', 0)],
    rooms: [syntheticRoom(KITCHEN_ID, 'Küche', GROUND_ID)],
  });
}

const writeFailed = new DatabaseError({
  code: 'write-failed',
  step: 'statement',
  reason: 'error',
  entity: 'room',
});

describe('createRoomOnFloor', () => {
  it('creates the room under the given ID on its floor', () => {
    const rooms = store();

    const outcome = createRoomOnFloor(rooms.access.repositories, {
      roomId: NEW_ROOM_ID,
      floorId: GROUND_ID,
      name: 'Bad',
    });

    expect(outcome).toEqual({ kind: 'saved' });
    expect(rooms.createCalls).toEqual([
      { id: NEW_ROOM_ID, input: { floorId: GROUND_ID, name: 'Bad' } },
    ]);
    expect(rooms.rooms.map((room) => room.name)).toEqual(['Küche', 'Bad']);
  });

  it("reports the name's issue as home-core finds it, and stores nothing", () => {
    const rooms = store();

    const outcome = createRoomOnFloor(rooms.access.repositories, {
      roomId: NEW_ROOM_ID,
      floorId: GROUND_ID,
      name: '   ',
    });

    expect(outcome).toEqual({ kind: 'invalid-name', issue: { field: 'name', code: 'required' } });
    expect(rooms.rooms).toHaveLength(1);
  });

  it('reports a refused floor ID, which the user never types, as a programming error', () => {
    const outcome = createRoomOnFloor(store().access.repositories, {
      roomId: NEW_ROOM_ID,
      floorId: '',
      name: 'Bad',
    });

    expect(outcome.kind).toBe('failed');
    expect(outcome.kind === 'failed' && outcome.error).toBeInstanceOf(RoomInputRejectedError);
  });

  it('reports a refused floor ID as a programming error also next to a name issue', () => {
    const outcome = createRoomOnFloor(store().access.repositories, {
      roomId: NEW_ROOM_ID,
      floorId: '',
      name: '',
    });

    expect(outcome.kind === 'failed' && outcome.error).toBeInstanceOf(RoomInputRejectedError);
  });

  it('returns a thrown error as failed instead of throwing', () => {
    const rooms = store();
    rooms.queueFailure({ kind: 'throw', error: writeFailed });

    const outcome = createRoomOnFloor(rooms.access.repositories, {
      roomId: NEW_ROOM_ID,
      floorId: GROUND_ID,
      name: 'Bad',
    });

    expect(outcome).toEqual({ kind: 'failed', error: writeFailed });
    expect(rooms.rooms).toHaveLength(1);
  });
});

describe('renameRoom', () => {
  it('gives the room its new name', () => {
    const rooms = store();

    const outcome = renameRoom(rooms.access.repositories, {
      roomId: KITCHEN_ID,
      name: 'Wohnküche',
    });

    expect(outcome).toEqual({ kind: 'saved' });
    expect(rooms.updateCalls).toEqual([{ id: KITCHEN_ID, patch: { name: 'Wohnküche' } }]);
    expect(rooms.rooms.map((room) => room.name)).toEqual(['Wohnküche']);
  });

  it("reports the name's issue and keeps the stored name", () => {
    const rooms = store();

    const outcome = renameRoom(rooms.access.repositories, {
      roomId: KITCHEN_ID,
      name: 'K'.repeat(121),
    });

    expect(outcome).toEqual({
      kind: 'invalid-name',
      issue: { field: 'name', code: 'tooLong', max: 120, actual: 121 },
    });
    expect(rooms.rooms.map((room) => room.name)).toEqual(['Küche']);
  });

  it('returns a thrown error as failed instead of throwing', () => {
    const outcome = renameRoom(store().access.repositories, { roomId: MISSING_ID, name: 'Bad' });

    expect(outcome.kind).toBe('failed');
    expect(outcome.kind === 'failed' && outcome.error).toBeInstanceOf(DatabaseError);
  });
});

describe('recheckCreatedRoom', () => {
  const stored = { roomId: KITCHEN_ID, floorId: GROUND_ID };
  const target = { roomId: NEW_ROOM_ID, floorId: GROUND_ID, name: 'Bad' };

  it('finds the room saved when it was stored after all, under the cleaned name', () => {
    const request = { ...stored, name: ' Küche ' };

    expect(recheckCreatedRoom(store().access.repositories, request)).toEqual({ kind: 'saved' });
  });

  it.each(['Bad', '  '])(
    'names what is stored when it landed under another name than %j, typed now (#760)',
    (name) => {
      expect(recheckCreatedRoom(store().access.repositories, { ...stored, name })).toEqual({
        kind: 'not-saved',
        createdAs: 'Küche',
      });
    },
  );

  it('says that the floor is deleted, not that it can be left (#760)', () => {
    const rooms = store();
    rooms.removeFloor(GROUND_ID);

    expect(recheckCreatedRoom(rooms.access.repositories, target)).toMatchObject({
      kind: 'failed',
      error: { code: 'parentDeleted', parent: 'floor' },
    });
  });

  it('says that the room is in the trash, until it is restored or deleted for good (#763)', () => {
    const rooms = store();
    const { repositories } = rooms.access;
    createRoomOnFloor(repositories, target);
    rooms.removeRoom(NEW_ROOM_ID);
    expect(recheckCreatedRoom(repositories, target)).toEqual({
      kind: 'failed',
      error: new EntryDeletedError(),
    });
    // Saving again could only answer "Bereits gespeichert".
    expect(createRoomOnFloor(repositories, target)).toMatchObject({
      error: { detail: { code: 'entity-exists' } },
    });

    rooms.restoreRoom(NEW_ROOM_ID);
    expect(recheckCreatedRoom(repositories, target)).toEqual({ kind: 'saved' });

    rooms.removeRoom(NEW_ROOM_ID);
    rooms.purgeRoom(NEW_ROOM_ID);
    expect(recheckCreatedRoom(repositories, target)).toEqual({ kind: 'not-saved' });
  });

  it('names the floor first if both are in the trash, as the room needs it (#763)', () => {
    const rooms = store();
    createRoomOnFloor(rooms.access.repositories, target);
    rooms.removeRoom(NEW_ROOM_ID);
    rooms.removeFloor(GROUND_ID);

    expect(recheckCreatedRoom(rooms.access.repositories, target)).toMatchObject({
      error: { code: 'parentDeleted', parent: 'floor' },
    });
  });

  it('finds it not saved when the room is not stored and its floor is there', () => {
    expect(recheckCreatedRoom(store().access.repositories, target)).toEqual({ kind: 'not-saved' });
  });

  it('returns a failed read as failed', () => {
    const rooms = store();
    const readFailed = new DatabaseError({ code: 'read-failed', entity: 'room' });
    rooms.queueReadFailure(readFailed);

    expect(recheckCreatedRoom(rooms.access.repositories, target)).toEqual({
      kind: 'failed',
      error: readFailed,
    });
  });
});

describe('readStoredName', () => {
  it('reads the stored name', () => {
    expect(readStoredName(() => ({ name: 'Küche' }), '')).toBe('Küche');
  });

  it.each(['', null] as const)('answers %j while nothing is there, as asked', (ifMissing) => {
    expect(readStoredName(() => null, ifMissing)).toBe(ifMissing);
  });

  it('answers null after a failed read, also for a new entry', () => {
    const find = () => {
      throw new DatabaseError({ code: 'read-failed', entity: 'room' });
    };

    expect(readStoredName(find, '')).toBeNull();
  });
});

describe('recheckRenamedRoom', () => {
  it('finds it saved when the room holds the typed name, cleaned as home-core stores it', () => {
    expect(
      recheckRenamedRoom(store().access.repositories, { roomId: KITCHEN_ID, name: ' Küche\n' }),
    ).toEqual({ kind: 'saved' });
  });

  it('finds it not saved when the room holds another name, as saving it again is safe', () => {
    expect(
      recheckRenamedRoom(store().access.repositories, { roomId: KITCHEN_ID, name: 'Wohnküche' }),
    ).toEqual({ kind: 'not-saved' });
  });

  it('finds a name home-core refuses not saved, as it was never stored', () => {
    expect(
      recheckRenamedRoom(store().access.repositories, { roomId: KITCHEN_ID, name: '   ' }),
    ).toEqual({ kind: 'not-saved' });
  });

  it('says that the room is deleted, not that it can be left (#756)', () => {
    expect(
      recheckRenamedRoom(store().access.repositories, { roomId: MISSING_ID, name: 'Küche' }),
    ).toEqual({ kind: 'failed', error: new EntryDeletedError() });
  });

  it('returns a failed read as failed', () => {
    const rooms = store();
    rooms.queueReadFailure(undefined);

    expect(
      recheckRenamedRoom(rooms.access.repositories, { roomId: KITCHEN_ID, name: 'Küche' }),
    ).toEqual({
      kind: 'failed',
      error: undefined,
    });
  });
});
