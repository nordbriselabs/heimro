/**
 * `purgeGroup` (#337; ADR-0026, points 2 and 3, "Tests that prove it"): one trash group is deleted
 * for good in one transaction, exactly its members, and every refusal or failure leaves the
 * database as it was. Groups are built by hand (`src/testing/trash-seed.ts`); synthetic data only.
 */
import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { DatabaseError } from '../database/errors';
import { SYNCED_ENTITIES, type SyncedEntity } from '../sync';
import { openMigratedDatabase, type MigratedTestDatabase } from '../testing/migrated-database';
import {
  databaseErrorOf,
  rejectionOf,
  steppingClock,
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
  moveToTrash,
  photoRow,
  propertyRow,
  roomRow,
  setColumn,
  settingRow,
  storedRow,
  storedState,
  TRASHED_AT,
  wallRow,
} from '../testing/trash-seed';
import { PURGE_TABLE_ORDER, purgeGroup, type PurgeGroupRoot } from './purge-group';
import type { WriteContext } from './transaction';

// Synthetic IDs, lowercase UUID v7 in form.
const id = (suffix: string): string => `019a8f3c-5e2b-7d41-9c3a-${suffix.padStart(12, '0')}`;
const PROPERTY_A = id('a1');
const PROPERTY_B = id('b1');
const FLOOR_A = id('a2');
const FLOOR_B = id('b2');
const ROOM_A = id('a3');
const ROOM_B = id('b3');
const WALL_A = id('a4');
const PHOTO_A = id('a5');
const PHOTO_B = id('b5');
const PHOTO_C = id('c5');

describe('purgeGroup', () => {
  let opened: MigratedTestDatabase;
  let clock: SteppingClock;
  let context: WriteContext;

  /** The time of the latest write transaction: the purge's `writer.now`. */
  const purgeTime = (): number => {
    const time = clock.readings.at(-1);
    if (time === undefined) throw new Error('no transaction has read the clock');
    return time;
  };

  /** Seeds Property A (floor, room, wall) and Property B (floor, room), all active. */
  function seedTwoProperties(): void {
    const { database: db } = opened;
    insertRow(db, 'property', propertyRow(PROPERTY_A));
    insertRow(db, 'floor', floorRow(FLOOR_A, PROPERTY_A));
    insertRow(db, 'room', roomRow(ROOM_A, FLOOR_A));
    insertRow(db, 'wall', wallRow(WALL_A, ROOM_A));
    insertRow(db, 'property', propertyRow(PROPERTY_B));
    insertRow(db, 'floor', floorRow(FLOOR_B, PROPERTY_B));
    insertRow(db, 'room', roomRow(ROOM_B, FLOOR_B));
  }

  /** Moves each `[table, id]` into the group `marker`. */
  function trashGroup(marker: string, rows: readonly (readonly [SyncedEntity, string])[]): void {
    for (const [table, rowId] of rows) moveToTrash(opened.database, table, rowId, { marker });
  }

  /** The `purge-blocked` error of `purgeGroup(root)`, after checking it wrote nothing. */
  function blockedPurge(root: PurgeGroupRoot): DatabaseError {
    const before = storedState(opened.database);
    const error = databaseErrorOf(() => purgeGroup(context, root));
    expect(storedState(opened.database)).toEqual(before);
    return error;
  }

  const exists = (table: SyncedEntity, rowId: string): boolean =>
    storedRow(opened.database, table, rowId) !== undefined;

  beforeEach(() => {
    opened = openMigratedDatabase();
    clock = steppingClock();
    context = { db: opened.database, clock, deviceId: opened.deviceId };
    seedTwoProperties();
  });

  afterEach(() => {
    opened.client.close();
  });

  it('lists every synced table once in its delete order', () => {
    expect([...PURGE_TABLE_ORDER].sort()).toEqual([...SYNCED_ENTITIES].sort());
  });

  it('purges a Property with its own cover photo, leaves first, and returns the file path', () => {
    const { database: db } = opened;
    insertRow(
      db,
      'photo',
      photoRow(PHOTO_A, { propertyId: PROPERTY_A, roomId: ROOM_A, wallId: WALL_A }),
    );
    setColumn(db, 'property', PROPERTY_A, 'cover_photo_id', PHOTO_A);
    trashGroup(PROPERTY_A, [
      ['property', PROPERTY_A],
      ['floor', FLOOR_A],
      ['room', ROOM_A],
      ['wall', WALL_A],
      ['photo', PHOTO_A],
    ]);
    const otherProperty = storedState(db)['property']?.filter(
      (row) => (row as { id: string }).id === PROPERTY_B,
    );

    const outcome = purgeGroup(context, { entity: 'property', id: PROPERTY_A });

    expect(outcome).toEqual({
      filePaths: [`photo/${PHOTO_A}.jpg`],
      purgedRows: 5,
      clearedRows: 0,
    });
    const now = purgeTime();
    expect(loggedChanges(db)).toEqual(
      (
        [
          ['photo', PHOTO_A],
          ['wall', WALL_A],
          ['room', ROOM_A],
          ['floor', FLOOR_A],
          ['property', PROPERTY_A],
        ] as const
      ).map(([entity, entityId]) => ({
        entity,
        entity_id: entityId,
        op: 'purge',
        changed_fields: null,
        changed_at: now,
      })),
    );
    for (const [table, rowId] of [
      ['property', PROPERTY_A],
      ['floor', FLOOR_A],
      ['room', ROOM_A],
      ['wall', WALL_A],
      ['photo', PHOTO_A],
    ] as const) {
      expect(exists(table, rowId)).toBe(false);
    }
    expect(storedState(db)['property']).toEqual(otherProperty);
    expect(exists('room', ROOM_B)).toBe(true);
    // SQLite resets the pragma at COMMIT, so the connection checks foreign keys right away again.
    expect(db.all(sql`PRAGMA defer_foreign_keys`)).toEqual([{ defer_foreign_keys: 0 }]);
  });

  it('clears the label photo link of an active Material when the photo is purged alone', () => {
    const { database: db } = opened;
    insertRow(db, 'photo', photoRow(PHOTO_A, { propertyId: PROPERTY_A, roomId: ROOM_A }));
    insertRow(db, 'material', materialRow(id('a6'), ROOM_A, PHOTO_A));
    trashGroup(PHOTO_A, [['photo', PHOTO_A]]);
    const material = storedRow(db, 'material', id('a6'));

    const outcome = purgeGroup(context, { entity: 'photo', id: PHOTO_A });

    const now = purgeTime();
    expect(outcome).toEqual({ filePaths: [`photo/${PHOTO_A}.jpg`], purgedRows: 1, clearedRows: 1 });
    expect(storedRow(db, 'material', id('a6'))).toEqual({
      ...material,
      label_photo_id: null,
      updated_at: now,
    });
    expect(loggedChanges(db)).toEqual([
      {
        entity: 'material',
        entity_id: id('a6'),
        op: 'update',
        changed_fields: '["label_photo_id"]',
        changed_at: now,
      },
      { entity: 'photo', entity_id: PHOTO_A, op: 'purge', changed_fields: null, changed_at: now },
    ]);
  });

  // Damaged data: under #104 question 2 (c) a Contact linked across Properties is made global.
  it('clears links from another Property to a purged Contact and keeps the vendor text', () => {
    const { database: db } = opened;
    const contact = id('a7');
    const device = id('b8');
    const document = id('b9');
    insertRow(db, 'contact', contactRow(contact, PROPERTY_A));
    insertRow(db, 'device', deviceRow(device, { propertyId: PROPERTY_B }, contact));
    insertRow(db, 'document', documentRow(document, { propertyId: PROPERTY_B }, contact));
    trashGroup(PROPERTY_A, [
      ['property', PROPERTY_A],
      ['floor', FLOOR_A],
      ['room', ROOM_A],
      ['wall', WALL_A],
      ['contact', contact],
    ]);
    const storedDevice = storedRow(db, 'device', device);
    const storedDocument = storedRow(db, 'document', document);

    const outcome = purgeGroup(context, { entity: 'property', id: PROPERTY_A });

    const now = purgeTime();
    expect(outcome).toEqual({ filePaths: [], purgedRows: 5, clearedRows: 2 });
    expect(storedRow(db, 'device', device)).toEqual({
      ...storedDevice,
      contact_id: null,
      updated_at: now,
    });
    expect(storedRow(db, 'document', document)).toEqual({
      ...storedDocument,
      contact_id: null,
      vendor: 'Synthetic vendor',
      updated_at: now,
    });
    expect(exists('contact', contact)).toBe(false);
  });

  it('clears room_id and wall_id of a photo trashed before its Room, in one update entry', () => {
    const { database: db } = opened;
    insertRow(
      db,
      'photo',
      photoRow(PHOTO_A, { propertyId: PROPERTY_A, roomId: ROOM_A, wallId: WALL_A }),
    );
    moveToTrash(db, 'photo', PHOTO_A, { marker: PHOTO_A, deletedAt: TRASHED_AT - 60_000 });
    trashGroup(ROOM_A, [
      ['room', ROOM_A],
      ['wall', WALL_A],
    ]);
    const photo = storedRow(db, 'photo', PHOTO_A);

    const outcome = purgeGroup(context, { entity: 'room', id: ROOM_A });

    const now = purgeTime();
    expect(outcome).toEqual({ filePaths: [], purgedRows: 2, clearedRows: 1 });
    // Still in its own group, with its own deletion time: its due date does not move.
    expect(storedRow(db, 'photo', PHOTO_A)).toEqual({
      ...photo,
      room_id: null,
      wall_id: null,
      updated_at: now,
    });
    expect(loggedChanges(db)[0]).toEqual({
      entity: 'photo',
      entity_id: PHOTO_A,
      op: 'update',
      changed_fields: '["room_id","wall_id"]',
      changed_at: now,
    });
  });

  it.each([
    ['its own root', WALL_A, WALL_A],
    ['no marker (a group of its own)', null, WALL_A],
  ])(
    'blocks a Room while its Wall, trashed before with %s, is in the trash',
    (_case, marker, expectedRoot) => {
      const { database: db } = opened;
      moveToTrash(db, 'wall', WALL_A, { marker });
      trashGroup(ROOM_A, [['room', ROOM_A]]);

      const error = blockedPurge({ entity: 'room', id: ROOM_A });

      expect(error.detail).toEqual({
        code: 'purge-blocked',
        entity: 'room',
        id: ROOM_A,
        reference: { entity: 'wall', column: 'room_id' },
        blockedBy: { state: 'trashed', entity: 'wall', id: expectedRoot },
      });
      purgeGroup(context, { entity: 'wall', id: WALL_A });
      expect(purgeGroup(context, { entity: 'room', id: ROOM_A }).purgedRows).toBe(1);
      expect(exists('room', ROOM_A)).toBe(false);
    },
  );

  it('blocks photo B while the alignment A↔B in A’s group is in the trash, and purges A', () => {
    const { database: db } = opened;
    const alignment = id('ab');
    insertRow(db, 'photo', photoRow(PHOTO_A, { propertyId: PROPERTY_A, wallId: null }));
    insertRow(db, 'photo', photoRow(PHOTO_B, { propertyId: PROPERTY_A }));
    insertRow(db, 'photo_alignment', alignmentRow(alignment, PHOTO_A, PHOTO_B));
    trashGroup(PHOTO_A, [
      ['photo', PHOTO_A],
      ['photo_alignment', alignment],
    ]);
    moveToTrash(db, 'photo', PHOTO_B, { marker: PHOTO_B, deletedAt: TRASHED_AT + 60_000 });

    const error = blockedPurge({ entity: 'photo', id: PHOTO_B });

    // The dialog names the group the blocking row belongs to, never the link row itself.
    expect(error.detail).toEqual({
      code: 'purge-blocked',
      entity: 'photo',
      id: PHOTO_B,
      reference: { entity: 'photo_alignment', column: 'overlay_photo_id' },
      blockedBy: { state: 'trashed', entity: 'photo', id: PHOTO_A },
    });
    expect(purgeGroup(context, { entity: 'photo', id: PHOTO_A })).toEqual({
      filePaths: [`photo/${PHOTO_A}.jpg`],
      purgedRows: 2,
      clearedRows: 0,
    });
    expect(exists('photo', PHOTO_B)).toBe(true);
    expect(purgeGroup(context, { entity: 'photo', id: PHOTO_B }).purgedRows).toBe(1);
  });

  it('purges only its own group when another group has the same deleted_at', () => {
    const { database: db } = opened;
    insertRow(db, 'photo', photoRow(PHOTO_A, { propertyId: PROPERTY_B, roomId: ROOM_B }));
    insertRow(db, 'photo', photoRow(PHOTO_B, { propertyId: PROPERTY_B, roomId: ROOM_B }));
    moveToTrash(db, 'photo', PHOTO_A, { marker: PHOTO_A });
    moveToTrash(db, 'photo', PHOTO_B, { marker: PHOTO_B });
    const photoB = storedRow(db, 'photo', PHOTO_B);

    expect(purgeGroup(context, { entity: 'photo', id: PHOTO_A }).purgedRows).toBe(1);

    expect(exists('photo', PHOTO_A)).toBe(false);
    expect(storedRow(db, 'photo', PHOTO_B)).toEqual(photoB);
  });

  it('purges a link row trashed through its second parent with that parent only', () => {
    const { database: db } = opened;
    const event = id('e1');
    const link = id('e2');
    insertRow(db, 'event', eventRow(event, PROPERTY_A));
    insertRow(db, 'photo', photoRow(PHOTO_A, { propertyId: PROPERTY_A }));
    insertRow(db, 'event_photo', eventPhotoRow(link, event, PHOTO_A));
    trashGroup(PHOTO_A, [
      ['photo', PHOTO_A],
      ['event_photo', link],
    ]);
    moveToTrash(db, 'event', event, { marker: event, deletedAt: TRASHED_AT + 60_000 });

    // The event's group waits: the link row in the photo's group still names the event.
    expect(blockedPurge({ entity: 'event', id: event }).detail).toMatchObject({
      reference: { entity: 'event_photo', column: 'event_id' },
      blockedBy: { state: 'trashed', entity: 'photo', id: PHOTO_A },
    });
    expect(purgeGroup(context, { entity: 'photo', id: PHOTO_A }).purgedRows).toBe(2);
    expect(exists('event_photo', link)).toBe(false);
    expect(exists('event', event)).toBe(true);
    expect(purgeGroup(context, { entity: 'event', id: event }).purgedRows).toBe(1);
  });

  it('blocks a group while an active row holds a NOT NULL reference into it', () => {
    moveToTrash(opened.database, 'room', ROOM_A, { marker: ROOM_A });

    expect(blockedPurge({ entity: 'room', id: ROOM_A }).detail).toEqual({
      code: 'purge-blocked',
      entity: 'room',
      id: ROOM_A,
      reference: { entity: 'wall', column: 'room_id' },
      blockedBy: { state: 'active', entity: 'wall', id: WALL_A },
    });
  });

  it('blocks a group while an active row is assigned to a member', () => {
    const { database: db } = opened;
    insertRow(db, 'photo', photoRow(PHOTO_A, { propertyId: PROPERTY_B, roomId: ROOM_B }));
    moveToTrash(db, 'room', ROOM_B, { marker: ROOM_B });

    expect(blockedPurge({ entity: 'room', id: ROOM_B }).detail).toMatchObject({
      reference: { entity: 'photo', column: 'room_id' },
      blockedBy: { state: 'active', entity: 'photo', id: PHOTO_A },
    });
  });

  it('clears links between annotations across the group edge and keeps chains inside it', () => {
    const { database: db } = opened;
    const [inside, source, measurement, outside] = [id('d1'), id('d2'), id('d3'), id('d4')];
    insertRow(db, 'photo', photoRow(PHOTO_A, { propertyId: PROPERTY_B }));
    insertRow(db, 'photo', photoRow(PHOTO_B, { propertyId: PROPERTY_B }));
    insertRow(db, 'annotation', annotationRow(source, PHOTO_A));
    insertRow(db, 'annotation', annotationRow(inside, PHOTO_A, source));
    insertRow(db, 'measurement', measurementRow(measurement, inside));
    insertRow(db, 'annotation', annotationRow(outside, PHOTO_B, inside));
    trashGroup(PHOTO_A, [
      ['photo', PHOTO_A],
      ['annotation', inside],
      ['annotation', source],
      ['measurement', measurement],
    ]);

    const outcome = purgeGroup(context, { entity: 'photo', id: PHOTO_A });

    expect(outcome).toMatchObject({ purgedRows: 4, clearedRows: 1 });
    expect(storedRow(db, 'annotation', outside)).toMatchObject({
      source_annotation_id: null,
      updated_at: purgeTime(),
    });
    expect(loggedChanges(db).map(({ entity, op }) => `${op} ${entity}`)).toEqual([
      'update annotation',
      'purge measurement',
      'purge annotation',
      'purge annotation',
      'purge photo',
    ]);
  });

  it('clears an assignment and a link from rows trashed in other groups', () => {
    const { database: db } = opened;
    const contact = id('c7');
    const document = id('c9');
    insertRow(db, 'contact', contactRow(contact));
    insertRow(db, 'document', documentRow(document, { propertyId: PROPERTY_B, roomId: ROOM_B }));
    insertRow(
      db,
      'device',
      deviceRow(id('c8'), { propertyId: PROPERTY_B, roomId: ROOM_B }, contact),
    );
    moveToTrash(db, 'document', document, { marker: document });
    moveToTrash(db, 'device', id('c8'), { marker: id('c8') });
    moveToTrash(db, 'room', ROOM_B, { marker: ROOM_B });
    moveToTrash(db, 'contact', contact, { marker: contact });

    expect(purgeGroup(context, { entity: 'room', id: ROOM_B }).clearedRows).toBe(2);
    expect(purgeGroup(context, { entity: 'contact', id: contact }).clearedRows).toBe(1);

    expect(storedRow(db, 'document', document)).toMatchObject({
      room_id: null,
      deleted_at: TRASHED_AT,
    });
    expect(storedRow(db, 'device', id('c8'))).toMatchObject({
      room_id: null,
      contact_id: null,
      deleted_at: TRASHED_AT,
      trash_group_id: id('c8'),
    });
  });

  it('returns each stored path once, sorted, also when two members share one', () => {
    const { database: db } = opened;
    const shared = 'photo/shared.jpg';
    insertRow(db, 'photo', photoRow(PHOTO_B, { propertyId: PROPERTY_A }, shared));
    insertRow(db, 'photo', photoRow(PHOTO_A, { propertyId: PROPERTY_A }, shared));
    insertRow(db, 'document', documentRow(id('f1'), { propertyId: PROPERTY_A }));
    trashGroup(PROPERTY_A, [
      ['property', PROPERTY_A],
      ['floor', FLOOR_A],
      ['room', ROOM_A],
      ['wall', WALL_A],
      ['photo', PHOTO_A],
      ['photo', PHOTO_B],
      ['document', id('f1')],
    ]);

    expect(purgeGroup(context, { entity: 'property', id: PROPERTY_A }).filePaths).toEqual([
      `document/${id('f1')}.pdf`,
      shared,
    ]);
  });

  describe('groups of their own (robust reading)', () => {
    it.each([
      ['its own id', (rowId: string) => rowId],
      ['no marker', () => null],
    ])('purges a trashed setting with %s as a group of one', (_case, marker) => {
      const { database: db } = opened;
      const setting = id('5e');
      insertRow(db, 'setting', settingRow(setting));
      moveToTrash(db, 'setting', setting, { marker: marker(setting) });

      expect(purgeGroup(context, { entity: 'setting', id: setting })).toEqual({
        filePaths: [],
        purgedRows: 1,
        clearedRows: 0,
      });
      expect(exists('setting', setting)).toBe(false);
    });

    it('purges only the row when its marker names no root, not the rows with the same marker', () => {
      const { database: db } = opened;
      const stale = 'synthetic-stale-group';
      insertRow(db, 'photo', photoRow(PHOTO_A, { propertyId: PROPERTY_B }));
      insertRow(db, 'photo', photoRow(PHOTO_B, { propertyId: PROPERTY_B }));
      moveToTrash(db, 'photo', PHOTO_A, { marker: stale });
      moveToTrash(db, 'photo', PHOTO_B, { marker: stale });

      expect(purgeGroup(context, { entity: 'photo', id: PHOTO_A }).purgedRows).toBe(1);
      expect(exists('photo', PHOTO_B)).toBe(true);
    });

    it('treats a root whose id is stored in a second table as no root', () => {
      const { database: db } = opened;
      insertRow(db, 'photo', photoRow(PHOTO_A, { propertyId: PROPERTY_B }));
      insertRow(db, 'photo', photoRow(PHOTO_B, { propertyId: PROPERTY_B }));
      // Damaged data: the same UUID as an active Contact.
      insertRow(db, 'contact', contactRow(PHOTO_A));
      moveToTrash(db, 'photo', PHOTO_A, { marker: PHOTO_A });
      moveToTrash(db, 'photo', PHOTO_B, { marker: PHOTO_A });

      expect(purgeGroup(context, { entity: 'photo', id: PHOTO_A }).purgedRows).toBe(1);
      expect(exists('photo', PHOTO_B)).toBe(true);
      expect(exists('contact', PHOTO_A)).toBe(true);
      expect(purgeGroup(context, { entity: 'photo', id: PHOTO_B }).purgedRows).toBe(1);
    });

    it('treats a row whose marker names an active row as a group of its own', () => {
      const { database: db } = opened;
      insertRow(db, 'photo', photoRow(PHOTO_A, { propertyId: PROPERTY_B }));
      moveToTrash(db, 'photo', PHOTO_A, { marker: PROPERTY_B });

      expect(purgeGroup(context, { entity: 'photo', id: PHOTO_A }).purgedRows).toBe(1);
      expect(exists('property', PROPERTY_B)).toBe(true);
    });
  });

  describe('a root that is no group root', () => {
    it.each([
      ['no such row', () => PHOTO_C],
      ['an active row', () => PHOTO_A],
      [
        'a member of another group',
        () => {
          moveToTrash(opened.database, 'photo', PHOTO_A, { marker: PROPERTY_A });
          moveToTrash(opened.database, 'property', PROPERTY_A, { marker: PROPERTY_A });
          return PHOTO_A;
        },
      ],
    ])('is refused as entity-not-found for %s, with nothing written', (_case, prepare) => {
      insertRow(opened.database, 'photo', photoRow(PHOTO_A, { propertyId: PROPERTY_A }));
      const rowId = prepare();
      const before = storedState(opened.database);

      const error = databaseErrorOf(() => purgeGroup(context, { entity: 'photo', id: rowId }));

      expect(error.detail).toEqual({ code: 'entity-not-found', entity: 'photo', id: rowId });
      expect(storedState(opened.database)).toEqual(before);
    });

    it('refuses an id that is no string before any statement', () => {
      const rejection = rejectionOf(() =>
        purgeGroup(context, { entity: 'photo', id: sql`1` as unknown as string }),
      );

      expect(rejection.code).toBe('invalidId');
      expect(clock.readings).toEqual([]);
    });

    it('refuses a table that is no synced entity before any statement', () => {
      expect(() =>
        purgeGroup(context, { entity: '__proto__' as SyncedEntity, id: PHOTO_A }),
      ).toThrow('a purge named a table that is no synced entity');
      expect(clock.readings).toEqual([]);
    });
  });

  describe('a failure leaves the group unchanged', () => {
    /** Trashes a group with a cleared link and two members: Room A with its Wall, and a photo. */
    function seedGroupWithClear(): void {
      const { database: db } = opened;
      insertRow(
        db,
        'photo',
        photoRow(PHOTO_A, { propertyId: PROPERTY_A, roomId: ROOM_A, wallId: WALL_A }),
      );
      moveToTrash(db, 'photo', PHOTO_A, { marker: PHOTO_A });
      trashGroup(ROOM_A, [
        ['room', ROOM_A],
        ['wall', WALL_A],
      ]);
    }

    it.each([
      ['the update entry of a clear', "NEW.op = 'update'", 'change_log'],
      ['the purge entry of the first member', "NEW.op = 'purge'", 'change_log'],
    ])('rolls back when writing %s fails', (_case, condition, entity) => {
      seedGroupWithClear();
      const before = storedState(opened.database);
      opened.client.exec(
        `CREATE TEMP TRIGGER fail_purge BEFORE INSERT ON change_log WHEN ${condition}
         BEGIN SELECT RAISE(ABORT, 'synthetic failure'); END`,
      );

      const error = databaseErrorOf(() => purgeGroup(context, { entity: 'room', id: ROOM_A }));

      expect(error.detail).toEqual({
        code: 'write-failed',
        step: 'statement',
        reason: 'error',
        entity,
      });
      expect(storedState(opened.database)).toEqual(before);
    });

    // The safeguard of point 3: the member condition no longer holds when the DELETE runs.
    it('deletes nothing and rolls back when a member left the group before its DELETE', () => {
      seedGroupWithClear();
      const before = storedState(opened.database);
      opened.client.exec(
        `CREATE TEMP TRIGGER move_room AFTER INSERT ON change_log
         WHEN NEW.op = 'purge' AND NEW.entity = 'wall'
         BEGIN UPDATE room SET trash_group_id = 'synthetic-other-group' WHERE id = '${ROOM_A}'; END`,
      );

      const error = databaseErrorOf(() => purgeGroup(context, { entity: 'room', id: ROOM_A }));

      expect(error.detail).toEqual({
        code: 'write-failed',
        step: 'statement',
        reason: 'error',
        entity: 'room',
      });
      expect(storedState(opened.database)).toEqual(before);
    });
  });
});
