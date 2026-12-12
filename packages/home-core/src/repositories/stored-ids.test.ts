/**
 * `invalidId` guards new rows only (ADR-0007). A row stored with another ID before the check
 * existed, or brought back by a restore, stays readable and writable through every repository,
 * and new rows can be stored below it.
 */
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { changeLog } from '../schema/change-log';
import { openMigratedDatabase, type MigratedTestDatabase } from '../testing/migrated-database';
import { steppingClock, TEST_START, valueOf } from '../testing/repository-test-kit';
import type { RepositoryContext } from './context';
import { createFloorRepository, type FloorRepository } from './floor-repository';
import { createPhotoRepository, type PhotoRepository } from './photo-repository';
import { createPropertyRepository, type PropertyRepository } from './property-repository';
import { createRoomRepository, type RoomRepository } from './room-repository';
import { createWallRepository, type WallRepository } from './wall-repository';

// Synthetic data only. Stored IDs that are no lowercase UUID v7: a v4 UUID, an uppercase v7, free
// text and a v1 UUID.
const STORED_PROPERTY_ID = '0b7f2c1e-4d3a-4f6b-9c2d-8e1f0a3b5c7d';
const STORED_FLOOR_ID = '019A8F3C-5E2B-7D41-9C3A-000000000011';
const STORED_ROOM_ID = 'synthetic-room-1';
const STORED_WALL_ID = '6f1c2a3e-1d2b-11ee-8c90-000000000051';
/** A v4 UUID, as `expo-crypto`'s `randomUUID()` would give it. */
const STORED_PHOTO_ID = '7c3e9a1b-2d4f-4e6a-8b0c-1d2e3f4a5b6c';
// New rows, created by the repositories with lowercase UUID v7s.
const NEW_FLOOR_ID = '019a8f3c-5e2b-7d41-9c3a-000000000012';
const NEW_ROOM_ID = '019a8f3c-5e2b-7d41-9c3a-000000000032';
const NEW_WALL_ID = '019a8f3c-5e2b-7d41-9c3a-000000000051';
const NEW_WALL_PHOTO_ID = '019a8f3c-5e2b-7d41-9c3a-0000000000a1';
const NEW_PROPERTY_PHOTO_ID = '019a8f3c-5e2b-7d41-9c3a-0000000000a2';

describe('rows stored with an ID that is no lowercase UUID v7', () => {
  let opened: MigratedTestDatabase;
  let context: RepositoryContext;
  let properties: PropertyRepository;
  let floors: FloorRepository;
  let rooms: RoomRepository;
  let walls: WallRepository;
  let photos: PhotoRepository;

  beforeEach(() => {
    opened = openMigratedDatabase();
    context = { db: opened.database, clock: steppingClock(), deviceId: opened.deviceId };
    properties = createPropertyRepository(context);
    floors = createFloorRepository(context);
    rooms = createRoomRepository(context);
    walls = createWallRepository(context);
    photos = createPhotoRepository(context);
    // Seeded with plain SQL, past the write helpers' ID check.
    opened.client.exec(`
      INSERT INTO property (id, name, created_at, updated_at)
        VALUES ('${STORED_PROPERTY_ID}', 'Haus am See', ${TEST_START}, ${TEST_START});
      INSERT INTO floor (id, property_id, name, sort_order, created_at, updated_at)
        VALUES ('${STORED_FLOOR_ID}', '${STORED_PROPERTY_ID}', 'Erdgeschoss', 0, ${TEST_START}, ${TEST_START});
      INSERT INTO room (id, floor_id, name, sort_order, created_at, updated_at)
        VALUES ('${STORED_ROOM_ID}', '${STORED_FLOOR_ID}', 'Küche', 0, ${TEST_START}, ${TEST_START});
      INSERT INTO wall (id, room_id, name, width_cm, height_cm, created_at, updated_at)
        VALUES ('${STORED_WALL_ID}', '${STORED_ROOM_ID}', 'Südwand', 420, NULL, ${TEST_START}, ${TEST_START});
    `);
  });

  afterEach(() => {
    if (opened.client.open) opened.client.close();
  });

  it('finds, lists and updates the stored property', () => {
    expect(properties.findById(STORED_PROPERTY_ID)).toMatchObject({ name: 'Haus am See' });
    expect(properties.list().map((row) => row.id)).toEqual([STORED_PROPERTY_ID]);

    const updated = valueOf(properties.update(STORED_PROPERTY_ID, { name: 'Haus am Fluss' }));

    expect(updated).toMatchObject({ id: STORED_PROPERTY_ID, name: 'Haus am Fluss' });
  });

  it('stores a new floor below the stored property and reorders its floors', () => {
    const added = valueOf(
      floors.create(NEW_FLOOR_ID, { propertyId: STORED_PROPERTY_ID, name: 'Keller' }),
    );

    const reordered = floors.reorder(STORED_PROPERTY_ID, [NEW_FLOOR_ID, STORED_FLOOR_ID]);

    expect(added).toMatchObject({ propertyId: STORED_PROPERTY_ID, sortOrder: 1 });
    expect(reordered.map((row) => [row.id, row.sortOrder])).toEqual([
      [NEW_FLOOR_ID, 0],
      [STORED_FLOOR_ID, 1],
    ]);
    expect(valueOf(floors.update(STORED_FLOOR_ID, { name: 'EG' }))).toMatchObject({ name: 'EG' });
  });

  it('stores a new room on the stored floor and reorders its rooms', () => {
    const added = valueOf(rooms.create(NEW_ROOM_ID, { floorId: STORED_FLOOR_ID, name: 'Bad' }));

    const reordered = rooms.reorder(STORED_FLOOR_ID, [NEW_ROOM_ID, STORED_ROOM_ID]);

    expect(added).toMatchObject({ floorId: STORED_FLOOR_ID, sortOrder: 1 });
    expect(reordered.map((row) => [row.id, row.sortOrder])).toEqual([
      [NEW_ROOM_ID, 0],
      [STORED_ROOM_ID, 1],
    ]);
    expect(rooms.findById(STORED_ROOM_ID)).toMatchObject({ sortOrder: 1 });
  });

  it('stores a new wall in the stored room and updates the stored room', () => {
    const added = valueOf(walls.create(NEW_WALL_ID, { roomId: STORED_ROOM_ID, name: 'Nordwand' }));

    expect(added).toMatchObject({ roomId: STORED_ROOM_ID });
    // The stored wall is older, so it lists first.
    expect(walls.listByRoom(STORED_ROOM_ID).map((row) => row.id)).toEqual([
      STORED_WALL_ID,
      NEW_WALL_ID,
    ]);
    expect(valueOf(rooms.update(STORED_ROOM_ID, { notes: 'Fliesen' }))).toMatchObject({
      id: STORED_ROOM_ID,
      notes: 'Fliesen',
    });
  });

  it('finds and updates the stored wall', () => {
    expect(walls.findById(STORED_WALL_ID)).toMatchObject({
      roomId: STORED_ROOM_ID,
      name: 'Südwand',
      widthCm: 420,
      heightCm: null,
    });

    const updated = valueOf(walls.update(STORED_WALL_ID, { name: 'Fensterwand', heightCm: 250 }));

    expect(updated).toMatchObject({ id: STORED_WALL_ID, name: 'Fensterwand', heightCm: 250 });
    expect(walls.findById(STORED_WALL_ID)).toEqual(updated);
  });

  it('stores new photos below the stored wall, room and property, and finds and lists them', () => {
    const photoOf = (id: string) => ({
      propertyId: STORED_PROPERTY_ID,
      filePath: `photo/${id}.jpg`,
      widthPx: 4032,
      heightPx: 3024,
      stage: 'shell' as const,
      takenAt: TEST_START,
    });

    const onWall = valueOf(
      photos.create(NEW_WALL_PHOTO_ID, {
        ...photoOf(NEW_WALL_PHOTO_ID),
        roomId: STORED_ROOM_ID,
        wallId: STORED_WALL_ID,
      }),
    );
    const onProperty = valueOf(
      photos.create(NEW_PROPERTY_PHOTO_ID, photoOf(NEW_PROPERTY_PHOTO_ID)),
    );

    expect(onWall).toMatchObject({
      propertyId: STORED_PROPERTY_ID,
      roomId: STORED_ROOM_ID,
      wallId: STORED_WALL_ID,
    });
    expect(photos.findById(NEW_WALL_PHOTO_ID)).toEqual(onWall);
    expect(photos.listByWall(STORED_WALL_ID)).toEqual([onWall]);
    expect(photos.listByRoom(STORED_ROOM_ID)).toEqual([onWall]);
    expect(photos.listByProperty(STORED_PROPERTY_ID)).toEqual([onWall, onProperty]);
  });

  it('finds, lists and updates a stored photo with a v4 ID, logging the stored ID', () => {
    // Seeded with plain SQL, past the write helpers' ID check.
    opened.client
      .prepare(
        `INSERT INTO photo (id, property_id, room_id, wall_id, file_path, width_px, height_px,
           stage, taken_at, note, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 4032, 3024, 'finished', ?, NULL, ?, ?)`,
      )
      .run(
        STORED_PHOTO_ID,
        STORED_PROPERTY_ID,
        STORED_ROOM_ID,
        STORED_WALL_ID,
        `photo/${STORED_PHOTO_ID}.jpg`,
        TEST_START,
        TEST_START,
        TEST_START,
      );

    const stored = photos.findById(STORED_PHOTO_ID);

    expect(stored).toMatchObject({ id: STORED_PHOTO_ID, stage: 'finished', note: null });
    expect(photos.listByProperty(STORED_PROPERTY_ID)).toEqual([stored]);
    expect(photos.listByRoom(STORED_ROOM_ID)).toEqual([stored]);
    expect(photos.listByWall(STORED_WALL_ID)).toEqual([stored]);

    const updated = valueOf(photos.update(STORED_PHOTO_ID, { note: 'Fliesenspiegel' }));

    expect(updated).toMatchObject({ id: STORED_PHOTO_ID, note: 'Fliesenspiegel' });
    expect(photos.findById(STORED_PHOTO_ID)).toEqual(updated);
    expect(
      opened.database
        .select({ entityId: changeLog.entityId, op: changeLog.op })
        .from(changeLog)
        .where(eq(changeLog.entity, 'photo'))
        .all(),
    ).toEqual([{ entityId: STORED_PHOTO_ID, op: 'update' }]);
  });

  it('sets and clears a stored photo with a v4 ID as the cover of the stored property', () => {
    // Seeded with plain SQL, past the write helpers' ID check; a property-level photo.
    opened.client
      .prepare(
        `INSERT INTO photo (id, property_id, room_id, wall_id, file_path, width_px, height_px,
           stage, taken_at, note, created_at, updated_at)
         VALUES (?, ?, NULL, NULL, ?, 4032, 3024, 'finished', ?, NULL, ?, ?)`,
      )
      .run(
        STORED_PHOTO_ID,
        STORED_PROPERTY_ID,
        `photo/${STORED_PHOTO_ID}.jpg`,
        TEST_START,
        TEST_START,
        TEST_START,
      );

    const set = photos.setCoverPhoto(STORED_PROPERTY_ID, STORED_PHOTO_ID);

    expect(set).toMatchObject({ id: STORED_PROPERTY_ID, coverPhotoId: STORED_PHOTO_ID });
    expect(properties.findById(STORED_PROPERTY_ID)).toEqual(set);

    const cleared = photos.setCoverPhoto(STORED_PROPERTY_ID, null);

    expect(cleared).toMatchObject({ id: STORED_PROPERTY_ID, coverPhotoId: null });
    expect(
      opened.database
        .select({ entityId: changeLog.entityId, changedFields: changeLog.changedFields })
        .from(changeLog)
        .where(eq(changeLog.entity, 'property'))
        .all(),
    ).toEqual([
      { entityId: STORED_PROPERTY_ID, changedFields: '["cover_photo_id"]' },
      { entityId: STORED_PROPERTY_ID, changedFields: '["cover_photo_id"]' },
    ]);
  });
});
