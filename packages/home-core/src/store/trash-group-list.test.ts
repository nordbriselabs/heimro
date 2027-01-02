/**
 * `listTrashGroupsForScreen` and `TrashRepository.listGroups` (#186): every trash group with its
 * root, `deleted_at`, counts per table and a label, newest first. On real SQLite and on the
 * expo-sqlite stand-in. Synthetic data only.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setUpConnection } from '../database/connection';
import { runMigrations } from '../migrations/runner';
import { createTrashRepository, type TrashRepository } from '../repositories/trash-repository';
import { openExpoLikeDatabase } from '../testing/expo-like-database';
import { openMigratedDatabase, type MigratedTestDatabase } from '../testing/migrated-database';
import { databaseErrorOf, steppingClock } from '../testing/repository-test-kit';
import {
  contactRow,
  deviceRow,
  documentRow,
  eventRow,
  floorRow,
  insertRow,
  moveToTrash,
  photoRow,
  propertyRow,
  roomRow,
  SEEDED_AT,
  setColumn,
  TRASHED_AT,
  wallRow,
} from '../testing/trash-seed';
import { ensureDeviceId } from './device-id';
import { describeTrashGroup } from './trash-group-summary';
import { listTrashGroupsForScreen, readTrashGroupLabel } from './trash-group-list';

const id = (suffix: string): string => `019a8f3c-5e2b-7d41-9c3a-${suffix.padStart(12, '0')}`;
const PROPERTY = id('a1');
const FLOOR = id('a2');
const ROOM = id('a3');
const WALL_A = id('a4');
const WALL_B = id('b4');
const PHOTO_ON_WALL = id('a5');
const LONE_PHOTO = id('b5');
const DOCUMENT = id('a6');
const CONTACT = id('c1');

describe('listTrashGroupsForScreen', () => {
  let opened: MigratedTestDatabase;
  let trash: TrashRepository;

  beforeEach(() => {
    opened = openMigratedDatabase();
    const { database: db } = opened;
    insertRow(db, 'property', { ...propertyRow(PROPERTY), name: 'Haus am See' });
    insertRow(db, 'floor', { ...floorRow(FLOOR, PROPERTY), name: 'OG' });
    insertRow(db, 'room', { ...roomRow(ROOM, FLOOR), name: 'Küche' });
    insertRow(db, 'wall', { ...wallRow(WALL_A, ROOM), name: 'Nordwand' });
    insertRow(db, 'wall', { ...wallRow(WALL_B, ROOM), name: 'Südwand' });
    insertRow(
      db,
      'photo',
      photoRow(PHOTO_ON_WALL, { propertyId: PROPERTY, roomId: ROOM, wallId: WALL_A }),
    );
    insertRow(db, 'photo', {
      ...photoRow(LONE_PHOTO, { propertyId: PROPERTY }),
      stage: 'before_plaster',
      taken_at: 1_700_000_000_000,
    });
    insertRow(db, 'document', documentRow(DOCUMENT, { propertyId: PROPERTY, roomId: ROOM }));
    insertRow(db, 'contact', contactRow(CONTACT, PROPERTY));
    trash = createTrashRepository({
      db: opened.database,
      clock: steppingClock(),
      deviceId: opened.deviceId,
    });
  });

  afterEach(() => {
    opened.client.close();
  });

  it('returns an empty list for an empty trash', () => {
    expect(listTrashGroupsForScreen(opened.database)).toEqual([]);
  });

  it('lists a room with its walls as one group, labelled with the room name', () => {
    trash.moveToTrash({ entity: 'room', id: ROOM });

    const groups = listTrashGroupsForScreen(opened.database);

    expect(groups).toHaveLength(1);
    expect(groups[0]).toEqual({
      ...describeTrashGroup(opened.database, { entity: 'room', id: ROOM }),
      label: { kind: 'name', name: 'Küche' },
    });
    expect(groups[0]?.counts).toMatchObject({ room: 1, wall: 2, photo: 1, document: 1 });
  });

  it('lists a photo trashed on its own before its wall as a group of its own', () => {
    trash.moveToTrash({ entity: 'photo', id: PHOTO_ON_WALL });
    trash.moveToTrash({ entity: 'wall', id: WALL_A });

    const groups = listTrashGroupsForScreen(opened.database);

    expect(groups.map((group) => group.root)).toEqual([
      { entity: 'wall', id: WALL_A },
      { entity: 'photo', id: PHOTO_ON_WALL },
    ]);
    expect(groups[0]).toMatchObject({
      counts: { wall: 1 },
      label: { kind: 'name', name: 'Nordwand' },
    });
    expect(groups[1]).toMatchObject({
      counts: { photo: 1 },
      label: { kind: 'photo', stage: 'shell', takenAt: SEEDED_AT },
    });
  });

  it('orders newest first, groups without a readable deleted_at last', () => {
    moveToTrash(opened.database, 'photo', LONE_PHOTO, {
      marker: LONE_PHOTO,
      deletedAt: TRASHED_AT,
    });
    moveToTrash(opened.database, 'contact', CONTACT, {
      marker: CONTACT,
      deletedAt: TRASHED_AT + 1,
    });
    moveToTrash(opened.database, 'floor', FLOOR, { marker: null, deletedAt: TRASHED_AT + 2 });
    moveToTrash(opened.database, 'property', PROPERTY, { marker: PROPERTY });
    opened.client.prepare("UPDATE property SET deleted_at = 'damaged' WHERE id = ?").run(PROPERTY);

    const groups = listTrashGroupsForScreen(opened.database);

    expect(groups.map((group) => [group.root.entity, group.deletedAt, group.label])).toEqual([
      ['floor', TRASHED_AT + 2, { kind: 'name', name: 'OG' }],
      ['contact', TRASHED_AT + 1, { kind: 'name', name: 'Synthetic contact' }],
      ['photo', TRASHED_AT, { kind: 'photo', stage: 'before_plaster', takenAt: 1_700_000_000_000 }],
      ['property', null, { kind: 'name', name: 'Haus am See' }],
    ]);
  });

  it('labels a device and a contact with the name, a document with the title (#470)', () => {
    const device = id('d1');
    insertRow(opened.database, 'device', {
      ...deviceRow(device, { propertyId: PROPERTY }),
      name: 'Heizung',
    });
    setColumn(opened.database, 'contact', CONTACT, 'name', 'Erika Beispiel');
    setColumn(opened.database, 'contact', CONTACT, 'company', 'Beispiel GmbH');
    setColumn(opened.database, 'document', DOCUMENT, 'title', 'Rechnung Heizung');
    trash.moveToTrash({ entity: 'device', id: device });
    trash.moveToTrash({ entity: 'contact', id: CONTACT });
    trash.moveToTrash({ entity: 'document', id: DOCUMENT });

    expect(
      listTrashGroupsForScreen(opened.database).map((group) => [group.root.entity, group.label]),
    ).toEqual([
      ['document', { kind: 'name', name: 'Rechnung Heizung' }],
      ['contact', { kind: 'name', name: 'Erika Beispiel' }],
      ['device', { kind: 'name', name: 'Heizung' }],
    ]);
  });

  it('has no label for a table without a name', () => {
    const event = id('e1');
    insertRow(opened.database, 'event', eventRow(event, PROPERTY));
    moveToTrash(opened.database, 'event', event, { marker: event });

    expect(listTrashGroupsForScreen(opened.database)).toMatchObject([{ label: { kind: 'none' } }]);
  });

  it('orders groups with the same deleted_at by the root id', () => {
    moveToTrash(opened.database, 'contact', CONTACT, { marker: CONTACT });
    moveToTrash(opened.database, 'photo', LONE_PHOTO, { marker: LONE_PHOTO });

    expect(listTrashGroupsForScreen(opened.database).map((group) => group.root.id)).toEqual([
      LONE_PHOTO,
      CONTACT,
    ]);
  });

  it('reads a name or taken_at of the wrong type as null', () => {
    moveToTrash(opened.database, 'wall', WALL_B, { marker: WALL_B });
    moveToTrash(opened.database, 'photo', LONE_PHOTO, { marker: LONE_PHOTO });
    opened.client.prepare("UPDATE wall SET name = x'2a' WHERE id = ?").run(WALL_B);
    opened.client.prepare('UPDATE photo SET taken_at = 1.5 WHERE id = ?').run(LONE_PHOTO);

    const labels = listTrashGroupsForScreen(opened.database).map((group) => group.label);

    expect(labels).toEqual(
      expect.arrayContaining([
        { kind: 'name', name: null },
        { kind: 'photo', stage: 'before_plaster', takenAt: null },
      ]),
    );
  });

  it('fails with unknown-enum-value for a stage this version does not know', () => {
    moveToTrash(opened.database, 'photo', LONE_PHOTO, { marker: LONE_PHOTO });
    setColumn(opened.database, 'photo', LONE_PHOTO, 'stage', 'tiled');

    expect(databaseErrorOf(() => listTrashGroupsForScreen(opened.database)).detail).toEqual({
      code: 'unknown-enum-value',
      table: 'photo',
      id: LONE_PHOTO,
      column: 'stage',
    });
  });

  it('turns a driver error into read-failed', () => {
    opened.client.close();

    expect(databaseErrorOf(() => listTrashGroupsForScreen(opened.database)).detail).toMatchObject({
      code: 'read-failed',
    });
    // afterEach closes again; better-sqlite3 allows that.
  });

  it('writes nothing', () => {
    trash.moveToTrash({ entity: 'room', id: ROOM });
    const before = opened.client.prepare('SELECT count(*) AS n FROM change_log').get();

    listTrashGroupsForScreen(opened.database);

    expect(opened.client.prepare('SELECT count(*) AS n FROM change_log').get()).toEqual(before);
  });

  it('is what TrashRepository.listGroups returns', () => {
    trash.moveToTrash({ entity: 'photo', id: LONE_PHOTO });
    trash.moveToTrash({ entity: 'room', id: ROOM });

    expect(trash.listGroups()).toEqual(listTrashGroupsForScreen(opened.database));
  });

  describe('readTrashGroupLabel', () => {
    it.each(['property', 'photo', 'document'] as const)(
      'refuses a %s root without a row as entity-not-found',
      (entity) => {
        const missing = id('ff');

        expect(
          databaseErrorOf(() => readTrashGroupLabel(opened.database, { entity, id: missing }))
            .detail,
        ).toEqual({ code: 'entity-not-found', entity, id: missing });
      },
    );
  });
});

describe('listTrashGroupsForScreen on the expo-sqlite stand-in', () => {
  it('leaves no statement active', () => {
    const opened = openExpoLikeDatabase(':memory:');
    try {
      setUpConnection(opened.db);
      const database = runMigrations(opened.db, {
        clock: steppingClock(),
        copyBeforeMigrating: { kind: 'none' },
      }).database;
      if (database === null) throw new Error('the bundled migrations did not run to the end');
      ensureDeviceId(database, () => id('d1'));
      insertRow(database, 'property', propertyRow(PROPERTY));
      insertRow(database, 'floor', floorRow(FLOOR, PROPERTY));
      insertRow(database, 'room', roomRow(ROOM, FLOOR));
      insertRow(database, 'wall', wallRow(WALL_A, ROOM));
      insertRow(database, 'photo', photoRow(LONE_PHOTO, { propertyId: PROPERTY }));
      moveToTrash(database, 'room', ROOM, { marker: ROOM, deletedAt: TRASHED_AT });
      moveToTrash(database, 'wall', WALL_A, { marker: ROOM, deletedAt: TRASHED_AT });
      moveToTrash(database, 'photo', LONE_PHOTO, { marker: LONE_PHOTO, deletedAt: TRASHED_AT + 1 });

      expect(listTrashGroupsForScreen(database)).toEqual([
        {
          root: { entity: 'photo', id: LONE_PHOTO },
          deletedAt: TRASHED_AT + 1,
          counts: { photo: 1 },
          labelPhotos: 0,
          label: { kind: 'photo', stage: 'shell', takenAt: SEEDED_AT },
        },
        {
          root: { entity: 'room', id: ROOM },
          deletedAt: TRASHED_AT,
          counts: { room: 1, wall: 1 },
          labelPhotos: 0,
          label: { kind: 'name', name: 'Bad' },
        },
      ]);
      expect(opened.activeStatements()).toBe(0);
    } finally {
      opened.close();
    }
  });
});
