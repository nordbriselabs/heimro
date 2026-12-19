/**
 * `purgeGroup` (#337) on `openExpoLikeDatabase`, which keeps statements active as expo-sqlite does
 * (#127): a purge commits and leaves no statement active, and a foreign key that fails only at
 * `COMMIT` (ADR-0026, point 3: deferred foreign keys) rolls the whole group back. Synthetic data
 * only.
 */
import { randomFillSync } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setUpConnection } from '../database/connection';
import { runMigrations } from '../migrations/runner';
import { openExpoLikeDatabase, type ExpoLikeDatabase } from '../testing/expo-like-database';
import { databaseErrorOf, steppingClock } from '../testing/repository-test-kit';
import {
  floorRow,
  insertRow,
  moveToTrash,
  photoRow,
  propertyRow,
  roomRow,
  setColumn,
  storedState,
  wallRow,
} from '../testing/trash-seed';
import { createUuidV7Generator } from '../uuid';
import { ensureDeviceId } from './device-id';
import { purgeGroup } from './purge-group';
import { describeTrashGroup } from './trash-group-summary';
import type { WriteContext } from './transaction';

const PROPERTY_A = '019a8f3c-5e2b-7d41-9c3a-0000000000a1';
const PROPERTY_B = '019a8f3c-5e2b-7d41-9c3a-0000000000b1';
const FLOOR_A = '019a8f3c-5e2b-7d41-9c3a-0000000000a2';
const FLOOR_B = '019a8f3c-5e2b-7d41-9c3a-0000000000b2';
const ROOM_A = '019a8f3c-5e2b-7d41-9c3a-0000000000a3';
const ROOM_B = '019a8f3c-5e2b-7d41-9c3a-0000000000b3';
const WALL_A = '019a8f3c-5e2b-7d41-9c3a-0000000000a4';
const COVER_PHOTO = '019a8f3c-5e2b-7d41-9c3a-0000000000a5';
const OTHER_PHOTO = '019a8f3c-5e2b-7d41-9c3a-0000000000b5';

describe('purgeGroup on the expo-sqlite stand-in', () => {
  let opened: ExpoLikeDatabase;
  let context: WriteContext;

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
    context = { db: database, clock, deviceId };

    insertRow(database, 'property', propertyRow(PROPERTY_A));
    insertRow(database, 'floor', floorRow(FLOOR_A, PROPERTY_A));
    insertRow(database, 'room', roomRow(ROOM_A, FLOOR_A));
    insertRow(database, 'wall', wallRow(WALL_A, ROOM_A));
    insertRow(
      database,
      'photo',
      photoRow(COVER_PHOTO, { propertyId: PROPERTY_A, roomId: ROOM_A, wallId: WALL_A }),
    );
    setColumn(database, 'property', PROPERTY_A, 'cover_photo_id', COVER_PHOTO);
    insertRow(database, 'property', propertyRow(PROPERTY_B));
    insertRow(database, 'floor', floorRow(FLOOR_B, PROPERTY_B));
    insertRow(database, 'room', roomRow(ROOM_B, FLOOR_B));
    insertRow(database, 'photo', photoRow(OTHER_PHOTO, { propertyId: PROPERTY_B, roomId: ROOM_B }));
    for (const [table, id] of [
      ['property', PROPERTY_A],
      ['floor', FLOOR_A],
      ['room', ROOM_A],
      ['wall', WALL_A],
      ['photo', COVER_PHOTO],
    ] as const) {
      moveToTrash(database, table, id, { marker: PROPERTY_A });
    }
  });

  afterEach(() => {
    opened.close();
  });

  it('purges a group with its cover photo cycle and leaves no statement active', () => {
    const outcome = purgeGroup(context, { entity: 'property', id: PROPERTY_A });

    expect(outcome).toEqual({
      filePaths: [`photo/${COVER_PHOTO}.jpg`],
      purgedRows: 5,
      clearedRows: 0,
    });
    expect(opened.activeStatements()).toBe(0);
    expect(opened.db.all(sql`SELECT id FROM property`)).toEqual([{ id: PROPERTY_B }]);
  });

  it('checks the confirmed state and leaves no statement active (#165)', () => {
    const confirmed = describeTrashGroup(context.db, { entity: 'property', id: PROPERTY_A });
    moveToTrash(context.db, 'photo', OTHER_PHOTO, { marker: PROPERTY_A });
    const before = storedState(context.db);

    const error = databaseErrorOf(() =>
      purgeGroup(context, { entity: 'property', id: PROPERTY_A }, confirmed),
    );

    expect(error.detail.code).toBe('entity-not-found');
    expect(storedState(context.db)).toEqual(before);
    expect(opened.activeStatements()).toBe(0);

    moveToTrash(context.db, 'photo', OTHER_PHOTO, { marker: OTHER_PHOTO });
    expect(purgeGroup(context, { entity: 'property', id: PROPERTY_A }, confirmed)).toMatchObject({
      purgedRows: 5,
    });
    expect(opened.activeStatements()).toBe(0);
  });

  it('rolls the whole group back when a foreign key fails at COMMIT', () => {
    // A row outside the group that starts to reference a member after the check of step 1, as
    // only a bug could make it: SQLite finds it at COMMIT, the backstop of the deferred check.
    opened.db.run(
      sql.raw(`CREATE TEMP TRIGGER late_reference AFTER DELETE ON main.wall
        BEGIN UPDATE photo SET wall_id = OLD.id WHERE id = '${OTHER_PHOTO}'; END`),
    );
    const before = storedState(context.db);

    const error = databaseErrorOf(() =>
      purgeGroup(context, { entity: 'property', id: PROPERTY_A }),
    );

    expect(error.detail).toEqual({
      code: 'write-failed',
      step: 'commit',
      reason: 'error',
      entity: null,
    });
    expect(storedState(context.db)).toEqual(before);
    expect(opened.activeStatements()).toBe(0);
  });
});
