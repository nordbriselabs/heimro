/**
 * `TrashRepository.restore` (#1; ADR-0026, point 6, "Tests that prove it"): a restore brings back
 * exactly the group anchored by its marker, clears assignments into other trash groups, moves a
 * link row whose other parent lies in another group, and refuses – with nothing written – when a
 * parent lies in another group or a partial unique index would conflict. Synthetic data only.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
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
  contactRow,
  deviceRow,
  documentRow,
  floorRow,
  insertRow,
  loggedChanges,
  moveToTrash,
  photoRow,
  propertyRow,
  roomRow,
  setColumn,
  storedRow,
  storedState,
  wallRow,
  type LoggedChange,
} from '../testing/trash-seed';
import type { WriteContext } from '../store/transaction';
import {
  createTrashRepository,
  type TrashGroupRoot,
  type TrashRepository,
} from './trash-repository';

// Synthetic IDs, lowercase UUID v7 in form.
const id = (suffix: string): string => `019a8f3c-5e2b-7d41-9c3a-${suffix.padStart(12, '0')}`;
const PROPERTY_A = id('a1');
const FLOOR_A = id('a2');
const ROOM_A = id('a3');
const ROOM_A2 = id('a32');
const WALL_A = id('a4');
const PHOTO_A = id('a5');
const PHOTO_B = id('b5');
const PHOTO_C = id('c5');

describe('TrashRepository.restore', () => {
  let opened: MigratedTestDatabase;
  let clock: SteppingClock;
  let context: WriteContext;
  let trash: TrashRepository;

  const lastTime = (): number => {
    const time = clock.readings.at(-1);
    if (time === undefined) throw new Error('no transaction has read the clock');
    return time;
  };

  const row = (table: SyncedEntity, rowId: string): Record<string, unknown> => {
    const stored = storedRow(opened.database, table, rowId);
    if (stored === undefined) throw new Error(`no ${table} row ${rowId}`);
    return stored;
  };

  const sync = (table: SyncedEntity, rowId: string) => ({
    deleted_at: row(table, rowId)['deleted_at'],
    trash_group_id: row(table, rowId)['trash_group_id'],
  });

  const ACTIVE = { deleted_at: null, trash_group_id: null };

  /** The entries the latest transaction wrote. */
  const entriesOfLastWrite = (): LoggedChange[] =>
    loggedChanges(opened.database).filter((entry) => entry.changed_at === lastTime());

  const update = (entity: string, entityId: string, fields: readonly string[]): LoggedChange => ({
    entity,
    entity_id: entityId,
    op: 'update',
    changed_fields: JSON.stringify(fields),
    changed_at: lastTime(),
  });

  /** The `restore-blocked` detail of `restore(root)`, after checking it wrote nothing. */
  function blockedRestore(root: TrashGroupRoot): unknown {
    const before = storedState(opened.database);
    const error = databaseErrorOf(() => trash.restore(root));
    expect(storedState(opened.database)).toEqual(before);
    return error.detail;
  }

  /** Property A with Floor, Room A (Wall A, Photos A–C on the wall), Room A2, all active. */
  beforeEach(() => {
    opened = openMigratedDatabase();
    clock = steppingClock();
    context = { db: opened.database, clock, deviceId: opened.deviceId };
    trash = createTrashRepository(context);
    const { database: db } = opened;
    insertRow(db, 'property', propertyRow(PROPERTY_A));
    insertRow(db, 'floor', floorRow(FLOOR_A, PROPERTY_A));
    insertRow(db, 'room', roomRow(ROOM_A, FLOOR_A));
    insertRow(db, 'room', roomRow(ROOM_A2, FLOOR_A));
    insertRow(db, 'wall', wallRow(WALL_A, ROOM_A));
    for (const photoId of [PHOTO_A, PHOTO_B, PHOTO_C]) {
      insertRow(
        db,
        'photo',
        photoRow(photoId, { propertyId: PROPERTY_A, roomId: ROOM_A, wallId: WALL_A }),
      );
    }
  });

  afterEach(() => {
    opened.client.close();
  });

  it('restores exactly the group of a Room, with one update entry per row', () => {
    trash.moveToTrash({ entity: 'room', id: ROOM_A });

    const outcome = trash.restore({ entity: 'room', id: ROOM_A });

    expect(outcome).toEqual({ restoredRows: 5, movedLinkRows: 0, clearedAssignments: [] });
    for (const [table, rowId] of [
      ['room', ROOM_A],
      ['wall', WALL_A],
      ['photo', PHOTO_A],
      ['photo', PHOTO_B],
      ['photo', PHOTO_C],
    ] as const) {
      expect(sync(table, rowId)).toEqual(ACTIVE);
      expect(row(table, rowId)['updated_at']).toBe(lastTime());
    }
    const fields = ['deleted_at', 'trash_group_id'];
    expect(entriesOfLastWrite()).toEqual([
      update('photo', PHOTO_A, fields),
      update('photo', PHOTO_B, fields),
      update('photo', PHOTO_C, fields),
      update('wall', WALL_A, fields),
      update('room', ROOM_A, fields),
    ]);
  });

  it('leaves a row the user trashed on its own in the trash, even with the same deleted_at', () => {
    const frozen = { now: () => new Date(Date.parse('2026-12-01T10:00:00.000Z')) };
    const sameTime = createTrashRepository({ ...context, clock: frozen });
    writeOwnGroup('photo', PHOTO_A, { ...context, clock: frozen });
    sameTime.moveToTrash({ entity: 'room', id: ROOM_A });
    expect(row('photo', PHOTO_A)['deleted_at']).toBe(row('room', ROOM_A)['deleted_at']);

    expect(sameTime.restore({ entity: 'room', id: ROOM_A }).restoredRows).toBe(4);

    expect(sync('photo', PHOTO_A)).toEqual({
      deleted_at: Date.parse('2026-12-01T10:00:00.000Z'),
      trash_group_id: PHOTO_A,
    });
    expect(sync('photo', PHOTO_B)).toEqual(ACTIVE);
  });

  it('restores a Photo without its Room and Wall that lie in another group, and says so', () => {
    writeOwnGroup('photo', PHOTO_A);
    trash.moveToTrash({ entity: 'room', id: ROOM_A });
    const roomGroup = ['room', 'wall'].map((table) => storedState(opened.database)[table]);

    const outcome = trash.restore({ entity: 'photo', id: PHOTO_A });

    expect(outcome).toEqual({
      restoredRows: 1,
      movedLinkRows: 0,
      clearedAssignments: [
        {
          entity: 'photo',
          id: PHOTO_A,
          column: 'room_id',
          trashedIn: { entity: 'room', id: ROOM_A },
        },
        {
          entity: 'photo',
          id: PHOTO_A,
          column: 'wall_id',
          trashedIn: { entity: 'room', id: ROOM_A },
        },
      ],
    });
    expect(row('photo', PHOTO_A)).toMatchObject({ ...ACTIVE, room_id: null, wall_id: null });
    expect(entriesOfLastWrite()).toEqual([
      update('photo', PHOTO_A, ['deleted_at', 'room_id', 'trash_group_id', 'wall_id']),
    ]);
    expect(['room', 'wall'].map((table) => storedState(opened.database)[table])).toEqual(roomGroup);
  });

  it('restores a Contact whose Property lies in another group as a global Contact', () => {
    const contact = id('cb');
    insertRow(opened.database, 'contact', contactRow(contact, PROPERTY_A));
    writeOwnGroup('contact', contact);
    trash.moveToTrash({ entity: 'property', id: PROPERTY_A });

    const outcome = trash.restore({ entity: 'contact', id: contact });

    expect(outcome.clearedAssignments).toEqual([
      {
        entity: 'contact',
        id: contact,
        column: 'property_id',
        trashedIn: { entity: 'property', id: PROPERTY_A },
      },
    ]);
    expect(row('contact', contact)).toMatchObject({ ...ACTIVE, property_id: null });
    expect(sync('property', PROPERTY_A)).toEqual({
      deleted_at: row('floor', FLOOR_A)['deleted_at'],
      trash_group_id: PROPERTY_A,
    });
  });

  it('refuses a Device whose Property lies in another group, with nothing written', () => {
    const device = id('cd');
    insertRow(opened.database, 'device', deviceRow(device, { propertyId: PROPERTY_A }));
    writeOwnGroup('device', device);
    trash.moveToTrash({ entity: 'property', id: PROPERTY_A });

    expect(blockedRestore({ entity: 'device', id: device })).toEqual({
      code: 'restore-blocked',
      entity: 'device',
      id: device,
      reference: { entity: 'device', column: 'property_id' },
      blockedBy: { state: 'trashed', entity: 'property', id: PROPERTY_A },
    });
  });

  describe('an alignment between photo A, trashed first, and photo B, trashed later', () => {
    const ALIGNMENT = id('d1');

    beforeEach(() => {
      const { database: db } = opened;
      insertRow(db, 'photo_alignment', alignmentRow(ALIGNMENT, PHOTO_A, PHOTO_B));
      moveToTrash(db, 'photo', PHOTO_A, { marker: PHOTO_A });
      moveToTrash(db, 'photo_alignment', ALIGNMENT, { marker: PHOTO_A });
    });

    it('restores A, moves the alignment to B’s group, and brings it back with B', () => {
      moveToTrash(opened.database, 'photo', PHOTO_B, { marker: PHOTO_B });
      const alignmentDeletedAt = row('photo_alignment', ALIGNMENT)['deleted_at'];

      expect(trash.restore({ entity: 'photo', id: PHOTO_A })).toEqual({
        restoredRows: 1,
        movedLinkRows: 1,
        clearedAssignments: [],
      });

      expect(sync('photo', PHOTO_A)).toEqual(ACTIVE);
      expect(sync('photo_alignment', ALIGNMENT)).toEqual({
        deleted_at: alignmentDeletedAt,
        trash_group_id: PHOTO_B,
      });
      expect(entriesOfLastWrite()).toEqual([
        update('photo_alignment', ALIGNMENT, ['trash_group_id']),
        update('photo', PHOTO_A, ['deleted_at', 'trash_group_id']),
      ]);

      expect(trash.restore({ entity: 'photo', id: PHOTO_B }).restoredRows).toBe(2);
      expect(sync('photo_alignment', ALIGNMENT)).toEqual(ACTIVE);
    });

    it('refuses A while B’s group has no root, with nothing written', () => {
      moveToTrash(opened.database, 'photo', PHOTO_B, { marker: null });

      expect(blockedRestore({ entity: 'photo', id: PHOTO_A })).toEqual({
        code: 'restore-blocked',
        entity: 'photo',
        id: PHOTO_A,
        reference: { entity: 'photo_alignment', column: 'overlay_photo_id' },
        blockedBy: { state: 'trashed', entity: 'photo', id: PHOTO_B },
      });
    });

    it('refuses an alignment trashed alone while both photos lie in other groups', () => {
      moveToTrash(opened.database, 'photo_alignment', ALIGNMENT, { marker: ALIGNMENT });
      moveToTrash(opened.database, 'photo', PHOTO_B, { marker: PHOTO_B });

      expect(blockedRestore({ entity: 'photo_alignment', id: ALIGNMENT })).toEqual({
        code: 'restore-blocked',
        entity: 'photo_alignment',
        id: ALIGNMENT,
        reference: { entity: 'photo_alignment', column: 'base_photo_id' },
        blockedBy: { state: 'trashed', entity: 'photo', id: PHOTO_A },
      });
    });
  });

  it('restores a group of its own without a marker and does not list trash_group_id', () => {
    moveToTrash(opened.database, 'photo', PHOTO_C, { marker: null });

    expect(trash.restore({ entity: 'photo', id: PHOTO_C }).restoredRows).toBe(1);

    expect(sync('photo', PHOTO_C)).toEqual(ACTIVE);
    expect(entriesOfLastWrite()).toEqual([update('photo', PHOTO_C, ['deleted_at'])]);
  });

  it('clears the cover photo of a restored Property when the photo lies in another group', () => {
    setColumn(opened.database, 'property', PROPERTY_A, 'cover_photo_id', PHOTO_A);
    writeOwnGroup('photo', PHOTO_A);
    trash.moveToTrash({ entity: 'property', id: PROPERTY_A });

    const outcome = trash.restore({ entity: 'property', id: PROPERTY_A });

    expect(outcome.clearedAssignments).toEqual([]);
    expect(row('property', PROPERTY_A)).toMatchObject({ ...ACTIVE, cover_photo_id: null });
    expect(entriesOfLastWrite()).toContainEqual(
      update('property', PROPERTY_A, ['cover_photo_id', 'deleted_at', 'trash_group_id']),
    );
    expect(sync('photo', PHOTO_A)).toEqual({
      deleted_at: clock.readings[0],
      trash_group_id: PHOTO_A,
    });
  });

  it('keeps the cover photo of a restored Property when the photo comes back with it', () => {
    setColumn(opened.database, 'property', PROPERTY_A, 'cover_photo_id', PHOTO_A);
    trash.moveToTrash({ entity: 'property', id: PROPERTY_A });

    trash.restore({ entity: 'property', id: PROPERTY_A });

    expect(row('property', PROPERTY_A)).toMatchObject({ ...ACTIVE, cover_photo_id: PHOTO_A });
  });

  it('refuses a reminder whose Document has another active reminder, naming that row', () => {
    const { database: db } = opened;
    const document = id('ce');
    const trashed = id('cf');
    const active = id('d0');
    insertRow(db, 'document', documentRow(document, { propertyId: PROPERTY_A }));
    insertRow(db, 'reminder', { id: trashed, document_id: document, remind_at: '2027-01-01' });
    moveToTrash(db, 'reminder', trashed, { marker: trashed });
    insertRow(db, 'reminder', { id: active, document_id: document, remind_at: '2027-02-01' });

    expect(blockedRestore({ entity: 'reminder', id: trashed })).toEqual({
      code: 'restore-blocked',
      entity: 'reminder',
      id: trashed,
      reference: null,
      blockedBy: { state: 'active', entity: 'reminder', id: active },
    });
  });

  it('refuses a root that is missing, active or a member of another group', () => {
    trash.moveToTrash({ entity: 'room', id: ROOM_A });
    const before = storedState(opened.database);
    for (const root of [
      { entity: 'room', id: id('ff') },
      { entity: 'room', id: ROOM_A2 },
      { entity: 'wall', id: WALL_A },
    ] as const) {
      expect(databaseErrorOf(() => trash.restore(root)).detail).toEqual({
        code: 'entity-not-found',
        ...root,
      });
    }
    expect(storedState(opened.database)).toEqual(before);
  });

  it('refuses a table that is no synced entity and an ID that is no string, before any SQL', () => {
    const readings = clock.readings.length;
    const notATable = { entity: 'change_log', id: ROOM_A } as unknown as TrashGroupRoot;
    expect(() => trash.restore(notATable)).toThrow('no synced entity');
    const badId = { entity: 'room', id: 7 } as unknown as TrashGroupRoot;
    expect(rejectionOf(() => trash.restore(badId)).code).toBe('invalidId');
    expect(clock.readings.length).toBe(readings);
  });

  it('rolls the whole restore back when a change_log entry fails, markers included', () => {
    trash.moveToTrash({ entity: 'room', id: ROOM_A });
    const before = storedState(opened.database);
    failChangeLogInserts(opened.client);

    const error = databaseErrorOf(() => trash.restore({ entity: 'room', id: ROOM_A }));

    expect(error.detail).toMatchObject({ code: 'write-failed' });
    expect(storedState(opened.database)).toEqual(before);
  });

  /** Trashes the one row `rowId` as a group of its own, through the write path. */
  function writeOwnGroup(table: SyncedEntity, rowId: string, on: WriteContext = context): void {
    trashRow(on, table, rowId);
  }
});
