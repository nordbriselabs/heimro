/**
 * `PhotoRepository.listWallSummariesByRoom` (#141): per Wall of a Room the number of its active
 * Photos and the newest of them, in one query. On real SQLite and on `openExpoLikeDatabase`, which
 * keeps statements active as expo-sqlite does (#127). Synthetic data only; no real photo or file.
 */
import { randomFillSync } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setUpConnection } from '../database/connection';
import type { Photo, PhotoInput } from '../entities/photo';
import { runMigrations } from '../migrations/runner';
import { ensureDeviceId } from '../store/device-id';
import type { EntityId } from '../sync';
import { openExpoLikeDatabase, vacuumIntoError } from '../testing/expo-like-database';
import { openMigratedDatabase, type MigratedTestDatabase } from '../testing/migrated-database';
import {
  databaseErrorOf,
  NON_STRING_IDS,
  rejectionOf,
  steppingClock,
  TEST_START,
  trashRow,
  valueOf,
} from '../testing/repository-test-kit';
import { createUuidV7Generator } from '../uuid';
import type { RepositoryContext } from './context';
import { createFloorRepository } from './floor-repository';
import { createPhotoRepository, type PhotoRepository } from './photo-repository';
import { createPropertyRepository } from './property-repository';
import { createRoomRepository } from './room-repository';
import { createWallRepository } from './wall-repository';

// PROPERTY > FLOOR > ROOM (WALL, SECOND_WALL, EMPTY_WALL) and SECOND_ROOM (OTHER_WALL).
const PROPERTY_ID = '019a8f3c-5e2b-7d41-9c3a-000000000001';
const FLOOR_ID = '019a8f3c-5e2b-7d41-9c3a-000000000011';
const ROOM_ID = '019a8f3c-5e2b-7d41-9c3a-000000000031';
const SECOND_ROOM_ID = '019a8f3c-5e2b-7d41-9c3a-000000000032';
const WALL_ID = '019a8f3c-5e2b-7d41-9c3a-000000000051';
const SECOND_WALL_ID = '019a8f3c-5e2b-7d41-9c3a-000000000052';
const EMPTY_WALL_ID = '019a8f3c-5e2b-7d41-9c3a-000000000053';
const OTHER_WALL_ID = '019a8f3c-5e2b-7d41-9c3a-000000000054';
const PHOTO_A = '019a8f3c-5e2b-7d41-9c3a-0000000000a1';
const PHOTO_B = '019a8f3c-5e2b-7d41-9c3a-0000000000a2';
const PHOTO_C = '019a8f3c-5e2b-7d41-9c3a-0000000000a3';
const PHOTO_D = '019a8f3c-5e2b-7d41-9c3a-0000000000a4';
const PHOTO_E = '019a8f3c-5e2b-7d41-9c3a-0000000000a5';
const MISSING_ID = '019a8f3c-5e2b-7d41-9c3a-0000000000ff';

/** A moment in 2026, before the stepping clock's first reading. */
const TAKEN_AT = 1_790_000_000_000;

/** A photo of WALL with every required field; `input` changes or adds fields. */
const wallPhoto = (id: EntityId, input: Partial<PhotoInput> = {}): PhotoInput => ({
  propertyId: PROPERTY_ID,
  roomId: ROOM_ID,
  wallId: WALL_ID,
  filePath: `photo/${id}.jpg`,
  widthPx: 4032,
  heightPx: 3024,
  stage: 'shell',
  takenAt: TAKEN_AT,
  ...input,
});

/** Creates the chain through the repositories of `context`. */
function seedChain(context: RepositoryContext): void {
  valueOf(createPropertyRepository(context).create(PROPERTY_ID, { name: 'Haus am See' }));
  const floors = createFloorRepository(context);
  valueOf(floors.create(FLOOR_ID, { propertyId: PROPERTY_ID, name: 'EG' }));
  const rooms = createRoomRepository(context);
  valueOf(rooms.create(ROOM_ID, { floorId: FLOOR_ID, name: 'Küche' }));
  valueOf(rooms.create(SECOND_ROOM_ID, { floorId: FLOOR_ID, name: 'Bad' }));
  const walls = createWallRepository(context);
  valueOf(walls.create(WALL_ID, { roomId: ROOM_ID, name: 'Nordwand' }));
  valueOf(walls.create(SECOND_WALL_ID, { roomId: ROOM_ID, name: 'Ostwand' }));
  valueOf(walls.create(EMPTY_WALL_ID, { roomId: ROOM_ID, name: 'Westwand' }));
  valueOf(walls.create(OTHER_WALL_ID, { roomId: SECOND_ROOM_ID, name: 'Südwand' }));
}

describe('PhotoRepository.listWallSummariesByRoom', () => {
  let opened: MigratedTestDatabase;
  let context: RepositoryContext;
  let photos: PhotoRepository;

  const addPhoto = (id: EntityId, input: Partial<PhotoInput> = {}): Photo =>
    valueOf(photos.create(id, wallPhoto(id, input)));

  /** The summaries as `[wallId, photoCount, newest photo's ID]`, for short expectations. */
  const shortSummaries = (roomId: EntityId) =>
    photos
      .listWallSummariesByRoom(roomId)
      .map(({ wallId, photoCount, newestPhoto }) => [wallId, photoCount, newestPhoto.id]);

  beforeEach(() => {
    opened = openMigratedDatabase();
    context = { db: opened.database, clock: steppingClock(), deviceId: opened.deviceId };
    photos = createPhotoRepository(context);
    seedChain(context);
  });

  afterEach(() => {
    if (opened.client.open) opened.client.close();
  });

  it('is empty for a room without photos and for a missing room', () => {
    expect(photos.listWallSummariesByRoom(ROOM_ID)).toEqual([]);
    expect(photos.listWallSummariesByRoom(MISSING_ID)).toEqual([]);
  });

  it('counts the photos of each wall of the room and leaves out walls without photos', () => {
    addPhoto(PHOTO_A, { takenAt: TAKEN_AT });
    addPhoto(PHOTO_B, { takenAt: TAKEN_AT + 1 });
    addPhoto(PHOTO_C, { wallId: SECOND_WALL_ID });

    expect(shortSummaries(ROOM_ID)).toEqual([
      [WALL_ID, 2, PHOTO_B],
      [SECOND_WALL_ID, 1, PHOTO_C],
    ]);
  });

  it('returns the newest photo as findById does, every field and no trash group marker', () => {
    addPhoto(PHOTO_A, { note: 'Leitungen', stage: 'before_plaster' });

    const [summary] = photos.listWallSummariesByRoom(ROOM_ID);

    expect(summary).toEqual({
      wallId: WALL_ID,
      photoCount: 1,
      newestPhoto: photos.findById(PHOTO_A),
    });
    expect(summary?.newestPhoto).not.toHaveProperty('trashGroupId');
    expect(summary?.newestPhoto).not.toHaveProperty('photoCount');
  });

  it("does not count the room's own photos, nor the photos of another room", () => {
    addPhoto(PHOTO_A, { wallId: null });
    addPhoto(PHOTO_B, { roomId: SECOND_ROOM_ID, wallId: OTHER_WALL_ID });
    addPhoto(PHOTO_C, { roomId: null, wallId: null });

    expect(photos.listWallSummariesByRoom(ROOM_ID)).toEqual([]);
    expect(shortSummaries(SECOND_ROOM_ID)).toEqual([[OTHER_WALL_ID, 1, PHOTO_B]]);
  });

  it('leaves photos in the trash out of the count and the preview', () => {
    addPhoto(PHOTO_A, { takenAt: TAKEN_AT });
    addPhoto(PHOTO_B, { takenAt: TAKEN_AT + 1 });
    addPhoto(PHOTO_C, { wallId: SECOND_WALL_ID });
    trashRow(context, 'photo', PHOTO_B);
    trashRow(context, 'photo', PHOTO_C);

    expect(shortSummaries(ROOM_ID)).toEqual([[WALL_ID, 1, PHOTO_A]]);
  });

  it('takes the newest by taken_at, not by the order they were stored', () => {
    addPhoto(PHOTO_A, { takenAt: TAKEN_AT + 300 });
    addPhoto(PHOTO_B, { takenAt: -5 });
    addPhoto(PHOTO_C, { takenAt: TAKEN_AT });

    expect(shortSummaries(ROOM_ID)).toEqual([[WALL_ID, 3, PHOTO_A]]);
  });

  it('takes the one stored last among photos taken at the same moment', () => {
    // Created in the opposite order of their IDs, so the choice can only come from created_at.
    addPhoto(PHOTO_B);
    addPhoto(PHOTO_A);

    expect(shortSummaries(ROOM_ID)).toEqual([[WALL_ID, 2, PHOTO_A]]);
  });

  it('takes the higher ID among photos taken and stored at the same moment', () => {
    const sameTime = new Date(TEST_START);
    photos = createPhotoRepository({ ...context, clock: { now: () => sameTime } });
    addPhoto(PHOTO_B);
    addPhoto(PHOTO_A);

    expect(shortSummaries(ROOM_ID)).toEqual([[WALL_ID, 2, PHOTO_B]]);
  });

  it('returns the walls ordered by their ID, whatever order their photos have', () => {
    addPhoto(PHOTO_D, { wallId: SECOND_WALL_ID, takenAt: TAKEN_AT });
    addPhoto(PHOTO_E, { wallId: WALL_ID, takenAt: TAKEN_AT + 1 });

    expect(shortSummaries(ROOM_ID)).toEqual([
      [WALL_ID, 1, PHOTO_E],
      [SECOND_WALL_ID, 1, PHOTO_D],
    ]);
  });

  // ADR-0062 §4. A label photo never has a wall; one that has could only come from foreign data.
  it('never counts a label photo nor takes it as the newest', () => {
    addPhoto(PHOTO_A, { takenAt: TAKEN_AT });
    addPhoto(PHOTO_B, { takenAt: TAKEN_AT + 1 });
    addPhoto(PHOTO_C, { wallId: SECOND_WALL_ID });
    addPhoto(PHOTO_D, { wallId: null });
    opened.client
      .prepare("UPDATE photo SET stage = 'label' WHERE id IN (?, ?, ?)")
      .run(PHOTO_B, PHOTO_C, PHOTO_D);

    expect(shortSummaries(ROOM_ID)).toEqual([[WALL_ID, 1, PHOTO_A]]);
  });

  it('throws unknown-enum-value, not read-failed, for a newest photo with a stage it does not know', () => {
    addPhoto(PHOTO_A);
    opened.client
      .prepare(
        `INSERT INTO photo (id, property_id, room_id, wall_id, file_path, width_px, height_px,
           stage, taken_at, note, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 4032, 3024, 'rohbau', ?, NULL, ?, ?)`,
      )
      .run(
        PHOTO_B,
        PROPERTY_ID,
        ROOM_ID,
        WALL_ID,
        'photo/b.jpg',
        TAKEN_AT + 1,
        TEST_START,
        TEST_START,
      );

    const error = databaseErrorOf(() => photos.listWallSummariesByRoom(ROOM_ID));

    expect(error.detail).toEqual({
      code: 'unknown-enum-value',
      table: 'photo',
      id: PHOTO_B,
      column: 'stage',
    });
  });

  it('throws read-failed if the driver throws', () => {
    opened.client.close();

    const error = databaseErrorOf(() => photos.listWallSummariesByRoom(ROOM_ID));

    expect(error.detail).toEqual({ code: 'read-failed', entity: 'photo' });
  });

  it.each(NON_STRING_IDS)('refuses %s as invalidId naming room_id, before any SQL', (_case, id) => {
    opened.client.close();

    const error = rejectionOf(() => photos.listWallSummariesByRoom(id as EntityId));

    expect(error).toMatchObject({ code: 'invalidId', entity: 'photo', column: 'room_id' });
  });
});

describe('PhotoRepository.listWallSummariesByRoom on the expo-sqlite stand-in (#127)', () => {
  let directory: string;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'home-core-wall-summaries-'));
  });

  afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  it('reads the summaries and leaves no statement active', () => {
    const opened = openExpoLikeDatabase(join(directory, 'home.db'));
    try {
      setUpConnection(opened.db);
      const clock = steppingClock();
      const { database } = runMigrations(opened.db, {
        clock,
        copyBeforeMigrating: { kind: 'none' },
      });
      if (database === null) throw new Error('the bundled migrations did not run to the end');
      const deviceId = ensureDeviceId(
        database,
        createUuidV7Generator({ clock, randomValues: (bytes) => randomFillSync(bytes) }),
      );
      const context: RepositoryContext = { db: database, clock, deviceId };
      seedChain(context);
      const photos = createPhotoRepository(context);
      valueOf(photos.create(PHOTO_A, wallPhoto(PHOTO_A)));
      valueOf(photos.create(PHOTO_B, wallPhoto(PHOTO_B, { takenAt: TAKEN_AT + 1 })));

      const summaries = photos.listWallSummariesByRoom(ROOM_ID);

      expect(summaries.map(({ wallId, photoCount }) => [wallId, photoCount])).toEqual([
        [WALL_ID, 2],
      ]);
      expect(summaries[0]?.newestPhoto.id).toBe(PHOTO_B);
      expect(opened.activeStatements()).toBe(0);
      expect(vacuumIntoError(opened.db, join(directory, 'probe.db'))).toBeNull();
    } finally {
      opened.close();
    }
  });
});
