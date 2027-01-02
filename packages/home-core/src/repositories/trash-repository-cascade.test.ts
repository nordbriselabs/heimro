/**
 * `TrashRepository.countCascade` and `moveToTrash` (#1; spec → "Deletion behavior"; ADR-0026,
 * point 1): deleting a Property, Floor or Room moves it and everything below it to the trash in
 * one transaction, with one `deleted_at`, the root's `id` as marker and one `delete` entry per
 * row. Rows are seeded by raw SQL (`src/testing/trash-seed.ts`); synthetic data only.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { EntityWriteRejectedError } from '../store/entity-writes';
import type { SyncedEntity } from '../sync';
import { openMigratedDatabase, type MigratedTestDatabase } from '../testing/migrated-database';
import {
  databaseErrorOf,
  failChangeLogInserts,
  rejectionOf,
  steppingClock,
  trashRow,
  type SteppingClock,
} from '../testing/repository-test-kit';
import {
  alignmentRow,
  annotationRow,
  contactRow,
  deviceRow,
  documentRow,
  eventPhotoRow,
  eventRow,
  floorRow,
  insertRow,
  loggedChanges,
  materialRow,
  measurementRow,
  photoRow,
  propertyRow,
  roomRow,
  setColumn,
  storedRow,
  storedState,
  wallRow,
} from '../testing/trash-seed';
import { createTrashRepository, type CascadeRoot, type TrashRepository } from './trash-repository';

// Synthetic IDs, lowercase UUID v7 in form.
const id = (suffix: string): string => `019a8f3c-5e2b-7d41-9c3a-${suffix.padStart(12, '0')}`;
const PROPERTY_A = id('a1');
const PROPERTY_B = id('b1');
const FLOOR_A = id('a2');
const FLOOR_A2 = id('a22');
const FLOOR_B = id('b2');
const ROOM_A = id('a3');
const ROOM_A2 = id('a32');
const ROOM_B = id('b3');
const WALL_A = id('a4');
const WALL_A2 = id('a42');
const PHOTOS = ['a51', 'a52', 'a53', 'a54', 'a55'].map(id);
const PHOTO_B = id('b5');

describe('TrashRepository cascade', () => {
  let opened: MigratedTestDatabase;
  let clock: SteppingClock;
  let trash: TrashRepository;

  /** The time of the latest write transaction. */
  const lastTime = (): number => {
    const time = clock.readings.at(-1);
    if (time === undefined) throw new Error('no transaction has read the clock');
    return time;
  };

  const sync = (table: SyncedEntity, rowId: string): Record<string, unknown> => {
    const row = storedRow(opened.database, table, rowId);
    if (row === undefined) throw new Error(`no ${table} row ${rowId}`);
    return { deleted_at: row['deleted_at'], trash_group_id: row['trash_group_id'] };
  };

  /** Property A (two floors, a room on each), Property B (floor, room, photo), all active. */
  beforeEach(() => {
    opened = openMigratedDatabase();
    clock = steppingClock();
    trash = createTrashRepository({ db: opened.database, clock, deviceId: opened.deviceId });
    const { database: db } = opened;
    insertRow(db, 'property', propertyRow(PROPERTY_A));
    insertRow(db, 'floor', floorRow(FLOOR_A, PROPERTY_A));
    insertRow(db, 'floor', floorRow(FLOOR_A2, PROPERTY_A));
    insertRow(db, 'room', roomRow(ROOM_A, FLOOR_A));
    insertRow(db, 'room', roomRow(ROOM_A2, FLOOR_A2));
    insertRow(db, 'property', propertyRow(PROPERTY_B));
    insertRow(db, 'floor', floorRow(FLOOR_B, PROPERTY_B));
    insertRow(db, 'room', roomRow(ROOM_B, FLOOR_B));
    insertRow(db, 'photo', photoRow(PHOTO_B, { propertyId: PROPERTY_B, roomId: ROOM_B }));
  });

  afterEach(() => {
    opened.client.close();
  });

  /** Room A with 2 Walls and 5 Photos: 3 on the walls, 2 on the room only. */
  function seedRoomWithWallsAndPhotos(): void {
    const { database: db } = opened;
    insertRow(db, 'wall', wallRow(WALL_A, ROOM_A));
    insertRow(db, 'wall', wallRow(WALL_A2, ROOM_A));
    const walls = [WALL_A, WALL_A, WALL_A2, null, null];
    PHOTOS.forEach((photoId, index) =>
      insertRow(
        db,
        'photo',
        photoRow(photoId, { propertyId: PROPERTY_A, roomId: ROOM_A, wallId: walls[index] }),
      ),
    );
  }

  // ADR-0062 §4: a dialog names label photos on their own, never under the photos.
  it.each([
    ['property', PROPERTY_A],
    ['floor', FLOOR_A],
    ['room', ROOM_A],
  ] as const)(
    'previewCascade of a %s counts its label photos next to the rows per table',
    (entity, rootId) => {
      seedRoomWithWallsAndPhotos();
      const [, , , labelA, labelB] = PHOTOS as [string, string, string, string, string];
      setColumn(opened.database, 'photo', labelA, 'stage', 'label');
      setColumn(opened.database, 'photo', labelB, 'stage', 'label');
      setColumn(opened.database, 'photo', PHOTO_B, 'stage', 'label');
      insertRow(opened.database, 'material', materialRow(id('a6'), ROOM_A, labelA));
      const before = storedState(opened.database);
      const root: CascadeRoot = { entity, id: rootId };

      const preview = trash.previewCascade(root);

      expect(preview.counts).toEqual(trash.countCascade(root));
      expect(preview).toMatchObject({ counts: { photo: 5, material: 1 }, labelPhotos: 2 });
      expect(storedState(opened.database)).toEqual(before);
    },
  );

  it('previewCascade reports no label photo for a cascade without one', () => {
    seedRoomWithWallsAndPhotos();

    expect(trash.previewCascade({ entity: 'room', id: ROOM_A })).toEqual({
      counts: { wall: 2, photo: 5 },
      labelPhotos: 0,
    });
    expect(trash.previewCascade({ entity: 'room', id: ROOM_A2 })).toEqual({
      counts: {},
      labelPhotos: 0,
    });
  });

  it('previewCascade does not count the root, like countCascade', () => {
    seedRoomWithWallsAndPhotos();
    const [photoId] = PHOTOS as [string];
    setColumn(opened.database, 'photo', photoId, 'stage', 'label');

    expect(trash.previewCascade({ entity: 'photo', id: photoId })).toEqual({
      counts: {},
      labelPhotos: 0,
    });
  });

  it('previewCascade counts more label photos than one statement binds', () => {
    const labels = Array.from({ length: 501 }, (_, index) => id(`c${index}`));
    for (const labelId of labels) {
      insertRow(opened.database, 'photo', {
        ...photoRow(labelId, { propertyId: PROPERTY_A, roomId: ROOM_A }),
        stage: 'label',
      });
    }

    expect(trash.previewCascade({ entity: 'room', id: ROOM_A })).toEqual({
      counts: { photo: 501 },
      labelPhotos: 501,
    });
  });

  it('previewCascade refuses a missing and a trashed root as countCascade does', () => {
    trashRow({ db: opened.database, clock, deviceId: opened.deviceId }, 'room', ROOM_A);
    for (const rootId of [ROOM_A, id('ff')]) {
      const root: CascadeRoot = { entity: 'room', id: rootId };
      expect(databaseErrorOf(() => trash.previewCascade(root)).detail).toEqual(
        databaseErrorOf(() => trash.countCascade(root)).detail,
      );
    }
  });

  it('A-F1-2: a Room with 2 Walls and 5 Photos reports 2 and 5 and trashes them as one group', () => {
    seedRoomWithWallsAndPhotos();
    const root: CascadeRoot = { entity: 'room', id: ROOM_A };

    expect(trash.countCascade(root)).toEqual({ wall: 2, photo: 5 });
    expect(trash.moveToTrash(root)).toEqual({ wall: 2, photo: 5 });

    const now = lastTime();
    const trashed = { deleted_at: now, trash_group_id: ROOM_A };
    expect(sync('room', ROOM_A)).toEqual(trashed);
    for (const wallId of [WALL_A, WALL_A2]) expect(sync('wall', wallId)).toEqual(trashed);
    for (const photoId of PHOTOS) expect(sync('photo', photoId)).toEqual(trashed);
    const active = { deleted_at: null, trash_group_id: null };
    expect(sync('floor', FLOOR_A)).toEqual(active);
    expect(sync('room', ROOM_A2)).toEqual(active);
    expect(sync('photo', PHOTO_B)).toEqual(active);
    const deletes = (entity: string, ids: readonly string[]) =>
      ids.map((entityId) => ({
        entity,
        entity_id: entityId,
        op: 'delete',
        changed_fields: null,
        changed_at: now,
      }));
    expect(loggedChanges(opened.database)).toEqual([
      ...deletes('room', [ROOM_A]),
      ...deletes('wall', [WALL_A, WALL_A2]),
      ...deletes('photo', PHOTOS),
    ]);
  });

  it('takes everything of a Property along, its Contacts included, and nothing of another', () => {
    const { database: db } = opened;
    const ids = {
      wall: id('c4'),
      photo: id('c5'),
      overlay: id('c6'),
      annotation: id('c7'),
      measurement: id('c8'),
      alignment: id('c9'),
      material: id('ca'),
      contact: id('cb'),
      globalContact: id('cc'),
      device: id('cd'),
      document: id('ce'),
      reminder: id('cf'),
      event: id('d1'),
      eventPhoto: id('d2'),
    };
    insertRow(db, 'wall', wallRow(ids.wall, ROOM_A));
    insertRow(
      db,
      'photo',
      photoRow(ids.photo, { propertyId: PROPERTY_A, roomId: ROOM_A, wallId: ids.wall }),
    );
    insertRow(db, 'photo', photoRow(ids.overlay, { propertyId: PROPERTY_A }));
    insertRow(db, 'annotation', annotationRow(ids.annotation, ids.photo));
    insertRow(db, 'measurement', measurementRow(ids.measurement, ids.annotation));
    insertRow(db, 'photo_alignment', alignmentRow(ids.alignment, ids.overlay, ids.photo));
    insertRow(db, 'material', materialRow(ids.material, ROOM_A, PHOTO_B));
    insertRow(db, 'contact', contactRow(ids.contact, PROPERTY_A));
    insertRow(db, 'contact', contactRow(ids.globalContact));
    insertRow(db, 'device', deviceRow(ids.device, { propertyId: PROPERTY_A }, ids.globalContact));
    insertRow(db, 'document', documentRow(ids.document, { propertyId: PROPERTY_A }));
    insertRow(db, 'reminder', {
      id: ids.reminder,
      document_id: ids.document,
      remind_at: '2027-01-01',
    });
    insertRow(db, 'event', eventRow(ids.event, PROPERTY_B));
    insertRow(db, 'event_photo', eventPhotoRow(ids.eventPhoto, ids.event, ids.photo));

    const counts = trash.moveToTrash({ entity: 'property', id: PROPERTY_A });

    expect(counts).toEqual({
      floor: 2,
      room: 2,
      wall: 1,
      photo: 2,
      annotation: 1,
      measurement: 1,
      photo_alignment: 1,
      material: 1,
      contact: 1,
      device: 1,
      document: 1,
      reminder: 1,
      event_photo: 1,
    });
    const trashed = { deleted_at: lastTime(), trash_group_id: PROPERTY_A };
    expect(sync('event_photo', ids.eventPhoto)).toEqual(trashed);
    expect(sync('measurement', ids.measurement)).toEqual(trashed);
    // Links never take a row along: the global Contact, the Event of Property B and the photo a
    // Material label names stay active.
    const active = { deleted_at: null, trash_group_id: null };
    expect(sync('contact', ids.globalContact)).toEqual(active);
    expect(sync('event', ids.event)).toEqual(active);
    expect(sync('photo', PHOTO_B)).toEqual(active);
    expect(sync('property', PROPERTY_B)).toEqual(active);
  });

  it('takes a Floor with its Rooms and their items, but no item placed only on the Property', () => {
    const { database: db } = opened;
    const inRoom = id('e1');
    const onProperty = id('e2');
    const linkedDocument = id('e3');
    const roomEvent = id('e4');
    insertRow(db, 'device', deviceRow(inRoom, { propertyId: PROPERTY_A, roomId: ROOM_A }));
    insertRow(db, 'device', deviceRow(onProperty, { propertyId: PROPERTY_A }));
    insertRow(db, 'document', {
      ...documentRow(linkedDocument, { propertyId: PROPERTY_A }),
      device_id: inRoom,
    });
    insertRow(db, 'event', { ...eventRow(roomEvent, PROPERTY_A), room_id: ROOM_A });

    expect(trash.countCascade({ entity: 'floor', id: FLOOR_A })).toEqual({
      room: 1,
      device: 1,
      event: 1,
    });
    trash.moveToTrash({ entity: 'floor', id: FLOOR_A });

    expect(sync('device', inRoom)).toEqual({ deleted_at: lastTime(), trash_group_id: FLOOR_A });
    expect(sync('device', onProperty)).toEqual({ deleted_at: null, trash_group_id: null });
    // `document.device_id` is a link: the Document stays and keeps it (#104 (b)).
    expect(storedRow(db, 'document', linkedDocument)).toMatchObject({
      deleted_at: null,
      device_id: inRoom,
    });
    expect(sync('room', ROOM_A2)).toEqual({ deleted_at: null, trash_group_id: null });
  });

  it('leaves a row already in the trash in its own group', () => {
    seedRoomWithWallsAndPhotos();
    const context = { db: opened.database, clock, deviceId: opened.deviceId };
    trashRow(context, 'photo', PHOTOS[0] ?? '');
    const ownTrash = sync('photo', PHOTOS[0] ?? '');

    expect(trash.moveToTrash({ entity: 'room', id: ROOM_A })).toEqual({ wall: 2, photo: 4 });

    expect(sync('photo', PHOTOS[0] ?? '')).toEqual(ownTrash);
    expect(ownTrash).toEqual({ deleted_at: clock.readings[0], trash_group_id: PHOTOS[0] });
  });

  it('clears the cover photo of a Property that stays active', () => {
    seedRoomWithWallsAndPhotos();
    setColumn(opened.database, 'property', PROPERTY_A, 'cover_photo_id', PHOTOS[0] ?? '');

    trash.moveToTrash({ entity: 'room', id: ROOM_A });

    expect(storedRow(opened.database, 'property', PROPERTY_A)).toMatchObject({
      cover_photo_id: null,
      updated_at: lastTime(),
      deleted_at: null,
    });
    expect(loggedChanges(opened.database).at(-1)).toEqual({
      entity: 'property',
      entity_id: PROPERTY_A,
      op: 'update',
      changed_fields: '["cover_photo_id"]',
      changed_at: lastTime(),
    });
  });

  it('keeps the cover photo of a Property that goes to the trash with it', () => {
    seedRoomWithWallsAndPhotos();
    setColumn(opened.database, 'property', PROPERTY_A, 'cover_photo_id', PHOTOS[0] ?? '');

    trash.moveToTrash({ entity: 'property', id: PROPERTY_A });

    expect(storedRow(opened.database, 'property', PROPERTY_A)).toMatchObject({
      cover_photo_id: PHOTOS[0],
      trash_group_id: PROPERTY_A,
    });
    expect(loggedChanges(opened.database).every((entry) => entry.op === 'delete')).toBe(true);
  });

  it('refuses a missing or trashed root with nothing written', () => {
    const before = storedState(opened.database);
    for (const run of [
      () => trash.countCascade({ entity: 'room', id: id('ff') }),
      () => trash.moveToTrash({ entity: 'room', id: id('ff') }),
    ]) {
      expect(databaseErrorOf(run).detail).toEqual({
        code: 'entity-not-found',
        entity: 'room',
        id: id('ff'),
      });
    }
    expect(storedState(opened.database)).toEqual(before);

    trash.moveToTrash({ entity: 'room', id: ROOM_A });
    const trashed = storedState(opened.database);
    for (const run of [
      () => trash.countCascade({ entity: 'room', id: ROOM_A }),
      () => trash.moveToTrash({ entity: 'room', id: ROOM_A }),
    ]) {
      expect(databaseErrorOf(run).detail).toEqual({
        code: 'entity-deleted',
        entity: 'room',
        id: ROOM_A,
      });
    }
    expect(storedState(opened.database)).toEqual(trashed);
  });

  it('refuses a table that is no cascade root and an ID that is no string, before any SQL', () => {
    const readings = clock.readings.length;
    const notARoot = { entity: 'material', id: PHOTO_B } as unknown as CascadeRoot;
    expect(() => trash.moveToTrash(notARoot)).toThrow('no cascade root');
    expect(() => trash.countCascade(notARoot)).toThrow('no cascade root');
    const badId = { entity: 'room', id: 7 } as unknown as CascadeRoot;
    expect(rejectionOf(() => trash.moveToTrash(badId))).toBeInstanceOf(EntityWriteRejectedError);
    expect(rejectionOf(() => trash.countCascade(badId)).code).toBe('invalidId');
    expect(clock.readings.length).toBe(readings);
  });

  it('rolls the whole cascade back when a change_log entry fails', () => {
    seedRoomWithWallsAndPhotos();
    const before = storedState(opened.database);
    failChangeLogInserts(opened.client);

    const error = databaseErrorOf(() => trash.moveToTrash({ entity: 'floor', id: FLOOR_A }));

    expect(error.detail).toMatchObject({ code: 'write-failed' });
    expect(storedState(opened.database)).toEqual(before);
  });
});
