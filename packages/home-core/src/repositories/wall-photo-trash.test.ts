/**
 * Wall and Photo as roots of the soft-delete cascade (#162; spec → "Deletion behavior"; ADR-0026,
 * points 1, 2 and 6): `WallRepository` and `PhotoRepository` count, trash and restore through the
 * one engine of #1 (`trash-cascade.ts`, `trash-restore.ts`), and `purgeGroup` takes their groups
 * as they are. Rows are seeded by raw SQL (`src/testing/trash-seed.ts`); synthetic data only.
 */
import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { purgeGroup } from '../store/purge-group';
import type { WriteContext } from '../store/transaction';
import { SYNCED_ENTITIES, type SyncedEntity } from '../sync';
import { openMigratedDatabase, type MigratedTestDatabase } from '../testing/migrated-database';
import {
  databaseErrorOf,
  NON_STRING_IDS,
  rejectionOf,
  steppingClock,
  trashRow,
  type SteppingClock,
} from '../testing/repository-test-kit';
import {
  alignmentRow,
  annotationRow,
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
import { createPhotoRepository, type PhotoRepository } from './photo-repository';
import { createTrashRepository, type CascadeCounts } from './trash-repository';
import { createWallRepository, type WallRepository } from './wall-repository';

// Synthetic IDs, lowercase UUID v7 in form.
const id = (suffix: string): string => `019a8f3c-5e2b-7d41-9c3a-${suffix.padStart(12, '0')}`;
const PROPERTY = id('a1');
const FLOOR = id('a2');
const ROOM = id('a3');
const ROOM_2 = id('a32');
const WALL = id('a4');
const WALL_2 = id('a42');
const PHOTOS = ['a51', 'a52', 'a53'].map(id) as [string, string, string];
const PHOTO_OTHER_WALL = id('b5');
const PHOTO_ROOM_ONLY = id('c5');

const ACTIVE = { deleted_at: null, trash_group_id: null };

describe('Wall and Photo as cascade roots', () => {
  let opened: MigratedTestDatabase;
  let clock: SteppingClock;
  let context: WriteContext;
  let walls: WallRepository;
  let photos: PhotoRepository;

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

  /** The rows stored with the marker `rootId`, per table, the root itself not counted. */
  const movedRows = (rootId: string): CascadeCounts => {
    const counts: Partial<Record<SyncedEntity, number>> = {};
    for (const table of SYNCED_ENTITIES) {
      const [row] = opened.database.all<{ n: number }>(
        sql`SELECT count(*) AS n FROM ${sql.identifier(table)} WHERE trash_group_id = ${rootId} AND id <> ${rootId}`,
      );
      if (row !== undefined && row.n > 0) counts[table] = row.n;
    }
    return counts;
  };

  /** Property, Floor, two Rooms; Wall with 3 Photos, a second Wall with one, a Room photo. */
  beforeEach(() => {
    opened = openMigratedDatabase();
    clock = steppingClock();
    context = { db: opened.database, clock, deviceId: opened.deviceId };
    walls = createWallRepository(context);
    photos = createPhotoRepository(context);
    const { database: db } = opened;
    insertRow(db, 'property', propertyRow(PROPERTY));
    insertRow(db, 'floor', floorRow(FLOOR, PROPERTY));
    insertRow(db, 'room', roomRow(ROOM, FLOOR));
    insertRow(db, 'room', roomRow(ROOM_2, FLOOR));
    insertRow(db, 'wall', wallRow(WALL, ROOM));
    insertRow(db, 'wall', wallRow(WALL_2, ROOM));
    for (const photoId of PHOTOS) {
      insertRow(
        db,
        'photo',
        photoRow(photoId, { propertyId: PROPERTY, roomId: ROOM, wallId: WALL }),
      );
    }
    insertRow(
      db,
      'photo',
      photoRow(PHOTO_OTHER_WALL, { propertyId: PROPERTY, roomId: ROOM, wallId: WALL_2 }),
    );
    insertRow(db, 'photo', photoRow(PHOTO_ROOM_ONLY, { propertyId: PROPERTY, roomId: ROOM }));
  });

  afterEach(() => {
    opened.client.close();
  });

  describe('WallRepository', () => {
    it('A-F1-2: a Wall with 3 Photos reports 3, trashes one group and restores exactly it', () => {
      const { database: db } = opened;
      const annotation = id('d1');
      const alignment = id('d2');
      insertRow(db, 'annotation', annotationRow(annotation, PHOTOS[0]));
      insertRow(db, 'photo_alignment', alignmentRow(alignment, PHOTOS[0], PHOTO_OTHER_WALL));
      const before = storedState(db);

      const preview = walls.countCascade(WALL);
      expect(preview).toEqual({ photo: 3, annotation: 1, photo_alignment: 1 });
      expect(walls.moveToTrash(WALL)).toEqual(preview);
      expect(movedRows(WALL)).toEqual(preview);

      const trashed = { deleted_at: lastTime(), trash_group_id: WALL };
      expect(sync('wall', WALL)).toEqual(trashed);
      for (const photoId of PHOTOS) expect(sync('photo', photoId)).toEqual(trashed);
      expect(sync('annotation', annotation)).toEqual(trashed);
      expect(sync('photo_alignment', alignment)).toEqual(trashed);
      for (const [table, rowId] of [
        ['wall', WALL_2],
        ['photo', PHOTO_OTHER_WALL],
        ['photo', PHOTO_ROOM_ONLY],
        ['room', ROOM],
      ] as const) {
        expect(sync(table, rowId)).toEqual(ACTIVE);
      }
      const deletes = loggedChanges(db);
      expect(deletes).toHaveLength(6);
      expect(deletes.every((e) => e.op === 'delete' && e.changed_at === lastTime())).toBe(true);
      expect(deletes[0]).toMatchObject({ entity: 'wall', entity_id: WALL });

      expect(walls.restore(WALL)).toEqual({
        restoredRows: 6,
        movedLinkRows: 0,
        clearedAssignments: [],
      });
      for (const photoId of PHOTOS) expect(sync('photo', photoId)).toEqual(ACTIVE);
      expect(sync('wall', WALL)).toEqual(ACTIVE);
      expect(sync('annotation', annotation)).toEqual(ACTIVE);
      expect(sync('photo_alignment', alignment)).toEqual(ACTIVE);
      // Only the sync columns and the log changed.
      const strip = (state: Record<string, readonly unknown[]>) =>
        Object.fromEntries(
          Object.entries(state)
            .filter(([table]) => table !== 'change_log')
            .map(([table, rows]) => [
              table,
              rows.map((row) => ({ ...(row as object), updated_at: 0 })),
            ]),
        );
      expect(strip(storedState(db))).toEqual(strip(before));
    });

    it('takes Materials, Events and every event link that touches a moved row', () => {
      const { database: db } = opened;
      const ids = {
        measurementAnnotation: id('e1'),
        measurement: id('e2'),
        calibration: id('e3'),
        material: id('e4'),
        roomMaterial: id('e5'),
        wallEvent: id('e6'),
        roomEvent: id('e7'),
        eventPhoto: id('e8'),
        eventMaterial: id('e9'),
        eventDocument: id('ea'),
        document: id('eb'),
        roomEventPhoto: id('ec'),
      };
      insertRow(db, 'annotation', annotationRow(ids.measurementAnnotation, PHOTOS[1]));
      insertRow(db, 'measurement', measurementRow(ids.measurement, ids.measurementAnnotation));
      insertRow(db, 'calibration', {
        id: ids.calibration,
        photo_id: PHOTOS[2],
        point_a: '[]',
        point_b: '[]',
        real_length_cm: 100,
      });
      // The label photo is a link: it never takes the Material of another Wall along.
      insertRow(db, 'material', { ...materialRow(ids.material, ROOM), wall_id: WALL });
      insertRow(db, 'material', materialRow(ids.roomMaterial, ROOM, PHOTOS[0]));
      insertRow(db, 'event', { ...eventRow(ids.wallEvent, PROPERTY), wall_id: WALL });
      insertRow(db, 'event', { ...eventRow(ids.roomEvent, PROPERTY), room_id: ROOM });
      insertRow(db, 'document', documentRow(ids.document, { propertyId: PROPERTY, roomId: ROOM }));
      insertRow(db, 'event_photo', eventPhotoRow(ids.eventPhoto, ids.roomEvent, PHOTOS[0]));
      insertRow(
        db,
        'event_photo',
        eventPhotoRow(ids.roomEventPhoto, ids.roomEvent, PHOTO_ROOM_ONLY),
      );
      insertRow(db, 'event_material', {
        id: ids.eventMaterial,
        event_id: ids.roomEvent,
        material_id: ids.material,
      });
      insertRow(db, 'event_document', {
        id: ids.eventDocument,
        event_id: ids.wallEvent,
        document_id: ids.document,
      });

      const preview = walls.countCascade(WALL);
      expect(preview).toEqual({
        photo: 3,
        annotation: 1,
        measurement: 1,
        calibration: 1,
        material: 1,
        event: 1,
        event_photo: 1,
        event_material: 1,
        event_document: 1,
      });
      expect(walls.moveToTrash(WALL)).toEqual(preview);
      expect(movedRows(WALL)).toEqual(preview);

      for (const [table, rowId] of [
        ['material', ids.roomMaterial],
        ['event', ids.roomEvent],
        ['document', ids.document],
        ['event_photo', ids.roomEventPhoto],
      ] as const) {
        expect(sync(table, rowId)).toEqual(ACTIVE);
      }
      // A link stays while its target is in the trash (ADR-0026, point 2).
      expect(storedRow(db, 'material', ids.roomMaterial)).toMatchObject({
        label_photo_id: PHOTOS[0],
      });
    });

    it('leaves a Photo trashed on its own in its group; restoring the Wall does not bring it', () => {
      photos.moveToTrash(PHOTOS[0]);
      const ownTrash = sync('photo', PHOTOS[0]);
      expect(ownTrash).toEqual({ deleted_at: lastTime(), trash_group_id: PHOTOS[0] });

      expect(walls.countCascade(WALL)).toEqual({ photo: 2 });
      expect(walls.moveToTrash(WALL)).toEqual({ photo: 2 });
      expect(sync('photo', PHOTOS[0])).toEqual(ownTrash);

      expect(walls.restore(WALL)).toMatchObject({ restoredRows: 3 });
      expect(sync('photo', PHOTOS[0])).toEqual(ownTrash);
      expect(sync('photo', PHOTOS[1])).toEqual(ACTIVE);
    });

    it('moves an alignment to the other Wall’s group when that Wall stays in the trash', () => {
      const alignment = id('f1');
      insertRow(
        opened.database,
        'photo_alignment',
        alignmentRow(alignment, PHOTOS[0], PHOTO_OTHER_WALL),
      );
      walls.moveToTrash(WALL_2);
      expect(sync('photo_alignment', alignment)).toMatchObject({ trash_group_id: WALL_2 });
      walls.moveToTrash(WALL);

      expect(walls.restore(WALL_2)).toEqual({
        restoredRows: 2,
        movedLinkRows: 1,
        clearedAssignments: [],
      });
      expect(sync('photo_alignment', alignment)).toMatchObject({ trash_group_id: WALL });
      walls.restore(WALL);
      expect(sync('photo_alignment', alignment)).toEqual(ACTIVE);
    });

    it('refuses to restore a Wall whose Room lies in another group, with nothing written', () => {
      walls.moveToTrash(WALL);
      // The Room's cascade (#1) leaves the trashed Wall in its own group.
      createTrashRepository(context).moveToTrash({ entity: 'room', id: ROOM });
      expect(sync('wall', WALL)).toMatchObject({ trash_group_id: WALL });
      expect(sync('photo', PHOTO_ROOM_ONLY)).toMatchObject({ trash_group_id: ROOM });
      const before = storedState(opened.database);

      expect(databaseErrorOf(() => walls.restore(WALL)).detail).toEqual({
        code: 'restore-blocked',
        entity: 'wall',
        id: WALL,
        reference: { entity: 'wall', column: 'room_id' },
        blockedBy: { state: 'trashed', entity: 'room', id: ROOM },
      });
      expect(storedState(opened.database)).toEqual(before);
    });

    it('rolls the whole cascade back when a write fails in the middle', () => {
      const { database: db, client } = opened;
      insertRow(db, 'annotation', annotationRow(id('f2'), PHOTOS[2]));
      const before = storedState(db);
      client.exec(
        `CREATE TEMP TRIGGER fail_mid_cascade BEFORE UPDATE ON photo WHEN NEW.id = '${PHOTOS[1]}'
         BEGIN SELECT RAISE(ABORT, 'synthetic failure'); END`,
      );

      expect(databaseErrorOf(() => walls.moveToTrash(WALL)).detail).toMatchObject({
        code: 'write-failed',
      });
      expect(storedState(db)).toEqual(before);
    });

    it('refuses a missing or trashed Wall, and an ID that is no string before any SQL', () => {
      for (const run of [() => walls.countCascade(id('ff')), () => walls.moveToTrash(id('ff'))]) {
        expect(databaseErrorOf(run).detail).toEqual({
          code: 'entity-not-found',
          entity: 'wall',
          id: id('ff'),
        });
      }
      expect(databaseErrorOf(() => walls.restore(WALL)).detail).toMatchObject({
        code: 'entity-not-found',
      });
      walls.moveToTrash(WALL);
      expect(databaseErrorOf(() => walls.moveToTrash(WALL)).detail).toMatchObject({
        code: 'entity-deleted',
      });
      const readings = clock.readings.length;
      for (const [, badId] of NON_STRING_IDS) {
        for (const run of [walls.countCascade, walls.moveToTrash, walls.restore]) {
          expect(rejectionOf(() => run(badId as string)).code).toBe('invalidId');
        }
      }
      expect(clock.readings.length).toBe(readings);
    });

    it('lets purgeGroup take a Wall group as it is', () => {
      const { database: db } = opened;
      insertRow(db, 'material', materialRow(id('f3'), ROOM, PHOTOS[0]));
      walls.moveToTrash(WALL);

      expect(purgeGroup(context, { entity: 'wall', id: WALL })).toEqual({
        filePaths: PHOTOS.map((photoId) => `photo/${photoId}.jpg`).sort(),
        purgedRows: 4,
        clearedRows: 1,
      });
      expect(storedRow(db, 'wall', WALL)).toBeUndefined();
      for (const photoId of PHOTOS) expect(storedRow(db, 'photo', photoId)).toBeUndefined();
      expect(storedRow(db, 'material', id('f3'))).toMatchObject({ label_photo_id: null });
      expect(sync('photo', PHOTO_OTHER_WALL)).toEqual(ACTIVE);
    });
  });

  describe('PhotoRepository', () => {
    it('takes the drawing rows and event links of a Photo, never the Event', () => {
      const { database: db } = opened;
      const ids = {
        annotation: id('g1'),
        measurement: id('g2'),
        calibration: id('g3'),
        asBase: id('g4'),
        asOverlay: id('g5'),
        event: id('g6'),
        eventPhoto: id('g7'),
        otherEventPhoto: id('g8'),
        material: id('g9'),
      };
      insertRow(db, 'annotation', annotationRow(ids.annotation, PHOTOS[0]));
      insertRow(db, 'measurement', measurementRow(ids.measurement, ids.annotation));
      insertRow(db, 'calibration', {
        id: ids.calibration,
        photo_id: PHOTOS[0],
        point_a: '[]',
        point_b: '[]',
        real_length_cm: 100,
      });
      insertRow(db, 'photo_alignment', alignmentRow(ids.asBase, PHOTOS[0], PHOTOS[1]));
      insertRow(db, 'photo_alignment', alignmentRow(ids.asOverlay, PHOTOS[2], PHOTOS[0]));
      insertRow(db, 'event', { ...eventRow(ids.event, PROPERTY), wall_id: WALL });
      insertRow(db, 'event_photo', eventPhotoRow(ids.eventPhoto, ids.event, PHOTOS[0]));
      insertRow(db, 'event_photo', eventPhotoRow(ids.otherEventPhoto, ids.event, PHOTOS[1]));
      insertRow(db, 'material', { ...materialRow(ids.material, ROOM, PHOTOS[0]), wall_id: WALL });

      const preview = photos.countCascade(PHOTOS[0]);
      expect(preview).toEqual({
        annotation: 1,
        measurement: 1,
        calibration: 1,
        photo_alignment: 2,
        event_photo: 1,
      });
      expect(photos.moveToTrash(PHOTOS[0])).toEqual(preview);
      expect(movedRows(PHOTOS[0])).toEqual(preview);

      for (const [table, rowId] of [
        ['event', ids.event],
        ['event_photo', ids.otherEventPhoto],
        ['material', ids.material],
        ['photo', PHOTOS[1]],
        ['photo', PHOTOS[2]],
        ['wall', WALL],
      ] as const) {
        expect(sync(table, rowId)).toEqual(ACTIVE);
      }
      expect(storedRow(db, 'material', ids.material)).toMatchObject({ label_photo_id: PHOTOS[0] });

      expect(photos.restore(PHOTOS[0])).toEqual({
        restoredRows: 7,
        movedLinkRows: 0,
        clearedAssignments: [],
      });
      expect(movedRows(PHOTOS[0])).toEqual({});
      expect(sync('photo', PHOTOS[0])).toEqual(ACTIVE);
    });

    it('clears the cover photo of the active Property with an update entry (#132)', () => {
      setColumn(opened.database, 'property', PROPERTY, 'cover_photo_id', PHOTOS[0]);

      photos.moveToTrash(PHOTOS[0]);

      expect(storedRow(opened.database, 'property', PROPERTY)).toMatchObject({
        cover_photo_id: null,
        deleted_at: null,
      });
      expect(loggedChanges(opened.database).at(-1)).toEqual({
        entity: 'property',
        entity_id: PROPERTY,
        op: 'update',
        changed_fields: '["cover_photo_id"]',
        changed_at: lastTime(),
      });
    });

    it('restores a Photo without its Wall when the Wall lies in another group', () => {
      photos.moveToTrash(PHOTOS[0]);
      walls.moveToTrash(WALL);

      expect(photos.restore(PHOTOS[0])).toEqual({
        restoredRows: 1,
        movedLinkRows: 0,
        clearedAssignments: [
          {
            entity: 'photo',
            id: PHOTOS[0],
            column: 'wall_id',
            trashedIn: { entity: 'wall', id: WALL },
          },
        ],
      });
      expect(storedRow(opened.database, 'photo', PHOTOS[0])).toMatchObject({
        deleted_at: null,
        wall_id: null,
        room_id: ROOM,
      });
    });

    it('refuses a missing or trashed Photo, and an ID that is no string before any SQL', () => {
      trashRow(context, 'photo', PHOTOS[1]);
      expect(databaseErrorOf(() => photos.countCascade(PHOTOS[1])).detail).toEqual({
        code: 'entity-deleted',
        entity: 'photo',
        id: PHOTOS[1],
      });
      expect(databaseErrorOf(() => photos.moveToTrash(id('ff'))).detail).toMatchObject({
        code: 'entity-not-found',
      });
      expect(databaseErrorOf(() => photos.restore(PHOTOS[2])).detail).toMatchObject({
        code: 'entity-not-found',
      });
      const readings = clock.readings.length;
      for (const [, badId] of NON_STRING_IDS) {
        for (const run of [photos.countCascade, photos.moveToTrash, photos.restore]) {
          expect(rejectionOf(() => run(badId as string)).code).toBe('invalidId');
        }
      }
      expect(clock.readings.length).toBe(readings);
    });

    it('lets purgeGroup take a Photo group as it is', () => {
      const { database: db } = opened;
      insertRow(db, 'annotation', annotationRow(id('h1'), PHOTOS[0]));
      photos.moveToTrash(PHOTOS[0]);

      expect(purgeGroup(context, { entity: 'photo', id: PHOTOS[0] })).toEqual({
        filePaths: [`photo/${PHOTOS[0]}.jpg`],
        purgedRows: 2,
        clearedRows: 0,
      });
      expect(storedRow(db, 'photo', PHOTOS[0])).toBeUndefined();
      expect(sync('wall', WALL)).toEqual(ACTIVE);
    });
  });
});
