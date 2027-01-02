/**
 * `describeTrashGroup` and `TrashRepository.describeGroup` (#165): the root's `deleted_at` and
 * the members per table of one trash group, read as `purgeGroup` reads the group. On real SQLite
 * and on the expo-sqlite stand-in. Synthetic data only.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setUpConnection } from '../database/connection';
import { runMigrations } from '../migrations/runner';
import { createTrashRepository } from '../repositories/trash-repository';
import { openExpoLikeDatabase } from '../testing/expo-like-database';
import { openMigratedDatabase, type MigratedTestDatabase } from '../testing/migrated-database';
import {
  databaseErrorOf,
  NON_STRING_IDS,
  rejectionOf,
  steppingClock,
} from '../testing/repository-test-kit';
import {
  documentRow,
  floorRow,
  insertRow,
  moveToTrash,
  photoRow,
  propertyRow,
  roomRow,
  setColumn,
  TRASHED_AT,
  wallRow,
} from '../testing/trash-seed';
import type { SyncedEntity } from '../sync';
import { ensureDeviceId } from './device-id';
import { purgeGroup } from './purge-group';
import { describeTrashGroup } from './trash-group-summary';

const id = (suffix: string): string => `019a8f3c-5e2b-7d41-9c3a-${suffix.padStart(12, '0')}`;
const PROPERTY = id('a1');
const FLOOR = id('a2');
const ROOM = id('a3');
const WALL = id('a4');
const PHOTO_A = id('a5');
const PHOTO_B = id('b5');
const DOCUMENT = id('a6');
const LONE_PHOTO = id('c5');

describe('describeTrashGroup', () => {
  let opened: MigratedTestDatabase;

  beforeEach(() => {
    opened = openMigratedDatabase();
    const { database: db } = opened;
    insertRow(db, 'property', propertyRow(PROPERTY));
    insertRow(db, 'floor', floorRow(FLOOR, PROPERTY));
    insertRow(db, 'room', roomRow(ROOM, FLOOR));
    insertRow(db, 'wall', wallRow(WALL, ROOM));
    insertRow(db, 'photo', photoRow(PHOTO_A, { propertyId: PROPERTY, roomId: ROOM }));
    insertRow(db, 'photo', photoRow(PHOTO_B, { propertyId: PROPERTY, roomId: ROOM }));
    insertRow(db, 'document', documentRow(DOCUMENT, { propertyId: PROPERTY, roomId: ROOM }));
    insertRow(db, 'photo', photoRow(LONE_PHOTO, { propertyId: PROPERTY }));
  });

  afterEach(() => {
    opened.client.close();
  });

  /** Puts the Room's cascade into its trash group, as the soft-delete cascade does. */
  function trashRoom(): void {
    for (const [table, rowId] of [
      ['room', ROOM],
      ['wall', WALL],
      ['photo', PHOTO_A],
      ['photo', PHOTO_B],
      ['document', DOCUMENT],
    ] as const) {
      moveToTrash(opened.database, table, rowId, { marker: ROOM });
    }
  }

  it('counts the members per table, the root included, and returns its deleted_at', () => {
    trashRoom();
    moveToTrash(opened.database, 'photo', LONE_PHOTO, { marker: LONE_PHOTO });

    expect(describeTrashGroup(opened.database, { entity: 'room', id: ROOM })).toEqual({
      root: { entity: 'room', id: ROOM },
      deletedAt: TRASHED_AT,
      counts: { room: 1, wall: 1, photo: 2, document: 1 },
      labelPhotos: 0,
    });
  });

  // ADR-0062 §4: the rows per table stay as the purge compares them; the label photos come on top.
  it('counts the label photos of the group on their own, also among the photos', () => {
    setColumn(opened.database, 'photo', PHOTO_B, 'stage', 'label');
    setColumn(opened.database, 'photo', LONE_PHOTO, 'stage', 'label');
    trashRoom();

    const summary = describeTrashGroup(opened.database, { entity: 'room', id: ROOM });

    expect(summary).toMatchObject({ counts: { photo: 2 }, labelPhotos: 1 });
    // The summary is what the user confirmed: the purge still accepts it.
    expect(
      purgeGroup(
        { db: opened.database, clock: steppingClock(), deviceId: opened.deviceId },
        { entity: 'room', id: ROOM },
        summary,
      ).purgedRows,
    ).toBe(5);
  });

  it('counts the rows the purge of the group would delete', () => {
    trashRoom();
    const summary = describeTrashGroup(opened.database, { entity: 'room', id: ROOM });
    const total = Object.values(summary.counts).reduce((sum, count) => sum + (count ?? 0), 0);

    const outcome = purgeGroup(
      { db: opened.database, clock: steppingClock(), deviceId: opened.deviceId },
      { entity: 'room', id: ROOM },
    );

    expect(outcome.purgedRows).toBe(total);
  });

  it('reads a row without a marker as a group of its own', () => {
    moveToTrash(opened.database, 'photo', LONE_PHOTO, { marker: null });

    expect(describeTrashGroup(opened.database, { entity: 'photo', id: LONE_PHOTO })).toEqual({
      root: { entity: 'photo', id: LONE_PHOTO },
      deletedAt: TRASHED_AT,
      counts: { photo: 1 },
      labelPhotos: 0,
    });
  });

  it('returns no date for a deleted_at that is no safe integer', () => {
    moveToTrash(opened.database, 'photo', LONE_PHOTO, { marker: LONE_PHOTO });
    opened.client.prepare('UPDATE photo SET deleted_at = 1.5 WHERE id = ?').run(LONE_PHOTO);

    expect(describeTrashGroup(opened.database, { entity: 'photo', id: LONE_PHOTO })).toMatchObject({
      deletedAt: null,
      counts: { photo: 1 },
    });
  });

  it.each([
    ['a missing row', 'photo', id('ff')],
    ['an active row', 'photo', LONE_PHOTO],
    ['a member of another group', 'photo', PHOTO_A],
  ] as const)('refuses %s as entity-not-found', (_case, entity: SyncedEntity, rowId) => {
    trashRoom();

    expect(
      databaseErrorOf(() => describeTrashGroup(opened.database, { entity, id: rowId })).detail,
    ).toEqual({ code: 'entity-not-found', entity, id: rowId });
  });

  it('turns a driver error into read-failed', () => {
    trashRoom();
    opened.client.close();

    expect(
      databaseErrorOf(() => describeTrashGroup(opened.database, { entity: 'room', id: ROOM }))
        .detail,
    ).toMatchObject({ code: 'read-failed' });
    // afterEach closes again; better-sqlite3 allows that.
  });

  it.each(NON_STRING_IDS)('refuses %s as an id before any SQL', (_name, value) => {
    expect(
      rejectionOf(() =>
        describeTrashGroup(opened.database, { entity: 'photo', id: value as string }),
      ).code,
    ).toBe('invalidId');
  });

  it('refuses a table that is no synced entity', () => {
    expect(() =>
      describeTrashGroup(opened.database, {
        entity: 'change_log' as SyncedEntity,
        id: LONE_PHOTO,
      }),
    ).toThrow('no synced entity');
  });

  it('is what TrashRepository.describeGroup returns', () => {
    trashRoom();
    const trash = createTrashRepository({
      db: opened.database,
      clock: steppingClock(),
      deviceId: opened.deviceId,
    });

    expect(trash.describeGroup({ entity: 'room', id: ROOM })).toEqual(
      describeTrashGroup(opened.database, { entity: 'room', id: ROOM }),
    );
  });
});

describe('describeTrashGroup on the expo-sqlite stand-in', () => {
  it('leaves no statement active', () => {
    const opened = openExpoLikeDatabase(':memory:');
    try {
      setUpConnection(opened.db);
      const clock = steppingClock();
      const database = runMigrations(opened.db, {
        clock,
        copyBeforeMigrating: { kind: 'none' },
      }).database;
      if (database === null) throw new Error('the bundled migrations did not run to the end');
      ensureDeviceId(database, () => id('d1'));
      insertRow(database, 'property', propertyRow(PROPERTY));
      insertRow(database, 'photo', photoRow(LONE_PHOTO, { propertyId: PROPERTY }));
      moveToTrash(database, 'photo', LONE_PHOTO, { marker: LONE_PHOTO });

      expect(describeTrashGroup(database, { entity: 'photo', id: LONE_PHOTO })).toMatchObject({
        counts: { photo: 1 },
      });
      expect(opened.activeStatements()).toBe(0);
    } finally {
      opened.close();
    }
  });
});
