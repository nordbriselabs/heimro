import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { EntityId, SyncedEntity } from '../sync';
import { openMigratedDatabase, type MigratedTestDatabase } from '../testing/migrated-database';
import { steppingClock, valueOf } from '../testing/repository-test-kit';
import { quoted } from '../testing/upgrade-fixtures';
import type { RepositoryContext } from './context';
import { createFloorRepository } from './floor-repository';
import { createPhotoRepository } from './photo-repository';
import { createPropertyRepository } from './property-repository';
import { createRoomRepository } from './room-repository';
import { createWallRepository } from './wall-repository';

// ADR-0026: an active row's trash group marker is ignored by every rule and never reaches an
// entity. A stale one – left by a newer app version or an odd backup – must not show up in what
// the five repositories return. Synthetic data only.
const PROPERTY_ID = '019a8f3c-5e2b-7d41-9c3a-000000000001';
const FLOOR_ID = '019a8f3c-5e2b-7d41-9c3a-000000000011';
const ROOM_ID = '019a8f3c-5e2b-7d41-9c3a-000000000031';
const WALL_ID = '019a8f3c-5e2b-7d41-9c3a-000000000051';
const PHOTO_ID = '019a8f3c-5e2b-7d41-9c3a-0000000000a1';

/** A marker no write helper would store on an active row. */
const STALE_MARKER = 'synthetic-stale-group';

/** One repository's reads of the seeded row: by ID and in the list of its parent. */
interface MarkerCase {
  readonly table: SyncedEntity;
  readonly id: EntityId;
  readonly read: (context: RepositoryContext) => {
    readonly found: object | null;
    readonly listed: readonly object[];
  };
}

const CASES: readonly MarkerCase[] = [
  {
    table: 'property',
    id: PROPERTY_ID,
    read: (context) => {
      const properties = createPropertyRepository(context);
      return { found: properties.findById(PROPERTY_ID), listed: properties.list() };
    },
  },
  {
    table: 'floor',
    id: FLOOR_ID,
    read: (context) => {
      const floors = createFloorRepository(context);
      return { found: floors.findById(FLOOR_ID), listed: floors.listByProperty(PROPERTY_ID) };
    },
  },
  {
    table: 'room',
    id: ROOM_ID,
    read: (context) => {
      const rooms = createRoomRepository(context);
      return { found: rooms.findById(ROOM_ID), listed: rooms.listByFloor(FLOOR_ID) };
    },
  },
  {
    table: 'wall',
    id: WALL_ID,
    read: (context) => {
      const walls = createWallRepository(context);
      return { found: walls.findById(WALL_ID), listed: walls.listByRoom(ROOM_ID) };
    },
  },
  {
    table: 'photo',
    id: PHOTO_ID,
    read: (context) => {
      const photos = createPhotoRepository(context);
      return { found: photos.findById(PHOTO_ID), listed: photos.listByWall(WALL_ID) };
    },
  },
];

describe('a stale trash group marker on an active row', () => {
  let opened: MigratedTestDatabase;
  let context: RepositoryContext;

  beforeEach(() => {
    opened = openMigratedDatabase();
    context = { db: opened.database, clock: steppingClock(), deviceId: opened.deviceId };
    valueOf(createPropertyRepository(context).create(PROPERTY_ID, { name: 'Haus am See' }));
    valueOf(
      createFloorRepository(context).create(FLOOR_ID, { propertyId: PROPERTY_ID, name: 'EG' }),
    );
    valueOf(createRoomRepository(context).create(ROOM_ID, { floorId: FLOOR_ID, name: 'Bad' }));
    valueOf(createWallRepository(context).create(WALL_ID, { roomId: ROOM_ID, name: 'Nordwand' }));
    valueOf(
      createPhotoRepository(context).create(PHOTO_ID, {
        propertyId: PROPERTY_ID,
        roomId: ROOM_ID,
        wallId: WALL_ID,
        filePath: `photo/${PHOTO_ID}.jpg`,
        widthPx: 4032,
        heightPx: 3024,
        stage: 'shell',
        takenAt: 1_790_000_000_000,
      }),
    );
  });

  afterEach(() => {
    opened.client.close();
  });

  it.each(CASES)('stays out of what the $table repository returns', ({ table, id, read }) => {
    const before = read(context);
    const stored = opened.client
      .prepare(`UPDATE ${quoted(table)} SET trash_group_id = ? WHERE id = ? AND deleted_at IS NULL`)
      .run(STALE_MARKER, id);
    expect(stored.changes).toBe(1);

    const { found, listed } = read(context);

    expect(found).toEqual(before.found);
    expect(found).not.toBeNull();
    expect(found).not.toHaveProperty('trashGroupId');
    expect(listed).toEqual(before.listed);
    expect(listed).toHaveLength(1);
    expect(listed[0]).not.toHaveProperty('trashGroupId');
  });
});
