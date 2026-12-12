/**
 * `WallRepository.findLastUsed` (#307): the Wall of the newest active Photo by `created_at` whose
 * chain is active (founder decision Q3 (a) on #204), on real SQLite and on `openExpoLikeDatabase`,
 * which keeps statements active as expo-sqlite does (#127).
 */
import { eq } from 'drizzle-orm';
import { randomFillSync } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setUpConnection } from '../database/connection';
import type { PhotoInput } from '../entities/photo';
import { runMigrations } from '../migrations/runner';
import { photo } from '../schema/tables';
import { ensureDeviceId } from '../store/device-id';
import type { EntityId, SyncedEntity } from '../sync';
import { openExpoLikeDatabase, vacuumIntoError } from '../testing/expo-like-database';
import { openMigratedDatabase, type MigratedTestDatabase } from '../testing/migrated-database';
import {
  databaseErrorOf,
  steppingClock,
  TEST_START,
  trashRow,
  valueOf,
} from '../testing/repository-test-kit';
import { createUuidV7Generator } from '../uuid';
import type { RepositoryContext } from './context';
import { createFloorRepository } from './floor-repository';
import { createPhotoRepository } from './photo-repository';
import { createPropertyRepository } from './property-repository';
import { createRoomRepository } from './room-repository';
import { createWallRepository, type WallRepository } from './wall-repository';

// Synthetic data only; no real photo or file. Two chains, so a row in the trash in one of them
// leaves the other to decide: PROPERTY > FLOOR > ROOM (WALL, SECOND_WALL) and
// OTHER_PROPERTY > OTHER_FLOOR > OTHER_ROOM (OTHER_WALL).
const PROPERTY_ID = '019a8f3c-5e2b-7d41-9c3a-000000000001';
const OTHER_PROPERTY_ID = '019a8f3c-5e2b-7d41-9c3a-000000000002';
const FLOOR_ID = '019a8f3c-5e2b-7d41-9c3a-000000000011';
const OTHER_FLOOR_ID = '019a8f3c-5e2b-7d41-9c3a-000000000012';
const ROOM_ID = '019a8f3c-5e2b-7d41-9c3a-000000000031';
const OTHER_ROOM_ID = '019a8f3c-5e2b-7d41-9c3a-000000000032';
const WALL_ID = '019a8f3c-5e2b-7d41-9c3a-000000000051';
const SECOND_WALL_ID = '019a8f3c-5e2b-7d41-9c3a-000000000052';
const OTHER_WALL_ID = '019a8f3c-5e2b-7d41-9c3a-000000000053';
const PHOTO_A = '019a8f3c-5e2b-7d41-9c3a-0000000000a1';
const PHOTO_B = '019a8f3c-5e2b-7d41-9c3a-0000000000a2';
const PHOTO_C = '019a8f3c-5e2b-7d41-9c3a-0000000000a3';

/** A moment in 2026, before the stepping clock's first reading. */
const TAKEN_AT = 1_790_000_000_000;

/** A Wall and the Room and Property its photos copy. */
interface WallChain {
  readonly propertyId: EntityId;
  readonly roomId: EntityId;
  readonly wallId: EntityId;
}

const FIRST_CHAIN: WallChain = { propertyId: PROPERTY_ID, roomId: ROOM_ID, wallId: WALL_ID };
const SECOND_WALL_CHAIN: WallChain = { ...FIRST_CHAIN, wallId: SECOND_WALL_ID };
const OTHER_CHAIN: WallChain = {
  propertyId: OTHER_PROPERTY_ID,
  roomId: OTHER_ROOM_ID,
  wallId: OTHER_WALL_ID,
};

/** A photo of the given parents with every required field; `takenAt` as given. */
const photoInput = (
  id: EntityId,
  parents: Pick<PhotoInput, 'propertyId' | 'roomId' | 'wallId'>,
  takenAt = TAKEN_AT,
): PhotoInput => ({
  ...parents,
  filePath: `photo/${id}.jpg`,
  widthPx: 4032,
  heightPx: 3024,
  stage: 'shell',
  takenAt,
});

/** Creates both chains through the repositories of `context`. */
function seedChains(context: RepositoryContext): void {
  const properties = createPropertyRepository(context);
  valueOf(properties.create(PROPERTY_ID, { name: 'Haus am See' }));
  valueOf(properties.create(OTHER_PROPERTY_ID, { name: 'Gartenhaus' }));
  const floors = createFloorRepository(context);
  valueOf(floors.create(FLOOR_ID, { propertyId: PROPERTY_ID, name: 'EG' }));
  valueOf(floors.create(OTHER_FLOOR_ID, { propertyId: OTHER_PROPERTY_ID, name: 'EG' }));
  const rooms = createRoomRepository(context);
  valueOf(rooms.create(ROOM_ID, { floorId: FLOOR_ID, name: 'Küche' }));
  valueOf(rooms.create(OTHER_ROOM_ID, { floorId: OTHER_FLOOR_ID, name: 'Werkstatt' }));
  const walls = createWallRepository(context);
  valueOf(walls.create(WALL_ID, { roomId: ROOM_ID, name: 'Nordwand' }));
  valueOf(walls.create(SECOND_WALL_ID, { roomId: ROOM_ID, name: 'Ostwand' }));
  valueOf(walls.create(OTHER_WALL_ID, { roomId: OTHER_ROOM_ID, name: 'Westwand' }));
}

describe('WallRepository.findLastUsed', () => {
  let opened: MigratedTestDatabase;
  let context: RepositoryContext;
  let walls: WallRepository;

  /** Stores a wall photo of `chain` at the next clock reading, so later calls are newer. */
  const addWallPhoto = (id: EntityId, chain: WallChain, takenAt = TAKEN_AT): void => {
    valueOf(createPhotoRepository(context).create(id, photoInput(id, chain, takenAt)));
  };

  /** The `created_at` stored for the photo `id`. */
  const createdAtOf = (id: EntityId): number | undefined =>
    opened.database
      .select({ createdAt: photo.createdAt })
      .from(photo)
      .where(eq(photo.id, id))
      .all()[0]?.createdAt;

  beforeEach(() => {
    opened = openMigratedDatabase();
    context = { db: opened.database, clock: steppingClock(), deviceId: opened.deviceId };
    walls = createWallRepository(context);
    seedChains(context);
  });

  afterEach(() => {
    if (opened.client.open) opened.client.close();
  });

  it('returns null without any photo, even with active walls', () => {
    expect(walls.findLastUsed()).toBeNull();
  });

  it('returns the wall of the newest stored photo, by created_at and not taken_at', () => {
    // The newest stored photo was taken first, as a gallery import would be.
    addWallPhoto(PHOTO_A, FIRST_CHAIN, TAKEN_AT + 2_000);
    addWallPhoto(PHOTO_B, OTHER_CHAIN, TAKEN_AT + 1_000);
    addWallPhoto(PHOTO_C, SECOND_WALL_CHAIN, TAKEN_AT);

    expect(walls.findLastUsed()).toEqual(walls.findById(SECOND_WALL_ID));
  });

  it('returns the wall as findById does, every field and no trash group marker', () => {
    addWallPhoto(PHOTO_A, OTHER_CHAIN);

    const found = walls.findLastUsed();

    expect(found).not.toBeNull();
    expect(found).toEqual(walls.findById(OTHER_WALL_ID));
    expect(found).not.toHaveProperty('trashGroupId');
  });

  it('skips a photo in the trash; the next newest decides', () => {
    addWallPhoto(PHOTO_A, FIRST_CHAIN);
    addWallPhoto(PHOTO_B, OTHER_CHAIN);
    trashRow(context, 'photo', PHOTO_B);

    expect(walls.findLastUsed()?.id).toBe(WALL_ID);
  });

  it('returns null when the only photo is in the trash', () => {
    addWallPhoto(PHOTO_A, FIRST_CHAIN);
    trashRow(context, 'photo', PHOTO_A);

    expect(walls.findLastUsed()).toBeNull();
  });

  it.each<readonly [SyncedEntity, EntityId]>([
    ['wall', OTHER_WALL_ID],
    ['room', OTHER_ROOM_ID],
    ['floor', OTHER_FLOOR_ID],
    ['property', OTHER_PROPERTY_ID],
  ])('skips an active photo whose %s is in the trash', (entity, id) => {
    addWallPhoto(PHOTO_A, FIRST_CHAIN);
    addWallPhoto(PHOTO_B, OTHER_CHAIN);
    // Only that row: no cascade yet (#55), so the photo below it stays active.
    trashRow(context, entity, id);

    expect(walls.findLastUsed()?.id).toBe(WALL_ID);
  });

  it('returns null when every photo is below a row in the trash', () => {
    addWallPhoto(PHOTO_A, OTHER_CHAIN);
    trashRow(context, 'property', OTHER_PROPERTY_ID);

    expect(walls.findLastUsed()).toBeNull();
  });

  it('does not count newer photos of a Property or a Room', () => {
    addWallPhoto(PHOTO_A, FIRST_CHAIN);
    const photos = createPhotoRepository(context);
    valueOf(
      photos.create(
        PHOTO_B,
        photoInput(PHOTO_B, { propertyId: OTHER_PROPERTY_ID, roomId: OTHER_ROOM_ID, wallId: null }),
      ),
    );
    valueOf(
      photos.create(
        PHOTO_C,
        photoInput(PHOTO_C, { propertyId: OTHER_PROPERTY_ID, roomId: null, wallId: null }),
      ),
    );

    expect(walls.findLastUsed()?.id).toBe(WALL_ID);
  });

  it('returns null when there are only photos of a Property or a Room', () => {
    valueOf(
      createPhotoRepository(context).create(
        PHOTO_A,
        photoInput(PHOTO_A, { propertyId: PROPERTY_ID, roomId: ROOM_ID, wallId: null }),
      ),
    );

    expect(walls.findLastUsed()).toBeNull();
  });

  describe('with equal created_at', () => {
    /** Stores the photo `id` with the given `created_at`, as one clock reading for both. */
    const addPhotoAt = (id: EntityId, chain: WallChain, createdAt: number): void => {
      const fixedContext = { ...context, clock: { now: () => new Date(createdAt) } };
      valueOf(createPhotoRepository(fixedContext).create(id, photoInput(id, chain)));
    };

    const SAME_TIME = TEST_START + 60_000;

    it('picks the photo with the higher ID when it was stored first', () => {
      addPhotoAt(PHOTO_B, OTHER_CHAIN, SAME_TIME);
      addPhotoAt(PHOTO_A, FIRST_CHAIN, SAME_TIME);

      expect(walls.findLastUsed()?.id).toBe(OTHER_WALL_ID);
    });

    it('picks the photo with the higher ID when it was stored last', () => {
      addPhotoAt(PHOTO_A, FIRST_CHAIN, SAME_TIME);
      addPhotoAt(PHOTO_B, OTHER_CHAIN, SAME_TIME);

      expect(walls.findLastUsed()?.id).toBe(OTHER_WALL_ID);
    });

    it('still lets a newer created_at win over a higher ID', () => {
      addPhotoAt(PHOTO_B, OTHER_CHAIN, SAME_TIME);
      addPhotoAt(PHOTO_A, FIRST_CHAIN, SAME_TIME + 1);

      expect(createdAtOf(PHOTO_A)).toBe(SAME_TIME + 1);
      expect(createdAtOf(PHOTO_B)).toBe(SAME_TIME);
      expect(walls.findLastUsed()?.id).toBe(WALL_ID);
    });
  });

  it('writes nothing', () => {
    addWallPhoto(PHOTO_A, FIRST_CHAIN);
    const before = opened.client.prepare('SELECT count(*) AS n FROM change_log').get();

    walls.findLastUsed();

    expect(opened.client.prepare('SELECT count(*) AS n FROM change_log').get()).toEqual(before);
  });

  it('throws read-failed naming the wall if the driver throws', () => {
    opened.client.close();

    const error = databaseErrorOf(() => walls.findLastUsed());

    expect(error.detail).toEqual({ code: 'read-failed', entity: 'wall' });
  });
});

describe('WallRepository.findLastUsed on the expo-sqlite stand-in (#127)', () => {
  let directory: string;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'home-core-last-used-wall-'));
  });

  afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  it('finds the wall and leaves no statement active', () => {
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
      seedChains(context);
      const photos = createPhotoRepository(context);
      valueOf(photos.create(PHOTO_A, photoInput(PHOTO_A, FIRST_CHAIN)));
      valueOf(photos.create(PHOTO_B, photoInput(PHOTO_B, OTHER_CHAIN)));

      expect(createWallRepository(context).findLastUsed()?.id).toBe(OTHER_WALL_ID);
      expect(opened.activeStatements()).toBe(0);
      expect(vacuumIntoError(opened.db, join(directory, 'probe.db'))).toBeNull();
    } finally {
      opened.close();
    }
  });
});
