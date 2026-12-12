import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { changeLog } from '../schema/change-log';
import { floor, property, room, wall } from '../schema/tables';
import { insertEntity } from '../store/entity-writes';
import { writeTransaction, type SyncResult, type Writer } from '../store/transaction';
import { openMigratedDatabase, type MigratedTestDatabase } from '../testing/migrated-database';
import {
  asStoredRow,
  databaseErrorOf,
  steppingClock,
  TEST_START,
  trashRow,
  valueOf,
} from '../testing/repository-test-kit';
import {
  requireActiveAssignment,
  requireActiveFloor,
  requireActiveProperty,
  requireActiveRoom,
  type ParentAssignment,
} from './chain';
import type { RepositoryContext } from './context';
import { createFloorRepository } from './floor-repository';
import { createPropertyRepository } from './property-repository';
import { createRoomRepository } from './room-repository';
import { createWallRepository } from './wall-repository';

// Synthetic data only.
const PROPERTY_ID = '019a8f3c-5e2b-7d41-9c3a-000000000001';
const FLOOR_ID = '019a8f3c-5e2b-7d41-9c3a-000000000011';
const ROOM_ID = '019a8f3c-5e2b-7d41-9c3a-000000000031';
const ORPHAN_FLOOR_ID = '019a8f3c-5e2b-7d41-9c3a-000000000019';
const OTHER_PROPERTY_ID = '019a8f3c-5e2b-7d41-9c3a-000000000002';
const FOREIGN_FLOOR_ID = '019a8f3c-5e2b-7d41-9c3a-000000000012';
const OTHER_ROOM_ID = '019a8f3c-5e2b-7d41-9c3a-000000000032';
const FOREIGN_ROOM_ID = '019a8f3c-5e2b-7d41-9c3a-000000000033';
const WALL_ID = '019a8f3c-5e2b-7d41-9c3a-000000000051';
const OTHER_WALL_ID = '019a8f3c-5e2b-7d41-9c3a-000000000052';
const MISSING_ID = '019a8f3c-5e2b-7d41-9c3a-0000000000ff';

describe('chain checks', () => {
  let opened: MigratedTestDatabase;
  let context: RepositoryContext;

  const contents = () => ({
    properties: opened.database.select().from(property).all(),
    floors: opened.database.select().from(floor).all(),
    rooms: opened.database.select().from(room).all(),
    walls: opened.database.select().from(wall).all(),
    changeLog: opened.database.select().from(changeLog).all(),
  });

  /** Runs `check` in a write transaction of its own and returns what it returned. */
  const inTransaction = <T>(check: (writer: Writer) => SyncResult<T>): SyncResult<T> =>
    writeTransaction(context, check);

  beforeEach(() => {
    opened = openMigratedDatabase();
    context = { db: opened.database, clock: steppingClock(), deviceId: opened.deviceId };
    valueOf(createPropertyRepository(context).create(PROPERTY_ID, { name: 'Haus am See' }));
    valueOf(
      createFloorRepository(context).create(FLOOR_ID, { propertyId: PROPERTY_ID, name: 'EG' }),
    );
    valueOf(createRoomRepository(context).create(ROOM_ID, { floorId: FLOOR_ID, name: 'Küche' }));
  });

  afterEach(() => {
    if (opened.client.open) opened.client.close();
  });

  describe('requireActiveProperty', () => {
    it('returns the active property as stored and writes nothing', () => {
      const before = contents();

      const checked = inTransaction((writer) => requireActiveProperty(writer, PROPERTY_ID));

      expect(asStoredRow(checked)).toEqual(before.properties[0]);
      expect(contents()).toEqual(before);
    });

    it.each([
      ['entity-not-found', MISSING_ID],
      ['entity-deleted', PROPERTY_ID],
    ])('throws %s naming the property', (code, id) => {
      trashRow(context, 'property', PROPERTY_ID);

      const error = databaseErrorOf(() =>
        inTransaction((writer) => requireActiveProperty(writer, id)),
      );

      expect(error.detail).toEqual({ code, entity: 'property', id });
    });
  });

  describe('requireActiveFloor', () => {
    it('returns the active floor as stored and writes nothing', () => {
      const before = contents();

      const checked = inTransaction((writer) => requireActiveFloor(writer, FLOOR_ID));

      expect(asStoredRow(checked)).toEqual(before.floors[0]);
      expect(contents()).toEqual(before);
    });

    it.each([
      ['entity-not-found', MISSING_ID],
      ['entity-deleted', FLOOR_ID],
    ])('throws %s naming the floor', (code, id) => {
      trashRow(context, 'floor', FLOOR_ID);

      const error = databaseErrorOf(() =>
        inTransaction((writer) => requireActiveFloor(writer, id)),
      );

      expect(error.detail).toEqual({ code, entity: 'floor', id });
    });

    it('throws entity-deleted naming the property above an active floor', () => {
      trashRow(context, 'property', PROPERTY_ID);

      const error = databaseErrorOf(() =>
        inTransaction((writer) => requireActiveFloor(writer, FLOOR_ID)),
      );

      expect(error.detail).toEqual({ code: 'entity-deleted', entity: 'property', id: PROPERTY_ID });
    });

    it('throws entity-not-found naming the property if a floor names a missing one', () => {
      // Inconsistent data the foreign key normally prevents, seeded with it switched off.
      opened.client.pragma('foreign_keys = OFF');
      opened.client
        .prepare(
          `INSERT INTO floor (id, property_id, name, sort_order, created_at, updated_at)
           VALUES (?, ?, 'Synthetic floor', 0, ?, ?)`,
        )
        .run(ORPHAN_FLOOR_ID, MISSING_ID, TEST_START, TEST_START);
      opened.client.pragma('foreign_keys = ON');

      const error = databaseErrorOf(() =>
        inTransaction((writer) => requireActiveFloor(writer, ORPHAN_FLOOR_ID)),
      );

      expect(error.detail).toEqual({
        code: 'entity-not-found',
        entity: 'property',
        id: MISSING_ID,
      });
    });
  });

  describe('requireActiveRoom', () => {
    it('returns the active room as stored and writes nothing', () => {
      const before = contents();

      const checked = inTransaction((writer) => requireActiveRoom(writer, ROOM_ID));

      expect(asStoredRow(checked)).toEqual(before.rooms[0]);
      expect(contents()).toEqual(before);
    });

    it.each([
      ['entity-not-found', MISSING_ID],
      ['entity-deleted', ROOM_ID],
    ])('throws %s naming the room', (code, id) => {
      trashRow(context, 'room', ROOM_ID);

      const error = databaseErrorOf(() => inTransaction((writer) => requireActiveRoom(writer, id)));

      expect(error.detail).toEqual({ code, entity: 'room', id });
    });

    it.each([
      ['floor', FLOOR_ID],
      ['property', PROPERTY_ID],
    ] as const)('throws entity-deleted naming the %s above an active room', (entity, id) => {
      trashRow(context, entity, id);

      const error = databaseErrorOf(() =>
        inTransaction((writer) => requireActiveRoom(writer, ROOM_ID)),
      );

      expect(error.detail).toEqual({ code: 'entity-deleted', entity, id });
    });

    it('names the lowest row that fails when several rows of the chain are in the trash', () => {
      trashRow(context, 'property', PROPERTY_ID);
      trashRow(context, 'floor', FLOOR_ID);

      const error = databaseErrorOf(() =>
        inTransaction((writer) => requireActiveRoom(writer, ROOM_ID)),
      );

      expect(error.detail).toEqual({ code: 'entity-deleted', entity: 'floor', id: FLOOR_ID });
    });
  });

  describe('requireActiveAssignment', () => {
    /** A wall photo of WALL_ID, as the chain stores it. */
    const WALL_PHOTO: ParentAssignment = {
      propertyId: PROPERTY_ID,
      roomId: ROOM_ID,
      wallId: WALL_ID,
    };
    const ROOM_PHOTO: ParentAssignment = { ...WALL_PHOTO, wallId: null };
    const PROPERTY_PHOTO: ParentAssignment = { ...ROOM_PHOTO, roomId: null };

    /**
     * Runs the check in a transaction of its own, on a Writer that records the table of each
     * statement and passes it on; returns those tables.
     */
    const tablesRead = (assignment: ParentAssignment): string[] =>
      inTransaction((writer) => {
        const tables: string[] = [];
        const recording: Writer = {
          now: writer.now,
          deviceId: writer.deviceId,
          run(entity, statement) {
            tables.push(String(entity));
            return writer.run(entity, statement);
          },
        };
        requireActiveAssignment(recording, 'photo', assignment);
        return tables;
      });

    /** The error of the check, after asserting that nothing was written. */
    const refusal = (assignment: ParentAssignment) => {
      const before = contents();
      const error = databaseErrorOf(() =>
        inTransaction((writer) => requireActiveAssignment(writer, 'photo', assignment)),
      );
      expect(contents()).toEqual(before);
      expect(opened.client.inTransaction).toBe(false);
      return error.detail;
    };

    beforeEach(() => {
      valueOf(createPropertyRepository(context).create(OTHER_PROPERTY_ID, { name: 'Gartenhaus' }));
      valueOf(
        createFloorRepository(context).create(FOREIGN_FLOOR_ID, {
          propertyId: OTHER_PROPERTY_ID,
          name: 'EG',
        }),
      );
      const rooms = createRoomRepository(context);
      valueOf(rooms.create(OTHER_ROOM_ID, { floorId: FLOOR_ID, name: 'Bad' }));
      valueOf(rooms.create(FOREIGN_ROOM_ID, { floorId: FOREIGN_FLOOR_ID, name: 'Werkstatt' }));
      const walls = createWallRepository(context);
      valueOf(walls.create(WALL_ID, { roomId: ROOM_ID, name: 'Nordwand' }));
      valueOf(walls.create(OTHER_WALL_ID, { roomId: OTHER_ROOM_ID, name: 'Ostwand' }));
    });

    it.each([
      ['a wall', WALL_PHOTO, ['wall', 'room', 'floor', 'property']],
      ['a room', ROOM_PHOTO, ['room', 'floor', 'property']],
      ['a property', PROPERTY_PHOTO, ['property']],
    ])(
      'passes for %s, reading one row per level and writing nothing',
      (_level, assignment, tables) => {
        const before = contents();

        expect(tablesRead(assignment)).toEqual(tables);
        expect(contents()).toEqual(before);
      },
    );

    describe('property only', () => {
      it.each([
        ['entity-not-found', MISSING_ID],
        ['entity-deleted', PROPERTY_ID],
      ])('throws %s naming the property', (code, id) => {
        trashRow(context, 'property', PROPERTY_ID);

        expect(refusal({ ...PROPERTY_PHOTO, propertyId: id })).toEqual({
          code,
          entity: 'property',
          id,
        });
      });
    });

    describe('room', () => {
      it.each([
        ['entity-not-found', MISSING_ID],
        ['entity-deleted', ROOM_ID],
      ])('throws %s naming the room', (code, id) => {
        trashRow(context, 'room', ROOM_ID);

        expect(refusal({ ...ROOM_PHOTO, roomId: id })).toEqual({ code, entity: 'room', id });
      });

      it.each([
        ['floor', FLOOR_ID],
        ['property', PROPERTY_ID],
      ] as const)('throws entity-deleted naming the %s above an active room', (entity, id) => {
        trashRow(context, entity, id);

        expect(refusal(ROOM_PHOTO)).toEqual({ code: 'entity-deleted', entity, id });
      });

      it('throws assignment-mismatch on property_id for a room in another property', () => {
        expect(refusal({ ...ROOM_PHOTO, roomId: FOREIGN_ROOM_ID })).toEqual({
          code: 'assignment-mismatch',
          entity: 'photo',
          column: 'property_id',
        });
      });
    });

    describe('wall', () => {
      it.each([
        ['entity-not-found', MISSING_ID],
        ['entity-deleted', WALL_ID],
      ])('throws %s naming the wall', (code, id) => {
        trashRow(context, 'wall', WALL_ID);

        expect(refusal({ ...WALL_PHOTO, wallId: id })).toEqual({ code, entity: 'wall', id });
      });

      it('throws entity-deleted naming the room above an active wall', () => {
        trashRow(context, 'room', ROOM_ID);

        expect(refusal(WALL_PHOTO)).toEqual({
          code: 'entity-deleted',
          entity: 'room',
          id: ROOM_ID,
        });
      });

      it.each([
        ['a wall of another room', { ...WALL_PHOTO, wallId: OTHER_WALL_ID }],
        ['a wall without its room', { ...WALL_PHOTO, roomId: null }],
      ])('throws assignment-mismatch on room_id for %s', (_case, assignment) => {
        expect(refusal(assignment)).toEqual({
          code: 'assignment-mismatch',
          entity: 'photo',
          column: 'room_id',
        });
      });

      it('throws assignment-mismatch on property_id for a consistent wall and room of another property', () => {
        expect(refusal({ ...WALL_PHOTO, propertyId: OTHER_PROPERTY_ID })).toEqual({
          code: 'assignment-mismatch',
          entity: 'photo',
          column: 'property_id',
        });
      });

      it('names the entity being written in assignment-mismatch', () => {
        const error = databaseErrorOf(() =>
          inTransaction((writer) =>
            requireActiveAssignment(writer, 'event', { ...WALL_PHOTO, roomId: OTHER_ROOM_ID }),
          ),
        );

        expect(error.detail).toEqual({
          code: 'assignment-mismatch',
          entity: 'event',
          column: 'room_id',
        });
      });
    });

    describe('order: the lowest row that fails decides', () => {
      it('throws entity-deleted for a wall in the trash that also names another room', () => {
        trashRow(context, 'wall', OTHER_WALL_ID);

        expect(refusal({ ...WALL_PHOTO, wallId: OTHER_WALL_ID })).toEqual({
          code: 'entity-deleted',
          entity: 'wall',
          id: OTHER_WALL_ID,
        });
      });

      it('names the room when the room and the property of an active wall are in the trash', () => {
        trashRow(context, 'property', PROPERTY_ID);
        trashRow(context, 'room', ROOM_ID);

        expect(refusal(WALL_PHOTO)).toEqual({
          code: 'entity-deleted',
          entity: 'room',
          id: ROOM_ID,
        });
      });

      it('names the mismatch on room_id before a property in the trash', () => {
        trashRow(context, 'property', PROPERTY_ID);

        expect(refusal({ ...WALL_PHOTO, wallId: OTHER_WALL_ID })).toMatchObject({
          code: 'assignment-mismatch',
          column: 'room_id',
        });
      });

      it('names the mismatch on property_id before a property in the trash', () => {
        trashRow(context, 'property', OTHER_PROPERTY_ID);

        expect(refusal({ ...ROOM_PHOTO, propertyId: OTHER_PROPERTY_ID })).toMatchObject({
          code: 'assignment-mismatch',
          column: 'property_id',
        });
      });
    });

    it('leaves the Writer usable after each refusal, so a caller may go on in its transaction', () => {
      trashRow(context, 'wall', OTHER_WALL_ID);
      const refusals: ParentAssignment[] = [
        { ...WALL_PHOTO, wallId: OTHER_WALL_ID },
        { ...WALL_PHOTO, roomId: null },
        { ...ROOM_PHOTO, roomId: FOREIGN_ROOM_ID },
        { ...PROPERTY_PHOTO, propertyId: MISSING_ID },
      ];

      const codes = inTransaction((writer) => {
        const refused = refusals.map(
          (assignment) =>
            databaseErrorOf(() => requireActiveAssignment(writer, 'photo', assignment)).detail.code,
        );
        requireActiveAssignment(writer, 'photo', WALL_PHOTO);
        return refused;
      });

      expect(codes).toEqual([
        'entity-deleted',
        'assignment-mismatch',
        'assignment-mismatch',
        'entity-not-found',
      ]);
      expect(opened.client.inTransaction).toBe(false);
    });
  });

  it('leaves the Writer usable after a failed check, so a caller may go on in its transaction', () => {
    trashRow(context, 'floor', FLOOR_ID);

    const stored = inTransaction((writer) => {
      const refused = databaseErrorOf(() => requireActiveRoom(writer, ROOM_ID));
      expect(refused.detail).toMatchObject({ code: 'entity-deleted', entity: 'floor' });
      return insertEntity(writer, 'property', {
        id: OTHER_PROPERTY_ID,
        name: 'Gartenhaus',
        address: null,
        coverPhotoId: null,
      });
    });

    expect(contents().properties).toContainEqual(asStoredRow(stored));
    expect(opened.client.inTransaction).toBe(false);
  });
});
