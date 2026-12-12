import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { NewRoomInput, Room, RoomPatch } from '../entities/room';
import { changeLog } from '../schema/change-log';
import { room } from '../schema/tables';
import type { EntityId } from '../sync';
import { openMigratedDatabase, type MigratedTestDatabase } from '../testing/migrated-database';
import {
  asStoredRow,
  databaseErrorOf,
  failChangeLogInserts,
  NON_STRING_IDS,
  rejectionOf,
  steppingClock,
  TEST_START,
  trashRow,
  valueOf,
  type SteppingClock,
} from '../testing/repository-test-kit';
import type { RepositoryContext } from './context';
import { createFloorRepository } from './floor-repository';
import { createPropertyRepository } from './property-repository';
import { createRoomRepository, type RoomRepository } from './room-repository';

// Synthetic data only.
const PROPERTY_ID = '019a8f3c-5e2b-7d41-9c3a-000000000001';
const FLOOR_ID = '019a8f3c-5e2b-7d41-9c3a-000000000011';
const OTHER_FLOOR_ID = '019a8f3c-5e2b-7d41-9c3a-000000000012';
const KITCHEN_ID = '019a8f3c-5e2b-7d41-9c3a-000000000031';
const BATH_ID = '019a8f3c-5e2b-7d41-9c3a-000000000032';
const HALL_ID = '019a8f3c-5e2b-7d41-9c3a-000000000033';
const STORE_ID = '019a8f3c-5e2b-7d41-9c3a-000000000034';
const OTHER_ROOM_ID = '019a8f3c-5e2b-7d41-9c3a-000000000041';
const NEW_ROOM_ID = '019a8f3c-5e2b-7d41-9c3a-000000000042';
const MISSING_ID = '019a8f3c-5e2b-7d41-9c3a-0000000000ff';

describe('RoomRepository', () => {
  let opened: MigratedTestDatabase;
  let clock: SteppingClock;
  let context: RepositoryContext;
  let rooms: RoomRepository;

  /** The rooms and the log as stored; the seeded property and floors do not change. */
  const contents = () => ({
    rooms: opened.database.select().from(room).all(),
    changeLog: opened.database.select().from(changeLog).all(),
  });

  /** Creates a Room on the floor, at `sort_order` 0 unless `input` says otherwise. */
  const addRoom = (id: EntityId, input: Partial<NewRoomInput> = {}): Room =>
    valueOf(rooms.create(id, { floorId: FLOOR_ID, name: 'Küche', sortOrder: 0, ...input }));

  beforeEach(() => {
    opened = openMigratedDatabase();
    clock = steppingClock();
    context = { db: opened.database, clock, deviceId: opened.deviceId };
    rooms = createRoomRepository(context);
    valueOf(createPropertyRepository(context).create(PROPERTY_ID, { name: 'Haus am See' }));
    const floors = createFloorRepository(context);
    valueOf(floors.create(FLOOR_ID, { propertyId: PROPERTY_ID, name: 'Erdgeschoss' }));
    valueOf(floors.create(OTHER_FLOOR_ID, { propertyId: PROPERTY_ID, name: 'Obergeschoss' }));
  });

  afterEach(() => {
    if (opened.client.open) opened.client.close();
  });

  describe('create', () => {
    it('stores the cleaned room on its active floor, with its insert entry', () => {
      const readingsBefore = clock.readings.length;

      const stored = valueOf(
        rooms.create(KITCHEN_ID, {
          floorId: FLOOR_ID,
          name: ' Küche\r\n',
          notes: ' Fliesen 30x60\nFuge grau ',
          sortOrder: 3,
        }),
      );

      // One clock reading, the transaction's: its time is on the row and on the entry.
      expect(clock.readings).toHaveLength(readingsBefore + 1);
      const writtenAt = clock.readings.at(-1);
      expect(stored).toEqual({
        id: KITCHEN_ID,
        floorId: FLOOR_ID,
        name: 'Küche',
        notes: 'Fliesen 30x60\nFuge grau',
        sortOrder: 3,
        createdAt: writtenAt,
        updatedAt: writtenAt,
        deletedAt: null,
      });
      expect(contents().rooms).toEqual([asStoredRow(stored)]);
      expect(contents().changeLog.at(-1)).toEqual({
        id: 4,
        entity: 'room',
        entityId: KITCHEN_ID,
        op: 'insert',
        changedFields: null,
        changedAt: writtenAt,
        deviceId: opened.deviceId,
        syncedAt: null,
      });
    });

    it('stores left-out or blank notes as null', () => {
      const leftOut = addRoom(KITCHEN_ID);
      const blank = addRoom(BATH_ID, { notes: ' \n ' });

      expect(leftOut.notes).toBeNull();
      expect(blank.notes).toBeNull();
    });

    it('refuses a missing floor with entity-not-found naming it, and writes nothing', () => {
      const before = contents();

      const error = databaseErrorOf(() => addRoom(KITCHEN_ID, { floorId: MISSING_ID }));

      expect(error.detail).toEqual({ code: 'entity-not-found', entity: 'floor', id: MISSING_ID });
      expect(contents()).toEqual(before);
      expect(opened.client.inTransaction).toBe(false);
    });

    it('refuses a floor in the trash with entity-deleted naming it, and writes nothing', () => {
      trashRow(context, 'floor', FLOOR_ID);
      const before = contents();

      const error = databaseErrorOf(() => addRoom(KITCHEN_ID));

      expect(error.detail).toEqual({ code: 'entity-deleted', entity: 'floor', id: FLOOR_ID });
      expect(contents()).toEqual(before);
    });

    it('refuses an active floor whose property is in the trash, naming the property', () => {
      trashRow(context, 'property', PROPERTY_ID);
      const before = contents();

      const error = databaseErrorOf(() => addRoom(KITCHEN_ID));

      expect(error.detail).toEqual({ code: 'entity-deleted', entity: 'property', id: PROPERTY_ID });
      expect(contents()).toEqual(before);
      expect(opened.client.inTransaction).toBe(false);
    });

    it('reports every invalid field before it reads the floor, and writes nothing', () => {
      const before = contents();
      const readingsBefore = clock.readings.length;

      const result = rooms.create(KITCHEN_ID, {
        floorId: ' ',
        name: '',
        notes: 'a'.repeat(5_001),
        sortOrder: 1.5,
      });

      expect(result).toEqual({
        ok: false,
        error: {
          kind: 'validation',
          issues: [
            { field: 'floorId', code: 'required' },
            { field: 'name', code: 'required' },
            { field: 'notes', code: 'tooLong', max: 5_000, actual: 5_001 },
            { field: 'sortOrder', code: 'notInteger' },
          ],
        },
      });
      expect(contents()).toEqual(before);
      expect(clock.readings).toHaveLength(readingsBefore);
    });

    it('turns a retry with the same id into entity-exists, so the room is stored once', () => {
      addRoom(KITCHEN_ID);
      const before = contents();

      const error = databaseErrorOf(() => addRoom(KITCHEN_ID));

      expect(error.detail).toEqual({ code: 'entity-exists', entity: 'room', id: KITCHEN_ID });
      expect(contents()).toEqual(before);
    });

    it.each([
      ['an empty id', ''],
      ['an uppercase id', KITCHEN_ID.toUpperCase()],
      ['a UUID v4', '0b7f2c1e-4d3a-4f6b-9c2d-8e1f0a3b5c7d'],
    ])('refuses %s as invalidId: nothing written, no open transaction', (_case, id) => {
      const before = contents();

      const error = rejectionOf(() => addRoom(id));

      expect(error).toMatchObject({ code: 'invalidId', entity: 'room', column: 'id' });
      expect(contents()).toEqual(before);
      expect(opened.client.inTransaction).toBe(false);
    });

    it('leaves neither the row nor its entry when writing the entry fails', () => {
      const before = contents();
      failChangeLogInserts(opened.client);

      const error = databaseErrorOf(() => addRoom(KITCHEN_ID));

      expect(error.detail).toEqual({
        code: 'write-failed',
        step: 'statement',
        reason: 'error',
        entity: 'change_log',
      });
      expect(contents()).toEqual(before);
      expect(opened.client.inTransaction).toBe(false);
    });
  });

  describe('create without sortOrder', () => {
    /** Creates a Room on `floorId` without a `sort_order` and returns the one it got. */
    const appended = (id: EntityId, floorId = FLOOR_ID): number =>
      valueOf(rooms.create(id, { floorId, name: 'Neuer Raum' })).sortOrder;

    it('starts at 0 and puts every new room after the last one', () => {
      expect([appended(KITCHEN_ID), appended(BATH_ID), appended(HALL_ID)]).toEqual([0, 1, 2]);
      expect(rooms.listByFloor(FLOOR_ID).map((row) => row.id)).toEqual([
        KITCHEN_ID,
        BATH_ID,
        HALL_ID,
      ]);
    });

    it('goes after the highest active sort_order, not after the count, when rooms are trashed', () => {
      addRoom(KITCHEN_ID, { sortOrder: 0 });
      addRoom(BATH_ID, { sortOrder: 1 });
      addRoom(HALL_ID, { sortOrder: 2 });
      addRoom(STORE_ID, { sortOrder: 3 });
      trashRow(context, 'room', KITCHEN_ID);
      trashRow(context, 'room', BATH_ID);

      expect(appended(NEW_ROOM_ID)).toBe(4);
    });

    it('counts neither rooms in the trash nor rooms of other floors', () => {
      addRoom(OTHER_ROOM_ID, { floorId: OTHER_FLOOR_ID, sortOrder: 8 });
      addRoom(KITCHEN_ID, { sortOrder: 9 });
      trashRow(context, 'room', KITCHEN_ID);

      expect(appended(NEW_ROOM_ID)).toBe(0);
    });

    it('stays a safe integer at the ceiling and ties with the last room', () => {
      addRoom(KITCHEN_ID, { sortOrder: Number.MAX_SAFE_INTEGER });

      expect(appended(NEW_ROOM_ID)).toBe(Number.MAX_SAFE_INTEGER);
      // The stepping clock moved forward, so the newer room lists after the older one.
      expect(rooms.listByFloor(FLOOR_ID).map((row) => row.id)).toEqual([KITCHEN_ID, NEW_ROOM_ID]);
    });

    it('logs the insert with the position it got, in the same transaction', () => {
      addRoom(KITCHEN_ID, { sortOrder: 4 });
      const entriesBefore = contents().changeLog.length;
      const readingsBefore = clock.readings.length;

      appended(NEW_ROOM_ID);

      expect(clock.readings).toHaveLength(readingsBefore + 1);
      const writtenAt = clock.readings.at(-1);
      expect(rooms.findById(NEW_ROOM_ID)).toMatchObject({ sortOrder: 5, createdAt: writtenAt });
      expect(contents().changeLog.slice(entriesBefore)).toEqual([
        expect.objectContaining({ entityId: NEW_ROOM_ID, op: 'insert', changedAt: writtenAt }),
      ]);
    });

    it('checks a given sortOrder as before: a negative one and null are refused', () => {
      const negative = rooms.create(NEW_ROOM_ID, {
        floorId: FLOOR_ID,
        name: 'Bad',
        sortOrder: -1,
      });
      const nulled = rooms.create(NEW_ROOM_ID, {
        floorId: FLOOR_ID,
        name: 'Bad',
        sortOrder: null,
      } as unknown as NewRoomInput);

      expect(negative).toEqual({
        ok: false,
        error: {
          kind: 'validation',
          issues: [
            { field: 'sortOrder', code: 'outOfRange', min: 0, max: Number.MAX_SAFE_INTEGER },
          ],
        },
      });
      expect(nulled).toEqual({
        ok: false,
        error: { kind: 'validation', issues: [{ field: 'sortOrder', code: 'required' }] },
      });
      expect(contents().rooms).toEqual([]);
    });

    it('refuses a missing floor before it looks for a position', () => {
      const error = databaseErrorOf(() => appended(NEW_ROOM_ID, MISSING_ID));

      expect(error.detail).toEqual({ code: 'entity-not-found', entity: 'floor', id: MISSING_ID });
      expect(contents().rooms).toEqual([]);
    });
  });

  describe('findById', () => {
    it('returns the active room as stored', () => {
      const stored = addRoom(KITCHEN_ID);

      expect(rooms.findById(KITCHEN_ID)).toEqual(stored);
    });

    it('returns null for a missing id and for a room in the trash', () => {
      addRoom(KITCHEN_ID);
      trashRow(context, 'room', KITCHEN_ID);

      expect(rooms.findById(MISSING_ID)).toBeNull();
      expect(rooms.findById(KITCHEN_ID)).toBeNull();
    });

    it('throws read-failed if the driver throws', () => {
      opened.client.close();

      const error = databaseErrorOf(() => rooms.findById(KITCHEN_ID));

      expect(error.detail).toEqual({ code: 'read-failed', entity: 'room' });
    });

    it.each(NON_STRING_IDS)('refuses %s as invalidId before any SQL', (_case, id) => {
      // With the connection closed, any query would be read-failed.
      opened.client.close();

      const error = rejectionOf(() => rooms.findById(id as EntityId));

      expect(error).toMatchObject({ code: 'invalidId', entity: 'room', column: 'id' });
    });
  });

  describe('listByFloor', () => {
    it('lists the active rooms of the floor by sort_order, ties oldest first', () => {
      const store = addRoom(STORE_ID, { name: 'Abstellraum', sortOrder: 7 });
      // Equal sort_order, created in the opposite order of their IDs: created_at decides.
      const hall = addRoom(HALL_ID, { name: 'Flur', sortOrder: 2 });
      const bath = addRoom(BATH_ID, { name: 'Bad', sortOrder: 2 });
      addRoom(KITCHEN_ID, { sortOrder: 0 });
      trashRow(context, 'room', KITCHEN_ID);
      addRoom(OTHER_ROOM_ID, { floorId: OTHER_FLOOR_ID, sortOrder: 1 });

      expect(rooms.listByFloor(FLOOR_ID)).toEqual([hall, bath, store]);
    });

    it('orders rooms with equal sort_order created at the same time by id', () => {
      const sameTime = new Date(TEST_START);
      rooms = createRoomRepository({ ...context, clock: { now: () => sameTime } });
      const bath = addRoom(BATH_ID, { sortOrder: 1 });
      const kitchen = addRoom(KITCHEN_ID, { sortOrder: 1 });

      expect(rooms.listByFloor(FLOOR_ID)).toEqual([kitchen, bath]);
    });

    it('is empty for a floor without rooms and for a missing one', () => {
      expect(rooms.listByFloor(FLOOR_ID)).toEqual([]);
      expect(rooms.listByFloor(MISSING_ID)).toEqual([]);
    });

    it('throws read-failed if the driver throws', () => {
      opened.client.close();

      const error = databaseErrorOf(() => rooms.listByFloor(FLOOR_ID));

      expect(error.detail).toEqual({ code: 'read-failed', entity: 'room' });
    });

    it.each(NON_STRING_IDS)('refuses %s as invalidId before any SQL', (_case, id) => {
      // With the connection closed, any query would be read-failed.
      opened.client.close();

      const error = rejectionOf(() => rooms.listByFloor(id as EntityId));

      expect(error).toMatchObject({ code: 'invalidId', entity: 'room', column: 'floor_id' });
    });
  });

  describe('update', () => {
    let created: Room;

    beforeEach(() => {
      created = addRoom(KITCHEN_ID, { notes: 'Fliesen 30x60' });
    });

    it('changes the given fields cleaned and logs the changed columns', () => {
      const updated = valueOf(
        rooms.update(KITCHEN_ID, { name: ' Wohn\tküche ', notes: ' Fliesen 60x60\n' }),
      );

      const writtenAt = clock.readings.at(-1);
      expect(updated).toEqual({
        ...created,
        name: 'Wohn küche',
        notes: 'Fliesen 60x60',
        updatedAt: writtenAt,
      });
      expect(contents().rooms).toEqual([asStoredRow(updated)]);
      expect(contents().changeLog.at(-1)).toMatchObject({
        entity: 'room',
        entityId: KITCHEN_ID,
        op: 'update',
        changedFields: '["name","notes"]',
        changedAt: writtenAt,
      });
    });

    it('keeps a left-out field and clears the notes with null', () => {
      const updated = valueOf(rooms.update(KITCHEN_ID, { notes: null }));

      expect(updated).toMatchObject({ name: 'Küche', notes: null });
      expect(contents().changeLog.at(-1)?.changedFields).toBe('["notes"]');
    });

    it('writes nothing for a patch that changes no value', () => {
      const before = contents();

      expect(valueOf(rooms.update(KITCHEN_ID, { name: 'Küche ' }))).toEqual(created);
      expect(valueOf(rooms.update(KITCHEN_ID, {}))).toEqual(created);
      expect(contents()).toEqual(before);
    });

    it('changes only the name when a patch also names its floor or position', () => {
      const patch = { name: 'Wohnküche', sortOrder: 5, floorId: OTHER_FLOOR_ID };

      const updated = valueOf(rooms.update(KITCHEN_ID, patch as RoomPatch));

      expect(updated).toMatchObject({ floorId: FLOOR_ID, name: 'Wohnküche', sortOrder: 0 });
      expect(contents().changeLog.at(-1)?.changedFields).toBe('["name"]');
    });

    it('reports every invalid field and writes nothing', () => {
      const before = contents();

      const result = rooms.update(KITCHEN_ID, { name: 'Kü\u2028che', notes: 'a\u202Eb' });

      expect(result).toEqual({
        ok: false,
        error: {
          kind: 'validation',
          issues: [
            { field: 'name', code: 'invalidCharacters', codePoints: [0x2028] },
            { field: 'notes', code: 'invalidCharacters', codePoints: [0x202e] },
          ],
        },
      });
      expect(contents()).toEqual(before);
    });

    it.each([
      ['entity-not-found', MISSING_ID],
      ['entity-deleted', KITCHEN_ID],
    ])('throws %s and writes nothing', (code, id) => {
      trashRow(context, 'room', KITCHEN_ID);
      const before = contents();

      const error = databaseErrorOf(() => rooms.update(id, { name: 'Wohnküche' }));

      expect(error.detail).toEqual({ code, entity: 'room', id });
      expect(contents()).toEqual(before);
    });

    it('leaves the row as it was when writing the entry fails', () => {
      const before = contents();
      failChangeLogInserts(opened.client);

      const error = databaseErrorOf(() => rooms.update(KITCHEN_ID, { name: 'Wohnküche' }));

      expect(error.detail).toMatchObject({ code: 'write-failed', entity: 'change_log' });
      expect(contents()).toEqual(before);
      expect(opened.client.inTransaction).toBe(false);
    });
  });

  describe('reorder', () => {
    /** The rooms as stored, by ID. */
    const storedRooms = (): ReadonlyMap<EntityId, Room> =>
      new Map(contents().rooms.map((row) => [row.id, row]));

    beforeEach(() => {
      addRoom(KITCHEN_ID, { name: 'Küche', sortOrder: 0 });
      addRoom(BATH_ID, { name: 'Bad', sortOrder: 1 });
      addRoom(HALL_ID, { name: 'Flur', sortOrder: 2 });
    });

    it('stores each index as sort_order in one transaction and logs only the changed rooms', () => {
      const before = storedRooms();
      const entriesBefore = contents().changeLog.length;

      const reordered = rooms.reorder(FLOOR_ID, [BATH_ID, KITCHEN_ID, HALL_ID]);

      const writtenAt = clock.readings.at(-1);
      expect(reordered.map(asStoredRow)).toEqual([
        { ...before.get(BATH_ID), sortOrder: 0, updatedAt: writtenAt },
        { ...before.get(KITCHEN_ID), sortOrder: 1, updatedAt: writtenAt },
        before.get(HALL_ID),
      ]);
      expect(rooms.listByFloor(FLOOR_ID)).toEqual(reordered);
      const entries = contents().changeLog.slice(entriesBefore);
      expect(entries).toEqual([
        expect.objectContaining({ entityId: BATH_ID, op: 'update', changedAt: writtenAt }),
        expect.objectContaining({ entityId: KITCHEN_ID, op: 'update', changedAt: writtenAt }),
      ]);
      expect(entries.map((entry) => entry.changedFields)).toEqual([
        '["sort_order"]',
        '["sort_order"]',
      ]);
    });

    it('replaces gaps and ties written before by 0, 1 in the order shown', () => {
      addRoom(STORE_ID, { floorId: OTHER_FLOOR_ID, sortOrder: 9 });
      addRoom(OTHER_ROOM_ID, { floorId: OTHER_FLOOR_ID, sortOrder: 9 });
      const shown = rooms.listByFloor(OTHER_FLOOR_ID).map((row) => row.id);

      const reordered = rooms.reorder(OTHER_FLOOR_ID, shown);

      expect(reordered.map((row) => [row.id, row.sortOrder])).toEqual([
        [STORE_ID, 0],
        [OTHER_ROOM_ID, 1],
      ]);
    });

    it('leaves rooms in the trash and rooms of other floors as they were', () => {
      addRoom(STORE_ID, { sortOrder: 5 });
      trashRow(context, 'room', STORE_ID);
      addRoom(OTHER_ROOM_ID, { floorId: OTHER_FLOOR_ID, sortOrder: 4 });
      const before = storedRooms();

      rooms.reorder(FLOOR_ID, [HALL_ID, BATH_ID, KITCHEN_ID]);

      expect(storedRooms().get(STORE_ID)).toEqual(before.get(STORE_ID));
      expect(storedRooms().get(OTHER_ROOM_ID)).toEqual(before.get(OTHER_ROOM_ID));
    });

    it('writes nothing when the order stays the same', () => {
      const before = contents();

      const reordered = rooms.reorder(FLOOR_ID, [KITCHEN_ID, BATH_ID, HALL_ID]);

      expect(reordered).toEqual(rooms.listByFloor(FLOOR_ID));
      expect(contents()).toEqual(before);
    });

    it('accepts an empty list for a floor without active rooms', () => {
      const before = contents();

      expect(rooms.reorder(OTHER_FLOOR_ID, [])).toEqual([]);
      expect(contents()).toEqual(before);
    });

    it.each([
      ['leaves a room out', () => [BATH_ID, KITCHEN_ID]],
      ['names a room twice', () => [BATH_ID, KITCHEN_ID, KITCHEN_ID]],
      ['names an unknown id', () => [BATH_ID, KITCHEN_ID, HALL_ID, MISSING_ID]],
      ['names a room in the trash', () => [BATH_ID, KITCHEN_ID, HALL_ID, STORE_ID]],
      ['names a room of another floor', () => [BATH_ID, KITCHEN_ID, HALL_ID, OTHER_ROOM_ID]],
    ])('throws order-mismatch and writes nothing when the list %s', (_case, roomIds) => {
      addRoom(STORE_ID);
      trashRow(context, 'room', STORE_ID);
      addRoom(OTHER_ROOM_ID, { floorId: OTHER_FLOOR_ID });
      const before = contents();

      const error = databaseErrorOf(() => rooms.reorder(FLOOR_ID, roomIds()));

      expect(error.detail).toEqual({ code: 'order-mismatch', entity: 'room' });
      expect(contents()).toEqual(before);
      expect(opened.client.inTransaction).toBe(false);
    });

    it.each([
      ['entity-not-found', 'floor', MISSING_ID],
      ['entity-deleted', 'floor', OTHER_FLOOR_ID],
    ] as const)('throws %s for the %s and writes nothing', (code, entity, floorId) => {
      trashRow(context, 'floor', OTHER_FLOOR_ID);
      const before = contents();

      const error = databaseErrorOf(() => rooms.reorder(floorId, []));

      expect(error.detail).toEqual({ code, entity, id: floorId });
      expect(contents()).toEqual(before);
    });

    it('refuses an active floor whose property is in the trash, naming the property', () => {
      trashRow(context, 'property', PROPERTY_ID);
      const before = contents();

      const error = databaseErrorOf(() => rooms.reorder(FLOOR_ID, [BATH_ID, KITCHEN_ID, HALL_ID]));

      expect(error.detail).toEqual({ code: 'entity-deleted', entity: 'property', id: PROPERTY_ID });
      expect(contents()).toEqual(before);
    });

    it('rolls back every room when a later one fails, so no order is half-stored', () => {
      const before = contents();
      opened.client.exec(
        `CREATE TEMP TRIGGER fail_room_update BEFORE UPDATE ON room WHEN NEW.id = '${HALL_ID}'
         BEGIN SELECT RAISE(ABORT, 'synthetic room failure'); END`,
      );

      // The bathroom's change is written first, then the hall's fails.
      const error = databaseErrorOf(() => rooms.reorder(FLOOR_ID, [BATH_ID, HALL_ID, KITCHEN_ID]));

      expect(error.detail).toEqual({
        code: 'write-failed',
        step: 'statement',
        reason: 'error',
        entity: 'room',
      });
      expect(contents()).toEqual(before);
      expect(opened.client.inTransaction).toBe(false);
    });
  });
});
