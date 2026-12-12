import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Wall, WallInput, WallPatch } from '../entities/wall';
import { changeLog } from '../schema/change-log';
import { wall } from '../schema/tables';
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
import { createRoomRepository } from './room-repository';
import { createWallRepository, type WallRepository } from './wall-repository';

// Synthetic data only.
const PROPERTY_ID = '019a8f3c-5e2b-7d41-9c3a-000000000001';
const FLOOR_ID = '019a8f3c-5e2b-7d41-9c3a-000000000011';
const ROOM_ID = '019a8f3c-5e2b-7d41-9c3a-000000000031';
const OTHER_ROOM_ID = '019a8f3c-5e2b-7d41-9c3a-000000000032';
const NORTH_ID = '019a8f3c-5e2b-7d41-9c3a-000000000051';
const EAST_ID = '019a8f3c-5e2b-7d41-9c3a-000000000052';
const SOUTH_ID = '019a8f3c-5e2b-7d41-9c3a-000000000053';
const OTHER_WALL_ID = '019a8f3c-5e2b-7d41-9c3a-000000000061';
const MISSING_ID = '019a8f3c-5e2b-7d41-9c3a-0000000000ff';

describe('WallRepository', () => {
  let opened: MigratedTestDatabase;
  let clock: SteppingClock;
  let context: RepositoryContext;
  let walls: WallRepository;

  /** The walls and the log as stored; the seeded property, floor and rooms do not change. */
  const contents = () => ({
    walls: opened.database.select().from(wall).all(),
    changeLog: opened.database.select().from(changeLog).all(),
  });

  /** Creates a Wall in the room, without dimensions unless `input` gives them. */
  const addWall = (id: EntityId, input: Partial<WallInput> = {}): Wall =>
    valueOf(walls.create(id, { roomId: ROOM_ID, name: 'Nordwand', ...input }));

  beforeEach(() => {
    opened = openMigratedDatabase();
    clock = steppingClock();
    context = { db: opened.database, clock, deviceId: opened.deviceId };
    walls = createWallRepository(context);
    valueOf(createPropertyRepository(context).create(PROPERTY_ID, { name: 'Haus am See' }));
    valueOf(
      createFloorRepository(context).create(FLOOR_ID, { propertyId: PROPERTY_ID, name: 'EG' }),
    );
    const rooms = createRoomRepository(context);
    valueOf(rooms.create(ROOM_ID, { floorId: FLOOR_ID, name: 'Küche' }));
    valueOf(rooms.create(OTHER_ROOM_ID, { floorId: FLOOR_ID, name: 'Bad' }));
  });

  afterEach(() => {
    if (opened.client.open) opened.client.close();
  });

  describe('create', () => {
    it('stores the cleaned wall in its active room, with its insert entry', () => {
      const readingsBefore = clock.readings.length;

      const stored = valueOf(
        walls.create(NORTH_ID, {
          roomId: ROOM_ID,
          name: ' Nord\nwand ',
          widthCm: 420,
          heightCm: 250,
        }),
      );

      // One clock reading, the transaction's: its time is on the row and on the entry.
      expect(clock.readings).toHaveLength(readingsBefore + 1);
      const writtenAt = clock.readings.at(-1);
      expect(stored).toEqual({
        id: NORTH_ID,
        roomId: ROOM_ID,
        name: 'Nord wand',
        widthCm: 420,
        heightCm: 250,
        createdAt: writtenAt,
        updatedAt: writtenAt,
        deletedAt: null,
      });
      expect(contents().walls).toEqual([asStoredRow(stored)]);
      expect(contents().changeLog.at(-1)).toEqual({
        id: 5,
        entity: 'wall',
        entityId: NORTH_ID,
        op: 'insert',
        changedFields: null,
        changedAt: writtenAt,
        deviceId: opened.deviceId,
        syncedAt: null,
      });
    });

    it('stores left-out or null dimensions as null', () => {
      const leftOut = addWall(NORTH_ID);
      const nulled = addWall(EAST_ID, { widthCm: null, heightCm: null });

      expect([leftOut.widthCm, leftOut.heightCm, nulled.widthCm, nulled.heightCm]).toEqual([
        null,
        null,
        null,
        null,
      ]);
    });

    it('refuses a missing room with entity-not-found naming it, and writes nothing', () => {
      const before = contents();

      const error = databaseErrorOf(() => addWall(NORTH_ID, { roomId: MISSING_ID }));

      expect(error.detail).toEqual({ code: 'entity-not-found', entity: 'room', id: MISSING_ID });
      expect(contents()).toEqual(before);
      expect(opened.client.inTransaction).toBe(false);
    });

    it.each([
      ['room', ROOM_ID],
      ['floor', FLOOR_ID],
      ['property', PROPERTY_ID],
    ] as const)(
      'refuses a wall below a %s in the trash, naming it, and writes nothing',
      (entity, id) => {
        trashRow(context, entity, id);
        const before = contents();

        const error = databaseErrorOf(() => addWall(NORTH_ID));

        expect(error.detail).toEqual({ code: 'entity-deleted', entity, id });
        expect(contents()).toEqual(before);
        expect(opened.client.inTransaction).toBe(false);
      },
    );

    it('reports every invalid field before it reads the room, and writes nothing', () => {
      const before = contents();
      const readingsBefore = clock.readings.length;

      const result = walls.create(NORTH_ID, { roomId: '', name: ' ', widthCm: 0, heightCm: 250.5 });

      expect(result).toEqual({
        ok: false,
        error: {
          kind: 'validation',
          issues: [
            { field: 'roomId', code: 'required' },
            { field: 'name', code: 'required' },
            { field: 'widthCm', code: 'outOfRange', min: 1, max: 10_000 },
            { field: 'heightCm', code: 'notInteger' },
          ],
        },
      });
      expect(contents()).toEqual(before);
      expect(clock.readings).toHaveLength(readingsBefore);
    });

    it('turns a retry with the same id into entity-exists, so the wall is stored once', () => {
      addWall(NORTH_ID);
      const before = contents();

      const error = databaseErrorOf(() => addWall(NORTH_ID));

      expect(error.detail).toEqual({ code: 'entity-exists', entity: 'wall', id: NORTH_ID });
      expect(contents()).toEqual(before);
    });

    it.each([
      ['an empty id', ''],
      ['an uppercase id', NORTH_ID.toUpperCase()],
      ['a UUID v4', '0b7f2c1e-4d3a-4f6b-9c2d-8e1f0a3b5c7d'],
    ])('refuses %s as invalidId: nothing written, no open transaction', (_case, id) => {
      const before = contents();

      const error = rejectionOf(() => addWall(id));

      expect(error).toMatchObject({ code: 'invalidId', entity: 'wall', column: 'id' });
      expect(contents()).toEqual(before);
      expect(opened.client.inTransaction).toBe(false);
    });

    it('leaves neither the row nor its entry when writing the entry fails', () => {
      const before = contents();
      failChangeLogInserts(opened.client);

      const error = databaseErrorOf(() => addWall(NORTH_ID));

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

  describe('findById', () => {
    it('returns the active wall as stored', () => {
      const stored = addWall(NORTH_ID, { widthCm: 300 });

      expect(walls.findById(NORTH_ID)).toEqual(stored);
    });

    it('returns null for a missing id and for a wall in the trash', () => {
      addWall(NORTH_ID);
      trashRow(context, 'wall', NORTH_ID);

      expect(walls.findById(MISSING_ID)).toBeNull();
      expect(walls.findById(NORTH_ID)).toBeNull();
    });

    it('throws read-failed if the driver throws', () => {
      opened.client.close();

      const error = databaseErrorOf(() => walls.findById(NORTH_ID));

      expect(error.detail).toEqual({ code: 'read-failed', entity: 'wall' });
    });

    it.each(NON_STRING_IDS)('refuses %s as invalidId before any SQL', (_case, id) => {
      // With the connection closed, any query would be read-failed.
      opened.client.close();

      const error = rejectionOf(() => walls.findById(id as EntityId));

      expect(error).toMatchObject({ code: 'invalidId', entity: 'wall', column: 'id' });
    });
  });

  describe('listByRoom', () => {
    it('lists the active walls of the room oldest first and leaves the trash out', () => {
      // Created in the opposite order of their IDs, so the order can only come from created_at.
      const south = addWall(SOUTH_ID, { name: 'Südwand' });
      addWall(EAST_ID, { name: 'Ostwand' });
      const north = addWall(NORTH_ID, { name: 'Nordwand' });
      trashRow(context, 'wall', EAST_ID);
      addWall(OTHER_WALL_ID, { roomId: OTHER_ROOM_ID });

      expect(walls.listByRoom(ROOM_ID)).toEqual([south, north]);
    });

    it('orders walls created at the same time by id', () => {
      const sameTime = new Date(TEST_START);
      walls = createWallRepository({ ...context, clock: { now: () => sameTime } });
      const east = addWall(EAST_ID);
      const north = addWall(NORTH_ID);

      expect(walls.listByRoom(ROOM_ID)).toEqual([north, east]);
    });

    it('is empty for a room without walls and for a missing one', () => {
      expect(walls.listByRoom(ROOM_ID)).toEqual([]);
      expect(walls.listByRoom(MISSING_ID)).toEqual([]);
    });

    it('throws read-failed if the driver throws', () => {
      opened.client.close();

      const error = databaseErrorOf(() => walls.listByRoom(ROOM_ID));

      expect(error.detail).toEqual({ code: 'read-failed', entity: 'wall' });
    });

    it.each(NON_STRING_IDS)('refuses %s as invalidId before any SQL', (_case, id) => {
      // With the connection closed, any query would be read-failed.
      opened.client.close();

      const error = rejectionOf(() => walls.listByRoom(id as EntityId));

      expect(error).toMatchObject({ code: 'invalidId', entity: 'wall', column: 'room_id' });
    });
  });

  describe('update', () => {
    let created: Wall;

    beforeEach(() => {
      created = addWall(NORTH_ID, { widthCm: 420, heightCm: 250 });
    });

    it('changes the given fields cleaned and logs the changed columns', () => {
      const updated = valueOf(
        walls.update(NORTH_ID, { name: ' Wand\tmit Tür ', widthCm: 380, heightCm: 260 }),
      );

      const writtenAt = clock.readings.at(-1);
      expect(updated).toEqual({
        ...created,
        name: 'Wand mit Tür',
        widthCm: 380,
        heightCm: 260,
        updatedAt: writtenAt,
      });
      expect(contents().walls).toEqual([asStoredRow(updated)]);
      expect(contents().changeLog.at(-1)).toMatchObject({
        entity: 'wall',
        entityId: NORTH_ID,
        op: 'update',
        changedFields: '["height_cm","name","width_cm"]',
        changedAt: writtenAt,
      });
    });

    it('keeps a left-out field and clears a dimension with null', () => {
      const updated = valueOf(walls.update(NORTH_ID, { widthCm: null }));

      expect(updated).toMatchObject({ name: 'Nordwand', widthCm: null, heightCm: 250 });
      expect(contents().changeLog.at(-1)?.changedFields).toBe('["width_cm"]');
    });

    it('writes nothing for a patch that changes no value', () => {
      const before = contents();

      expect(valueOf(walls.update(NORTH_ID, { name: ' Nordwand', widthCm: 420 }))).toEqual(created);
      expect(valueOf(walls.update(NORTH_ID, {}))).toEqual(created);
      expect(contents()).toEqual(before);
    });

    it('changes only the name when a patch also names another room', () => {
      const patch = { name: 'Fensterwand', roomId: OTHER_ROOM_ID };

      const updated = valueOf(walls.update(NORTH_ID, patch as WallPatch));

      expect(updated).toMatchObject({ roomId: ROOM_ID, name: 'Fensterwand' });
      expect(contents().changeLog.at(-1)?.changedFields).toBe('["name"]');
    });

    it('reports every invalid field and writes nothing', () => {
      const before = contents();

      const result = walls.update(NORTH_ID, { name: '', widthCm: 10_001, heightCm: -1 });

      expect(result).toEqual({
        ok: false,
        error: {
          kind: 'validation',
          issues: [
            { field: 'name', code: 'required' },
            { field: 'widthCm', code: 'outOfRange', min: 1, max: 10_000 },
            { field: 'heightCm', code: 'outOfRange', min: 1, max: 10_000 },
          ],
        },
      });
      expect(contents()).toEqual(before);
    });

    it.each([
      ['entity-not-found', MISSING_ID],
      ['entity-deleted', NORTH_ID],
    ])('throws %s and writes nothing', (code, id) => {
      trashRow(context, 'wall', NORTH_ID);
      const before = contents();

      const error = databaseErrorOf(() => walls.update(id, { name: 'Fensterwand' }));

      expect(error.detail).toEqual({ code, entity: 'wall', id });
      expect(contents()).toEqual(before);
    });

    it('leaves the row as it was when writing the entry fails', () => {
      const before = contents();
      failChangeLogInserts(opened.client);

      const error = databaseErrorOf(() => walls.update(NORTH_ID, { name: 'Fensterwand' }));

      expect(error.detail).toMatchObject({ code: 'write-failed', entity: 'change_log' });
      expect(contents()).toEqual(before);
      expect(opened.client.inTransaction).toBe(false);
    });
  });
});
