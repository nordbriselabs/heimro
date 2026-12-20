/**
 * The cascade and the restore (#1) on `openExpoLikeDatabase`, which keeps statements active as
 * expo-sqlite does (#127): each commits and leaves no statement active. Synthetic data only.
 */
import { randomFillSync } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setUpConnection } from '../database/connection';
import { runMigrations } from '../migrations/runner';
import { ensureDeviceId } from '../store/device-id';
import { openExpoLikeDatabase, type ExpoLikeDatabase } from '../testing/expo-like-database';
import { steppingClock } from '../testing/repository-test-kit';
import {
  annotationRow,
  floorRow,
  insertRow,
  measurementRow,
  photoRow,
  propertyRow,
  roomRow,
  setColumn,
  storedRow,
  wallRow,
} from '../testing/trash-seed';
import { createUuidV7Generator } from '../uuid';
import { createPhotoRepository, type PhotoRepository } from './photo-repository';
import { createTrashRepository, type TrashRepository } from './trash-repository';
import { createWallRepository, type WallRepository } from './wall-repository';

const PROPERTY = '019a8f3c-5e2b-7d41-9c3a-0000000000a1';
const FLOOR = '019a8f3c-5e2b-7d41-9c3a-0000000000a2';
const ROOM = '019a8f3c-5e2b-7d41-9c3a-0000000000a3';
const WALL = '019a8f3c-5e2b-7d41-9c3a-0000000000a4';
const PHOTO = '019a8f3c-5e2b-7d41-9c3a-0000000000a5';
const LONE_PHOTO = '019a8f3c-5e2b-7d41-9c3a-0000000000b5';
const ANNOTATION = '019a8f3c-5e2b-7d41-9c3a-0000000000a6';
const MEASUREMENT = '019a8f3c-5e2b-7d41-9c3a-0000000000a7';

describe('TrashRepository on the expo-sqlite stand-in', () => {
  let opened: ExpoLikeDatabase;
  let trash: TrashRepository;
  let walls: WallRepository;
  let photos: PhotoRepository;

  beforeEach(() => {
    opened = openExpoLikeDatabase(':memory:');
    setUpConnection(opened.db);
    const clock = steppingClock();
    const database = runMigrations(opened.db, {
      clock,
      copyBeforeMigrating: { kind: 'none' },
    }).database;
    if (database === null) throw new Error('the bundled migrations did not run to the end');
    const deviceId = ensureDeviceId(
      database,
      createUuidV7Generator({ clock, randomValues: (bytes) => randomFillSync(bytes) }),
    );
    trash = createTrashRepository({ db: database, clock, deviceId });
    walls = createWallRepository({ db: database, clock, deviceId });
    photos = createPhotoRepository({ db: database, clock, deviceId });
    insertRow(database, 'property', propertyRow(PROPERTY));
    insertRow(database, 'floor', floorRow(FLOOR, PROPERTY));
    insertRow(database, 'room', roomRow(ROOM, FLOOR));
    insertRow(database, 'wall', wallRow(WALL, ROOM));
    insertRow(
      database,
      'photo',
      photoRow(PHOTO, { propertyId: PROPERTY, roomId: ROOM, wallId: WALL }),
    );
    insertRow(database, 'photo', photoRow(LONE_PHOTO, { propertyId: PROPERTY, roomId: ROOM }));
    setColumn(database, 'property', PROPERTY, 'cover_photo_id', PHOTO);
  });

  afterEach(() => {
    opened.close();
  });

  it('counts, trashes and restores a Room and leaves no statement active', () => {
    expect(trash.countCascade({ entity: 'room', id: ROOM })).toEqual({ wall: 1, photo: 2 });
    expect(opened.activeStatements()).toBe(0);

    expect(trash.moveToTrash({ entity: 'room', id: ROOM })).toEqual({ wall: 1, photo: 2 });
    expect(opened.activeStatements()).toBe(0);
    expect(storedRow(opened.db, 'property', PROPERTY)).toMatchObject({ cover_photo_id: null });

    expect(trash.restore({ entity: 'room', id: ROOM })).toEqual({
      restoredRows: 4,
      movedLinkRows: 0,
      clearedAssignments: [],
    });
    expect(opened.activeStatements()).toBe(0);
    expect(storedRow(opened.db, 'photo', PHOTO)).toMatchObject({
      deleted_at: null,
      trash_group_id: null,
    });
  });

  it('counts, trashes and restores a Wall and a Photo and leaves no statement active (#162)', () => {
    expect(walls.countCascade(WALL)).toEqual({ photo: 1 });
    expect(walls.moveToTrash(WALL)).toEqual({ photo: 1 });
    expect(opened.activeStatements()).toBe(0);
    expect(walls.restore(WALL)).toMatchObject({ restoredRows: 2 });
    expect(opened.activeStatements()).toBe(0);

    expect(photos.countCascade(LONE_PHOTO)).toEqual({});
    expect(opened.activeStatements()).toBe(0);
    expect(photos.moveToTrash(LONE_PHOTO)).toEqual({});
    expect(opened.activeStatements()).toBe(0);
    expect(photos.restore(LONE_PHOTO)).toMatchObject({ restoredRows: 1 });
    expect(opened.activeStatements()).toBe(0);
    expect(storedRow(opened.db, 'photo', LONE_PHOTO)).toMatchObject({ deleted_at: null });
  });

  it('counts, trashes and restores an Annotation and leaves no statement active (#216)', () => {
    const root = { entity: 'annotation', id: ANNOTATION } as const;
    insertRow(opened.db, 'annotation', annotationRow(ANNOTATION, PHOTO));
    insertRow(opened.db, 'measurement', measurementRow(MEASUREMENT, ANNOTATION));

    expect(trash.countCascade(root)).toEqual({ measurement: 1 });
    expect(opened.activeStatements()).toBe(0);
    expect(trash.moveToTrash(root)).toEqual({ measurement: 1 });
    expect(opened.activeStatements()).toBe(0);
    expect(storedRow(opened.db, 'measurement', MEASUREMENT)).toMatchObject({
      trash_group_id: ANNOTATION,
    });
    expect(trash.restore(root)).toMatchObject({ restoredRows: 2 });
    expect(opened.activeStatements()).toBe(0);
    expect(storedRow(opened.db, 'measurement', MEASUREMENT)).toMatchObject({ deleted_at: null });
  });
});
