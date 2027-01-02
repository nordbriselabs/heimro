import { eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  BUILDING_STAGES,
  type BuildingStage,
  type Photo,
  type PhotoInput,
  type PhotoPatch,
  type PhotoStage,
} from '../entities/photo';
import type { PropertyPatch } from '../entities/property';
import { changeLog } from '../schema/change-log';
import { photo, property } from '../schema/tables';
import { TIMESTAMP_LIMIT } from '../schema/timestamp-columns';
import type { EntityId } from '../sync';
import { openMigratedDatabase, type MigratedTestDatabase } from '../testing/migrated-database';
import {
  asStoredRow,
  databaseErrorOf,
  failChangeLogInserts,
  errorOf,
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
import { createPhotoRepository, type PhotoRepository } from './photo-repository';
import { createPropertyRepository } from './property-repository';
import { createRoomRepository } from './room-repository';
import { createWallRepository } from './wall-repository';

// Synthetic data only; no real photo or file. Every non-ASCII character is an escape. The chain:
// PROPERTY > FLOOR > ROOM (WALL, SECOND_WALL) and SECOND_ROOM (OTHER_WALL); OTHER_PROPERTY >
// FOREIGN_FLOOR > FOREIGN_ROOM (FOREIGN_WALL).
const PROPERTY_ID = '019a8f3c-5e2b-7d41-9c3a-000000000001';
const OTHER_PROPERTY_ID = '019a8f3c-5e2b-7d41-9c3a-000000000002';
const FLOOR_ID = '019a8f3c-5e2b-7d41-9c3a-000000000011';
const FOREIGN_FLOOR_ID = '019a8f3c-5e2b-7d41-9c3a-000000000012';
const ROOM_ID = '019a8f3c-5e2b-7d41-9c3a-000000000031';
const SECOND_ROOM_ID = '019a8f3c-5e2b-7d41-9c3a-000000000032';
const FOREIGN_ROOM_ID = '019a8f3c-5e2b-7d41-9c3a-000000000033';
const WALL_ID = '019a8f3c-5e2b-7d41-9c3a-000000000051';
const SECOND_WALL_ID = '019a8f3c-5e2b-7d41-9c3a-000000000052';
const OTHER_WALL_ID = '019a8f3c-5e2b-7d41-9c3a-000000000053';
const FOREIGN_WALL_ID = '019a8f3c-5e2b-7d41-9c3a-000000000054';
const PHOTO_A = '019a8f3c-5e2b-7d41-9c3a-0000000000a1';
const PHOTO_B = '019a8f3c-5e2b-7d41-9c3a-0000000000a2';
const PHOTO_C = '019a8f3c-5e2b-7d41-9c3a-0000000000a3';
const PHOTO_D = '019a8f3c-5e2b-7d41-9c3a-0000000000a4';
const PHOTO_E = '019a8f3c-5e2b-7d41-9c3a-0000000000a5';
const PHOTO_F = '019a8f3c-5e2b-7d41-9c3a-0000000000a6';
const PHOTO_G = '019a8f3c-5e2b-7d41-9c3a-0000000000a7';
const MISSING_ID = '019a8f3c-5e2b-7d41-9c3a-0000000000ff';

/** A moment in 2026, before the stepping clock's first reading. */
const TAKEN_AT = 1_790_000_000_000;

/** The parent IDs a photo copies; an untyped caller can pass anything for them. */
const PARENT_ID_FIELDS = ['propertyId', 'roomId', 'wallId'] as const;

/** The path the photo file service would write for `id` (ADR-0012, section 1). */
const filePathOf = (id: EntityId): string => `photo/${id}.jpg`;

describe('PhotoRepository', () => {
  let opened: MigratedTestDatabase;
  let clock: SteppingClock;
  let context: RepositoryContext;
  let photos: PhotoRepository;

  /** The photos and the log as stored; the seeded chain does not change. */
  const contents = () => ({
    photos: opened.database.select().from(photo).all(),
    changeLog: opened.database.select().from(changeLog).all(),
  });

  /** A photo of WALL with every required field; `input` changes or adds fields. */
  const wallPhoto = (id: EntityId, input: Partial<PhotoInput> = {}): PhotoInput => ({
    propertyId: PROPERTY_ID,
    roomId: ROOM_ID,
    wallId: WALL_ID,
    filePath: filePathOf(id),
    widthPx: 4032,
    heightPx: 3024,
    stage: 'shell',
    takenAt: TAKEN_AT,
    ...input,
  });

  /** Creates `wallPhoto(id, input)` and returns the stored Photo. */
  const addPhoto = (id: EntityId, input: Partial<PhotoInput> = {}): Photo =>
    valueOf(photos.create(id, wallPhoto(id, input)));

  /** Stores a photo with `stage` past the write helpers, as a newer app version could have. */
  const seedStoredStage = (
    id: EntityId,
    stage: string,
    wallId: EntityId | null = WALL_ID,
  ): void => {
    opened.client
      .prepare(
        `INSERT INTO photo (id, property_id, room_id, wall_id, file_path, width_px, height_px,
           stage, taken_at, note, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 4032, 3024, ?, ?, NULL, ?, ?)`,
      )
      .run(
        id,
        PROPERTY_ID,
        ROOM_ID,
        wallId,
        filePathOf(id),
        stage,
        TAKEN_AT,
        TEST_START,
        TEST_START,
      );
  };

  beforeEach(() => {
    opened = openMigratedDatabase();
    clock = steppingClock();
    context = { db: opened.database, clock, deviceId: opened.deviceId };
    photos = createPhotoRepository(context);
    const properties = createPropertyRepository(context);
    valueOf(properties.create(PROPERTY_ID, { name: 'Haus am See' }));
    valueOf(properties.create(OTHER_PROPERTY_ID, { name: 'Gartenhaus' }));
    const floors = createFloorRepository(context);
    valueOf(floors.create(FLOOR_ID, { propertyId: PROPERTY_ID, name: 'EG' }));
    valueOf(floors.create(FOREIGN_FLOOR_ID, { propertyId: OTHER_PROPERTY_ID, name: 'EG' }));
    const rooms = createRoomRepository(context);
    valueOf(rooms.create(ROOM_ID, { floorId: FLOOR_ID, name: 'K\u00fcche' }));
    valueOf(rooms.create(SECOND_ROOM_ID, { floorId: FLOOR_ID, name: 'Bad' }));
    valueOf(rooms.create(FOREIGN_ROOM_ID, { floorId: FOREIGN_FLOOR_ID, name: 'Werkstatt' }));
    const walls = createWallRepository(context);
    valueOf(walls.create(WALL_ID, { roomId: ROOM_ID, name: 'Nordwand' }));
    valueOf(walls.create(SECOND_WALL_ID, { roomId: ROOM_ID, name: 'Ostwand' }));
    valueOf(walls.create(OTHER_WALL_ID, { roomId: SECOND_ROOM_ID, name: 'S\u00fcdwand' }));
    valueOf(walls.create(FOREIGN_WALL_ID, { roomId: FOREIGN_ROOM_ID, name: 'Westwand' }));
  });

  afterEach(() => {
    if (opened.client.open) opened.client.close();
  });

  describe('create', () => {
    it('stores a wall photo as given, with one clock reading and its insert entry', () => {
      const before = contents();
      const readingsBefore = clock.readings.length;

      const stored = valueOf(
        photos.create(PHOTO_A, wallPhoto(PHOTO_A, { stage: 'before_plaster', note: ' Kabel ' })),
      );

      expect(clock.readings).toHaveLength(readingsBefore + 1);
      const writtenAt = clock.readings.at(-1);
      expect(stored).toEqual({
        id: PHOTO_A,
        propertyId: PROPERTY_ID,
        roomId: ROOM_ID,
        wallId: WALL_ID,
        filePath: filePathOf(PHOTO_A),
        widthPx: 4032,
        heightPx: 3024,
        stage: 'before_plaster',
        takenAt: TAKEN_AT,
        note: 'Kabel',
        createdAt: writtenAt,
        updatedAt: writtenAt,
        deletedAt: null,
      });
      expect(contents().photos).toEqual([asStoredRow(stored)]);
      expect(contents().changeLog).toHaveLength(before.changeLog.length + 1);
      expect(contents().changeLog.at(-1)).toMatchObject({
        entity: 'photo',
        entityId: PHOTO_A,
        op: 'insert',
        changedFields: null,
        changedAt: writtenAt,
        deviceId: opened.deviceId,
        syncedAt: null,
      });
    });

    it('stores a room photo and a property photo, the left-out fields as null', () => {
      const propertyLevel: PhotoInput = {
        propertyId: PROPERTY_ID,
        filePath: filePathOf(PHOTO_B),
        widthPx: 3024,
        heightPx: 4032,
        stage: 'finished',
        takenAt: TAKEN_AT,
      };

      const roomPhoto = valueOf(photos.create(PHOTO_A, wallPhoto(PHOTO_A, { wallId: null })));
      const propertyPhoto = valueOf(photos.create(PHOTO_B, propertyLevel));

      expect(roomPhoto).toMatchObject({ roomId: ROOM_ID, wallId: null, note: null });
      expect(propertyPhoto).toMatchObject({
        propertyId: PROPERTY_ID,
        roomId: null,
        wallId: null,
        note: null,
      });
      expect(contents().photos).toEqual([roomPhoto, propertyPhoto].map(asStoredRow));
    });

    it('stores several photos of one wall, each with its date, note and stage (spec F2)', () => {
      addPhoto(PHOTO_A, { stage: 'shell', takenAt: TAKEN_AT, note: 'Rohbau' });
      addPhoto(PHOTO_B, { stage: 'before_plaster', takenAt: TAKEN_AT + 1, note: null });
      addPhoto(PHOTO_C, { stage: 'finished', takenAt: TAKEN_AT + 2, note: 'Fertig' });

      expect(
        photos
          .listByWall(WALL_ID)
          .map(({ id, takenAt, note, stage }) => ({ id, takenAt, note, stage })),
      ).toEqual([
        { id: PHOTO_A, takenAt: TAKEN_AT, note: 'Rohbau', stage: 'shell' },
        { id: PHOTO_B, takenAt: TAKEN_AT + 1, note: null, stage: 'before_plaster' },
        { id: PHOTO_C, takenAt: TAKEN_AT + 2, note: 'Fertig', stage: 'finished' },
      ]);
    });

    it('stores a moment before 1970 and at the bounds of a Date', () => {
      addPhoto(PHOTO_A, { takenAt: -TIMESTAMP_LIMIT });
      addPhoto(PHOTO_B, { takenAt: TIMESTAMP_LIMIT });

      expect(photos.findById(PHOTO_A)?.takenAt).toBe(-TIMESTAMP_LIMIT);
      expect(photos.findById(PHOTO_B)?.takenAt).toBe(TIMESTAMP_LIMIT);
    });

    it('reports every invalid field before it reads anything, and writes nothing', () => {
      const before = contents();
      const readingsBefore = clock.readings.length;

      const result = photos.create(
        PHOTO_A,
        wallPhoto(PHOTO_A, { propertyId: '', wallId: MISSING_ID, widthPx: 0, takenAt: 1.5 }),
      );

      expect(result).toEqual({
        ok: false,
        error: {
          kind: 'validation',
          issues: [
            { field: 'propertyId', code: 'required' },
            { field: 'widthPx', code: 'outOfRange', min: 1, max: Number.MAX_SAFE_INTEGER },
            { field: 'takenAt', code: 'notInteger' },
          ],
        },
      });
      expect(contents()).toEqual(before);
      expect(clock.readings).toHaveLength(readingsBefore);
    });

    it.each([
      [
        'a missing wall',
        { wallId: MISSING_ID },
        { code: 'entity-not-found', entity: 'wall', id: MISSING_ID },
      ],
      [
        'a missing room',
        { roomId: MISSING_ID, wallId: null },
        { code: 'entity-not-found', entity: 'room', id: MISSING_ID },
      ],
      [
        'a missing property',
        { propertyId: MISSING_ID, roomId: null, wallId: null },
        { code: 'entity-not-found', entity: 'property', id: MISSING_ID },
      ],
      [
        'a wall of another room',
        { wallId: OTHER_WALL_ID },
        { code: 'assignment-mismatch', entity: 'photo', column: 'room_id' },
      ],
      [
        'a wall without its room',
        { roomId: null },
        { code: 'assignment-mismatch', entity: 'photo', column: 'room_id' },
      ],
      [
        'a room of another property',
        { roomId: FOREIGN_ROOM_ID, wallId: null },
        { code: 'assignment-mismatch', entity: 'photo', column: 'property_id' },
      ],
      [
        'a wall and room of another property',
        { propertyId: OTHER_PROPERTY_ID },
        { code: 'assignment-mismatch', entity: 'photo', column: 'property_id' },
      ],
    ] as const)('refuses %s and writes nothing', (_case, input, detail) => {
      const before = contents();

      const error = databaseErrorOf(() => addPhoto(PHOTO_A, input));

      expect(error.detail).toEqual(detail);
      expect(contents()).toEqual(before);
      expect(opened.client.inTransaction).toBe(false);
    });

    it.each([
      ['wall', WALL_ID],
      ['room', ROOM_ID],
      ['floor', FLOOR_ID],
      ['property', PROPERTY_ID],
    ] as const)(
      'refuses a wall photo below a %s in the trash, naming it, and writes nothing',
      (entity, id) => {
        trashRow(context, entity, id);
        const before = contents();

        const error = databaseErrorOf(() => addPhoto(PHOTO_A));

        expect(error.detail).toEqual({ code: 'entity-deleted', entity, id });
        expect(contents()).toEqual(before);
        expect(opened.client.inTransaction).toBe(false);
      },
    );

    it('refuses a file path that breaks the path rule (write helpers, #102), and writes nothing', () => {
      const before = contents();

      const error = rejectionOf(() => addPhoto(PHOTO_A, { filePath: '../home.db' }));

      expect(error).toMatchObject({
        code: 'invalidFilePath',
        entity: 'photo',
        column: 'file_path',
      });
      expect(contents()).toEqual(before);
      expect(opened.client.inTransaction).toBe(false);
    });

    // ADR-0062 §3: only setting the label of a material creates a label photo.
    it('refuses the stage label from an untyped caller and writes nothing', () => {
      const before = contents();

      const input = wallPhoto(PHOTO_A, { stage: 'label' as BuildingStage });
      const result = photos.create(PHOTO_A, input);

      expect(result).toMatchObject({
        ok: false,
        error: { issues: [{ field: 'stage', code: 'unknownValue' }] },
      });
      expect(contents()).toEqual(before);
    });

    it('refuses an unknown stage from an untyped caller as unknownEnumValue, and writes nothing', () => {
      const before = contents();

      const error = rejectionOf(() => addPhoto(PHOTO_A, { stage: 'rohbau' as BuildingStage }));

      expect(error).toMatchObject({ code: 'unknownEnumValue', entity: 'photo', column: 'stage' });
      expect(contents()).toEqual(before);
    });

    it('turns a retry with the same id into entity-exists, so the photo is stored once', () => {
      addPhoto(PHOTO_A);
      const before = contents();

      const error = databaseErrorOf(() => addPhoto(PHOTO_A));

      expect(error.detail).toEqual({ code: 'entity-exists', entity: 'photo', id: PHOTO_A });
      expect(contents()).toEqual(before);
    });

    it.each([
      ['an empty id', '', 'invalidId', 'id'],
      ['a UUID v4', '0b7f2c1e-4d3a-4f6b-9c2d-8e1f0a3b5c7d', 'invalidId', 'id'],
      ['a SQL object', sql`1`, 'wrongValueType', 'id'],
      ['null', null, 'missingField', null],
      ['undefined', undefined, 'missingField', null],
    ])(
      'refuses %s as id with %s: nothing written, no open transaction',
      (_case, id, code, column) => {
        const before = contents();

        const error = rejectionOf(() => photos.create(id as EntityId, wallPhoto(PHOTO_A)));

        expect(error).toMatchObject({ code, entity: 'photo', column });
        expect(contents()).toEqual(before);
        expect(opened.client.inTransaction).toBe(false);
      },
    );

    it.each(
      PARENT_ID_FIELDS.flatMap((field) =>
        NON_STRING_IDS.map(([idCase, id]) => [field, idCase, id] as const),
      ),
    )('refuses a %s that is %s with a TypeError before it reads anything', (field, _idCase, id) => {
      const before = contents();
      const readingsBefore = clock.readings.length;

      expect(() => photos.create(PHOTO_A, wallPhoto(PHOTO_A, { [field]: id }))).toThrow(TypeError);

      expect(contents()).toEqual(before);
      expect(clock.readings).toHaveLength(readingsBefore);
    });

    it.each([
      [
        'propertyId',
        { detail: { code: 'assignment-mismatch', entity: 'photo', column: 'property_id' } },
      ],
      ['roomId', { detail: { code: 'assignment-mismatch', entity: 'photo', column: 'room_id' } }],
      ['wallId', { code: 'invalidId', entity: 'wall', column: 'id' }],
    ] as const)(
      'refuses a String object as %s in the chain check, before it reaches SQL',
      (field, expected) => {
        const before = contents();
        // The ID the chain stores, so only its type is wrong.
        const stored = { propertyId: PROPERTY_ID, roomId: ROOM_ID, wallId: WALL_ID };
        const stringObject = new String(stored[field]);

        const error = errorOf(
          () => photos.create(PHOTO_A, wallPhoto(PHOTO_A, { [field]: stringObject })),
          Error,
        );

        expect(error).toMatchObject(expected);
        expect(contents()).toEqual(before);
        expect(opened.client.inTransaction).toBe(false);
      },
    );

    it('leaves neither the row nor its entry when writing the entry fails', () => {
      const before = contents();
      failChangeLogInserts(opened.client);

      const error = databaseErrorOf(() => addPhoto(PHOTO_A));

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
    it('returns the active photo as stored, with its types', () => {
      const stored = addPhoto(PHOTO_A, { note: 'Leitungen' });

      const found = photos.findById(PHOTO_A);

      expect(found).toEqual(stored);
      expect(typeof found?.takenAt).toBe('number');
      expect(found?.stage).toBe('shell');
    });

    it('returns null for a missing id and for a photo in the trash', () => {
      addPhoto(PHOTO_A);
      trashRow(context, 'photo', PHOTO_A);

      expect(photos.findById(MISSING_ID)).toBeNull();
      expect(photos.findById(PHOTO_A)).toBeNull();
    });

    it('throws read-failed if the driver throws', () => {
      opened.client.close();

      const error = databaseErrorOf(() => photos.findById(PHOTO_A));

      expect(error.detail).toEqual({ code: 'read-failed', entity: 'photo' });
    });

    it('throws unknown-enum-value, not read-failed, for a stored stage it does not know', () => {
      seedStoredStage(PHOTO_A, 'rohbau');

      const error = databaseErrorOf(() => photos.findById(PHOTO_A));

      expect(error.detail).toEqual({
        code: 'unknown-enum-value',
        table: 'photo',
        id: PHOTO_A,
        column: 'stage',
      });
    });

    it.each(NON_STRING_IDS)('refuses %s as invalidId before any SQL', (_case, id) => {
      // With the connection closed, any query would be read-failed.
      opened.client.close();

      const error = rejectionOf(() => photos.findById(id as EntityId));

      expect(error).toMatchObject({ code: 'invalidId', entity: 'photo', column: 'id' });
    });
  });

  describe('listByProperty, listByRoom and listByWall', () => {
    /** Each list, the column it filters by, and the parent it lists a photo of WALL under. */
    const LISTS = [
      ['listByProperty', 'property_id', PROPERTY_ID, (id: EntityId) => photos.listByProperty(id)],
      ['listByRoom', 'room_id', ROOM_ID, (id: EntityId) => photos.listByRoom(id)],
      ['listByWall', 'wall_id', WALL_ID, (id: EntityId) => photos.listByWall(id)],
    ] as const;

    const idsOf = (list: readonly Photo[]): EntityId[] => list.map(({ id }) => id);

    /** One photo at every level of both properties, taken in the order of their IDs. */
    const addPhotosAtEveryLevel = (): void => {
      const atProperty = { roomId: null, wallId: null };
      addPhoto(PHOTO_A, { ...atProperty, takenAt: TAKEN_AT });
      addPhoto(PHOTO_B, { wallId: null, takenAt: TAKEN_AT + 1 });
      addPhoto(PHOTO_C, { takenAt: TAKEN_AT + 2 });
      addPhoto(PHOTO_D, { wallId: SECOND_WALL_ID, takenAt: TAKEN_AT + 3 });
      addPhoto(PHOTO_E, { roomId: SECOND_ROOM_ID, wallId: null, takenAt: TAKEN_AT + 4 });
      addPhoto(PHOTO_F, { roomId: SECOND_ROOM_ID, wallId: OTHER_WALL_ID, takenAt: TAKEN_AT + 5 });
      addPhoto(PHOTO_G, {
        propertyId: OTHER_PROPERTY_ID,
        roomId: FOREIGN_ROOM_ID,
        wallId: FOREIGN_WALL_ID,
        takenAt: TAKEN_AT + 6,
      });
    };

    it('list every active photo under the parent, at every level below it', () => {
      addPhotosAtEveryLevel();

      expect(idsOf(photos.listByProperty(PROPERTY_ID))).toEqual([
        PHOTO_A,
        PHOTO_B,
        PHOTO_C,
        PHOTO_D,
        PHOTO_E,
        PHOTO_F,
      ]);
      expect(idsOf(photos.listByProperty(OTHER_PROPERTY_ID))).toEqual([PHOTO_G]);
      expect(idsOf(photos.listByRoom(ROOM_ID))).toEqual([PHOTO_B, PHOTO_C, PHOTO_D]);
      expect(idsOf(photos.listByRoom(SECOND_ROOM_ID))).toEqual([PHOTO_E, PHOTO_F]);
      expect(idsOf(photos.listByWall(WALL_ID))).toEqual([PHOTO_C]);
      expect(idsOf(photos.listByWall(SECOND_WALL_ID))).toEqual([PHOTO_D]);
    });

    it.each(LISTS)('%s returns the photos as stored', (_name, _column, parentId, list) => {
      const stored = addPhoto(PHOTO_A, { note: 'Leitungen' });

      expect(list(parentId)).toEqual([stored]);
    });

    it('leave the trash out', () => {
      addPhoto(PHOTO_A);
      addPhoto(PHOTO_B);
      trashRow(context, 'photo', PHOTO_A);

      expect(idsOf(photos.listByProperty(PROPERTY_ID))).toEqual([PHOTO_B]);
      expect(idsOf(photos.listByRoom(ROOM_ID))).toEqual([PHOTO_B]);
      expect(idsOf(photos.listByWall(WALL_ID))).toEqual([PHOTO_B]);
    });

    it.each(LISTS)(
      '%s orders by taken_at first, a moment before 1970 first of all',
      (_name, _column, parentId, list) => {
        addPhoto(PHOTO_A, { takenAt: TAKEN_AT + 300 });
        addPhoto(PHOTO_B, { takenAt: -5 });
        addPhoto(PHOTO_C, { takenAt: TAKEN_AT });

        expect(idsOf(list(parentId))).toEqual([PHOTO_B, PHOTO_C, PHOTO_A]);
      },
    );

    it.each(LISTS)(
      '%s orders photos taken at the same moment by created_at',
      (_name, _column, parentId, list) => {
        // Created in the opposite order of their IDs, so the order can only come from created_at.
        addPhoto(PHOTO_B);
        addPhoto(PHOTO_A);

        expect(idsOf(list(parentId))).toEqual([PHOTO_B, PHOTO_A]);
      },
    );

    it.each(LISTS)(
      '%s orders photos taken and created at the same moment by id',
      (_name, _column, parentId, list) => {
        const sameTime = new Date(TEST_START);
        photos = createPhotoRepository({ ...context, clock: { now: () => sameTime } });
        addPhoto(PHOTO_B);
        addPhoto(PHOTO_A);

        expect(idsOf(list(parentId))).toEqual([PHOTO_A, PHOTO_B]);
      },
    );

    it.each(LISTS)(
      '%s is empty for a parent without photos and for a missing one',
      (_name, _column, parentId, list) => {
        addPhoto(PHOTO_A, {
          propertyId: OTHER_PROPERTY_ID,
          roomId: FOREIGN_ROOM_ID,
          wallId: FOREIGN_WALL_ID,
        });

        expect(list(parentId)).toEqual([]);
        expect(list(MISSING_ID)).toEqual([]);
      },
    );

    it.each(LISTS)(
      '%s throws read-failed if the driver throws',
      (_name, _column, parentId, list) => {
        opened.client.close();

        const error = databaseErrorOf(() => list(parentId));

        expect(error.detail).toEqual({ code: 'read-failed', entity: 'photo' });
      },
    );

    it.each(LISTS)(
      '%s throws unknown-enum-value, not read-failed, for a stored stage it does not know',
      (_name, _column, parentId, list) => {
        addPhoto(PHOTO_A);
        seedStoredStage(PHOTO_B, 'rohbau');

        const error = databaseErrorOf(() => list(parentId));

        expect(error.detail).toEqual({
          code: 'unknown-enum-value',
          table: 'photo',
          id: PHOTO_B,
          column: 'stage',
        });
      },
    );

    // ADR-0062 §4. A label photo has no wall; the one on WALL could only come from foreign data.
    it.each(LISTS)('%s leaves out label photos', (_name, _column, parentId, list) => {
      addPhoto(PHOTO_A);
      seedStoredStage(PHOTO_B, 'label');
      seedStoredStage(PHOTO_C, 'label', null);

      expect(idsOf(list(parentId))).toEqual([PHOTO_A]);
    });

    const NON_STRING_CASES = LISTS.flatMap(([name, column, , list]) =>
      NON_STRING_IDS.map(([idCase, id]) => [name, idCase, column, list, id] as const),
    );

    it.each(NON_STRING_CASES)(
      '%s refuses %s as invalidId naming its column, before any SQL',
      (_name, _idCase, column, list, id) => {
        opened.client.close();

        const error = rejectionOf(() => list(id as EntityId));

        expect(error).toMatchObject({ code: 'invalidId', entity: 'photo', column });
      },
    );
  });

  describe('update', () => {
    let created: Photo;

    beforeEach(() => {
      created = addPhoto(PHOTO_A, { note: 'Rohbau' });
    });

    it('changes stage, takenAt and note, and logs the changed columns', () => {
      const updated = valueOf(
        photos.update(PHOTO_A, { stage: 'finished', takenAt: TAKEN_AT - 1, note: ' Fertig ' }),
      );

      const writtenAt = clock.readings.at(-1);
      expect(updated).toEqual({
        ...created,
        stage: 'finished',
        takenAt: TAKEN_AT - 1,
        note: 'Fertig',
        updatedAt: writtenAt,
      });
      expect(contents().photos).toEqual([asStoredRow(updated)]);
      expect(contents().changeLog.at(-1)).toMatchObject({
        entity: 'photo',
        entityId: PHOTO_A,
        op: 'update',
        changedFields: '["note","stage","taken_at"]',
        changedAt: writtenAt,
      });
    });

    it('keeps a left-out field and clears the note with null', () => {
      const updated = valueOf(photos.update(PHOTO_A, { note: null }));

      expect(updated).toMatchObject({ stage: 'shell', takenAt: TAKEN_AT, note: null });
      expect(contents().changeLog.at(-1)?.changedFields).toBe('["note"]');
    });

    it('writes nothing for a patch that changes no value', () => {
      const before = contents();

      expect(valueOf(photos.update(PHOTO_A, { stage: 'shell', note: ' Rohbau' }))).toEqual(created);
      expect(valueOf(photos.update(PHOTO_A, {}))).toEqual(created);
      expect(contents()).toEqual(before);
    });

    it('changes only the allowed fields when a patch also names parents or the file', () => {
      const patch = {
        stage: 'finished',
        propertyId: OTHER_PROPERTY_ID,
        roomId: SECOND_ROOM_ID,
        wallId: OTHER_WALL_ID,
        filePath: filePathOf(PHOTO_B),
        widthPx: 1,
        heightPx: 1,
      } as PhotoPatch;

      const updated = valueOf(photos.update(PHOTO_A, patch));

      expect(updated).toEqual({ ...created, stage: 'finished', updatedAt: clock.readings.at(-1) });
      expect(contents().changeLog.at(-1)?.changedFields).toBe('["stage"]');
    });

    it('reports every invalid field and writes nothing', () => {
      const before = contents();

      const result = photos.update(PHOTO_A, {
        stage: null,
        takenAt: TIMESTAMP_LIMIT + 1,
        note: 'a'.repeat(5_001),
      } as unknown as PhotoPatch);

      expect(result).toEqual({
        ok: false,
        error: {
          kind: 'validation',
          issues: [
            { field: 'stage', code: 'required' },
            { field: 'takenAt', code: 'outOfRange', min: -TIMESTAMP_LIMIT, max: TIMESTAMP_LIMIT },
            { field: 'note', code: 'tooLong', max: 5_000, actual: 5_001 },
          ],
        },
      });
      expect(contents()).toEqual(before);
    });

    it.each([
      ['entity-not-found', MISSING_ID],
      ['entity-deleted', PHOTO_A],
    ])('throws %s and writes nothing', (code, id) => {
      trashRow(context, 'photo', PHOTO_A);
      const before = contents();

      const error = databaseErrorOf(() => photos.update(id, { note: 'Neu' }));

      expect(error.detail).toEqual({ code, entity: 'photo', id });
      expect(contents()).toEqual(before);
    });

    it('changes a photo below a wall in the trash: an update checks only the row itself', () => {
      trashRow(context, 'wall', WALL_ID);

      expect(valueOf(photos.update(PHOTO_A, { note: 'Neu' }))).toMatchObject({ note: 'Neu' });
    });

    it('throws unknown-enum-value for a stored stage it does not know, even if the patch sets a known one, and writes nothing', () => {
      seedStoredStage(PHOTO_B, 'rohbau');
      const before = contents();

      const error = databaseErrorOf(() =>
        photos.update(PHOTO_B, { stage: 'finished', note: 'Neu' }),
      );

      expect(error.detail).toEqual({
        code: 'unknown-enum-value',
        table: 'photo',
        id: PHOTO_B,
        column: 'stage',
      });
      expect(contents()).toEqual(before);
      expect(opened.client.inTransaction).toBe(false);
    });

    // ADR-0062 §3: a label never becomes a wall photo, nor the other way round.
    it('refuses to make a wall photo a label photo and writes nothing', () => {
      const before = contents();

      expect(photos.update(PHOTO_A, { stage: 'label', note: 'Neu' })).toEqual({
        ok: false,
        error: {
          kind: 'validation',
          issues: [
            {
              field: 'stage',
              code: 'unknownValue',
              allowed: ['shell', 'before_plaster', 'finished'],
            },
          ],
        },
      });
      expect(contents()).toEqual(before);
      expect(opened.client.inTransaction).toBe(false);
    });

    it.each(BUILDING_STAGES)(
      'refuses to make a label photo one of stage %s and writes nothing',
      (stage) => {
        seedStoredStage(PHOTO_B, 'label', null);
        const before = contents();

        expect(photos.update(PHOTO_B, { stage, takenAt: TAKEN_AT + 1 })).toEqual({
          ok: false,
          error: {
            kind: 'validation',
            issues: [{ field: 'stage', code: 'unknownValue', allowed: ['label'] }],
          },
        });
        expect(contents()).toEqual(before);
      },
    );

    it('changes the moment of a label photo, which keeps its stage', () => {
      seedStoredStage(PHOTO_B, 'label', null);

      expect(
        valueOf(photos.update(PHOTO_B, { stage: 'label', takenAt: TAKEN_AT + 1 })),
      ).toMatchObject({ stage: 'label', takenAt: TAKEN_AT + 1 });
      expect(valueOf(photos.update(PHOTO_B, { takenAt: TAKEN_AT }))).toMatchObject({
        stage: 'label',
        takenAt: TAKEN_AT,
      });
    });

    it('refuses an unknown stage from an untyped caller as unknownEnumValue, and writes nothing', () => {
      const before = contents();

      const error = rejectionOf(() => photos.update(PHOTO_A, { stage: 'rohbau' as PhotoStage }));

      expect(error).toMatchObject({ code: 'unknownEnumValue', entity: 'photo', column: 'stage' });
      expect(contents()).toEqual(before);
      expect(opened.client.inTransaction).toBe(false);
    });

    it('leaves the row as it was when writing the entry fails', () => {
      const before = contents();
      failChangeLogInserts(opened.client);

      const error = databaseErrorOf(() => photos.update(PHOTO_A, { note: 'Neu' }));

      expect(error.detail).toMatchObject({ code: 'write-failed', entity: 'change_log' });
      expect(contents()).toEqual(before);
      expect(opened.client.inTransaction).toBe(false);
    });

    it.each(NON_STRING_IDS)('refuses %s as invalidId and writes nothing', (_case, id) => {
      const before = contents();

      const error = rejectionOf(() => photos.update(id as EntityId, { note: 'Neu' }));

      expect(error).toMatchObject({ code: 'invalidId', entity: 'photo', column: 'id' });
      expect(contents()).toEqual(before);
    });
  });

  describe('setCoverPhoto', () => {
    /** The properties, photos and the log as stored. */
    const stored = () => ({
      ...contents(),
      properties: opened.database.select().from(property).all(),
    });

    const storedProperty = (id: EntityId) =>
      opened.database.select().from(property).where(eq(property.id, id)).all()[0];

    /** The `change_log` entries written after `before`. */
    const entriesSince = (before: ReturnType<typeof stored>) =>
      stored().changeLog.slice(before.changeLog.length);

    /** `run` throws, leaves everything as it was and no transaction open. */
    const expectNothingWritten = (run: () => unknown, check: (error: Error) => void): void => {
      const before = stored();
      check(errorOf(run, Error));
      expect(stored()).toEqual(before);
      expect(opened.client.inTransaction).toBe(false);
    };

    beforeEach(() => {
      addPhoto(PHOTO_A);
    });

    it('sets a wall photo as the cover with one update entry for the property, not the photo', () => {
      const before = stored();

      const updated = photos.setCoverPhoto(PROPERTY_ID, PHOTO_A);

      const writtenAt = clock.readings.at(-1);
      expect(asStoredRow(updated)).toEqual({
        ...storedProperty(PROPERTY_ID),
        coverPhotoId: PHOTO_A,
      });
      expect(updated).toMatchObject({
        id: PROPERTY_ID,
        coverPhotoId: PHOTO_A,
        updatedAt: writtenAt,
      });
      expect(stored().photos).toEqual(before.photos);
      expect(entriesSince(before)).toEqual([
        expect.objectContaining({
          entity: 'property',
          entityId: PROPERTY_ID,
          op: 'update',
          changedFields: '["cover_photo_id"]',
          changedAt: writtenAt,
        }),
      ]);
    });

    it('sets a room photo and a property photo as the cover', () => {
      addPhoto(PHOTO_B, { wallId: null });
      addPhoto(PHOTO_C, { roomId: null, wallId: null });

      expect(photos.setCoverPhoto(PROPERTY_ID, PHOTO_B).coverPhotoId).toBe(PHOTO_B);
      expect(photos.setCoverPhoto(PROPERTY_ID, PHOTO_C).coverPhotoId).toBe(PHOTO_C);
      expect(storedProperty(PROPERTY_ID)?.coverPhotoId).toBe(PHOTO_C);
    });

    it('replaces the cover with another photo in one update entry', () => {
      addPhoto(PHOTO_B);
      photos.setCoverPhoto(PROPERTY_ID, PHOTO_A);
      const before = stored();

      const updated = photos.setCoverPhoto(PROPERTY_ID, PHOTO_B);

      expect(updated.coverPhotoId).toBe(PHOTO_B);
      expect(entriesSince(before)).toEqual([
        expect.objectContaining({ entity: 'property', changedFields: '["cover_photo_id"]' }),
      ]);
    });

    it('clears the cover with null in exactly one update entry', () => {
      photos.setCoverPhoto(PROPERTY_ID, PHOTO_A);
      const before = stored();

      const cleared = photos.setCoverPhoto(PROPERTY_ID, null);

      expect(cleared).toMatchObject({ coverPhotoId: null, updatedAt: clock.readings.at(-1) });
      expect(storedProperty(PROPERTY_ID)?.coverPhotoId).toBeNull();
      expect(stored().photos).toEqual(before.photos);
      expect(entriesSince(before)).toEqual([
        expect.objectContaining({
          entity: 'property',
          entityId: PROPERTY_ID,
          op: 'update',
          changedFields: '["cover_photo_id"]',
        }),
      ]);
    });

    it('writes nothing when the cover already has the value, set or cleared', () => {
      const beforeClear = stored();
      expect(asStoredRow(photos.setCoverPhoto(PROPERTY_ID, null))).toEqual(
        storedProperty(PROPERTY_ID),
      );
      expect(stored()).toEqual(beforeClear);

      const set = photos.setCoverPhoto(PROPERTY_ID, PHOTO_A);
      const beforeAgain = stored();

      expect(photos.setCoverPhoto(PROPERTY_ID, PHOTO_A)).toEqual(set);
      expect(stored()).toEqual(beforeAgain);
    });

    it('does not check the stored stage of the photo, which it neither writes nor returns', () => {
      seedStoredStage(PHOTO_B, 'rohbau');

      expect(photos.setCoverPhoto(PROPERTY_ID, PHOTO_B).coverPhotoId).toBe(PHOTO_B);
    });

    it.each([
      [
        'a photo of another property',
        (): EntityId => {
          addPhoto(PHOTO_B, {
            propertyId: OTHER_PROPERTY_ID,
            roomId: FOREIGN_ROOM_ID,
            wallId: FOREIGN_WALL_ID,
          });
          return PHOTO_B;
        },
        { code: 'assignment-mismatch', entity: 'property', column: 'cover_photo_id' },
      ],
      [
        'a label photo (ADR-0062 §4)',
        (): EntityId => {
          seedStoredStage(PHOTO_B, 'label', null);
          return PHOTO_B;
        },
        { code: 'assignment-mismatch', entity: 'property', column: 'cover_photo_id' },
      ],
      [
        'a missing photo',
        (): EntityId => MISSING_ID,
        { code: 'entity-not-found', entity: 'photo', id: MISSING_ID },
      ],
      [
        'a photo in the trash',
        (): EntityId => {
          trashRow(context, 'photo', PHOTO_A);
          return PHOTO_A;
        },
        { code: 'entity-deleted', entity: 'photo', id: PHOTO_A },
      ],
    ] as const)('refuses %s and writes nothing', (_case, photoId, detail) => {
      const id = photoId();

      expectNothingWritten(
        () => photos.setCoverPhoto(PROPERTY_ID, id),
        (error) => expect(error).toMatchObject({ detail }),
      );
    });

    it.each([
      ['wall', WALL_ID],
      ['room', ROOM_ID],
      ['floor', FLOOR_ID],
    ] as const)('refuses a photo below a %s in the trash, naming it', (entity, id) => {
      trashRow(context, entity, id);

      expectNothingWritten(
        () => photos.setCoverPhoto(PROPERTY_ID, PHOTO_A),
        (error) => expect(error).toMatchObject({ detail: { code: 'entity-deleted', entity, id } }),
      );
    });

    it('refuses a photo whose stored chain is inconsistent, naming the photo', () => {
      // A room of another property, stored past the write helpers as a faulty version could have.
      opened.client
        .prepare('UPDATE photo SET room_id = ?, wall_id = NULL WHERE id = ?')
        .run(FOREIGN_ROOM_ID, PHOTO_A);

      expectNothingWritten(
        () => photos.setCoverPhoto(PROPERTY_ID, PHOTO_A),
        (error) =>
          expect(error).toMatchObject({
            detail: { code: 'assignment-mismatch', entity: 'photo', column: 'property_id' },
          }),
      );
    });

    it.each([
      ['setting', PHOTO_A],
      ['clearing', null],
    ] as const)(
      'refuses %s the cover of a property in the trash, before the photo',
      (_case, id) => {
        trashRow(context, 'property', PROPERTY_ID);

        expectNothingWritten(
          () => photos.setCoverPhoto(PROPERTY_ID, id),
          (error) =>
            expect(error).toMatchObject({
              detail: { code: 'entity-deleted', entity: 'property', id: PROPERTY_ID },
            }),
        );
      },
    );

    it('checks the property before the photo: a missing property wins over a missing photo', () => {
      expectNothingWritten(
        () => photos.setCoverPhoto(MISSING_ID, MISSING_ID),
        (error) =>
          expect(error).toMatchObject({
            detail: { code: 'entity-not-found', entity: 'property', id: MISSING_ID },
          }),
      );
    });

    it('refuses undefined from an untyped caller as invalidId instead of clearing the cover', () => {
      photos.setCoverPhoto(PROPERTY_ID, PHOTO_A);

      expectNothingWritten(
        () => photos.setCoverPhoto(PROPERTY_ID, undefined as unknown as EntityId),
        (error) =>
          expect(error).toMatchObject({ code: 'invalidId', entity: 'photo', column: 'id' }),
      );
      expect(storedProperty(PROPERTY_ID)?.coverPhotoId).toBe(PHOTO_A);
    });

    it.each(NON_STRING_IDS)('refuses %s as either ID with invalidId', (_case, id) => {
      expectNothingWritten(
        () => photos.setCoverPhoto(id as EntityId, PHOTO_A),
        (error) =>
          expect(error).toMatchObject({ code: 'invalidId', entity: 'property', column: 'id' }),
      );
      expectNothingWritten(
        () => photos.setCoverPhoto(PROPERTY_ID, id as EntityId),
        (error) =>
          expect(error).toMatchObject({ code: 'invalidId', entity: 'photo', column: 'id' }),
      );
    });

    it('leaves the property as it was when writing the entry fails', () => {
      failChangeLogInserts(opened.client);

      expectNothingWritten(
        () => photos.setCoverPhoto(PROPERTY_ID, PHOTO_A),
        (error) =>
          expect(error).toMatchObject({ detail: { code: 'write-failed', entity: 'change_log' } }),
      );
    });

    it('cannot be bypassed: the property update drops a coverPhotoId of a valid photo', () => {
      const before = stored();
      const patch = { coverPhotoId: PHOTO_A } as PropertyPatch;

      const updated = valueOf(createPropertyRepository(context).update(PROPERTY_ID, patch));

      expect(updated.coverPhotoId).toBeNull();
      expect(stored()).toEqual(before);
    });
  });
});
