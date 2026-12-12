/**
 * The purge's write helpers `clearReferences` and `purgeRow` (ADR-0026, points 2 and 3): the only
 * helpers that write a row in the trash. Synthetic data only.
 */
import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openMigratedDatabase, type MigratedTestDatabase } from '../testing/migrated-database';
import {
  databaseErrorOf,
  rejectionOf,
  steppingClock,
  type SteppingClock,
} from '../testing/repository-test-kit';
import {
  floorRow,
  insertRow,
  loggedChanges,
  moveToTrash,
  photoRow,
  propertyRow,
  roomRow,
  storedRow,
  storedState,
  TRASHED_AT,
  wallRow,
} from '../testing/trash-seed';
import { clearReferences, purgeRow } from './entity-writes';
import { writeTransaction, type WriteContext } from './transaction';

const PROPERTY_ID = '019a8f3c-5e2b-7d41-9c3a-000000000001';
const FLOOR_ID = '019a8f3c-5e2b-7d41-9c3a-000000000002';
const ROOM_ID = '019a8f3c-5e2b-7d41-9c3a-000000000003';
const WALL_ID = '019a8f3c-5e2b-7d41-9c3a-000000000004';
const PHOTO_ID = '019a8f3c-5e2b-7d41-9c3a-000000000005';
const GROUP = '019a8f3c-5e2b-7d41-9c3a-0000000000aa';

describe('the purge write helpers', () => {
  let opened: MigratedTestDatabase;
  let clock: SteppingClock;
  let context: WriteContext;

  beforeEach(() => {
    opened = openMigratedDatabase();
    clock = steppingClock();
    context = { db: opened.database, clock, deviceId: opened.deviceId };
    const { database: db } = opened;
    insertRow(db, 'property', propertyRow(PROPERTY_ID));
    insertRow(db, 'floor', floorRow(FLOOR_ID, PROPERTY_ID));
    insertRow(db, 'room', roomRow(ROOM_ID, FLOOR_ID));
    insertRow(db, 'wall', wallRow(WALL_ID, ROOM_ID));
    insertRow(
      db,
      'photo',
      photoRow(PHOTO_ID, { propertyId: PROPERTY_ID, roomId: ROOM_ID, wallId: WALL_ID }),
    );
  });

  afterEach(() => {
    opened.client.close();
  });

  describe('clearReferences', () => {
    it('clears the columns of a trashed row and keeps it in its group', () => {
      const { database: db } = opened;
      moveToTrash(db, 'photo', PHOTO_ID, { marker: GROUP });
      const before = storedRow(db, 'photo', PHOTO_ID);

      writeTransaction(context, (writer) =>
        clearReferences(writer, 'photo', PHOTO_ID, ['wall_id', 'room_id']),
      );

      const now = clock.readings.at(-1);
      expect(storedRow(db, 'photo', PHOTO_ID)).toEqual({
        ...before,
        room_id: null,
        wall_id: null,
        updated_at: now,
        deleted_at: TRASHED_AT,
        trash_group_id: GROUP,
      });
      expect(loggedChanges(db)).toEqual([
        {
          entity: 'photo',
          entity_id: PHOTO_ID,
          op: 'update',
          changed_fields: '["room_id","wall_id"]',
          changed_at: now,
        },
      ]);
    });

    it.each([
      ['no column', []],
      ['a column twice', ['room_id', 'room_id']],
      ['no column of the table', ['contact_id']],
      ['a NOT NULL column', ['property_id']],
    ])('refuses %s before any statement', (_case, columns) => {
      const before = storedState(opened.database);
      let statements = 0;

      expect(() =>
        writeTransaction(context, (writer) =>
          clearReferences(
            {
              now: writer.now,
              deviceId: writer.deviceId,
              run: (entity, statement) => {
                statements += 1;
                return writer.run(entity, statement);
              },
            },
            'photo',
            PHOTO_ID,
            columns,
          ),
        ),
      ).toThrow(/a reference clear/);
      expect(statements).toBe(0);
      expect(storedState(opened.database)).toEqual(before);
    });

    it('fails as write-failed and writes nothing when the row is gone', () => {
      const before = storedState(opened.database);

      const error = databaseErrorOf(() =>
        writeTransaction(context, (writer) =>
          clearReferences(writer, 'photo', '019a8f3c-5e2b-7d41-9c3a-0000000000ff', ['room_id']),
        ),
      );

      expect(error.detail).toMatchObject({ code: 'write-failed', entity: 'photo' });
      expect(storedState(opened.database)).toEqual(before);
    });
  });

  describe('purgeRow', () => {
    it('deletes a trashed row with its marker and logs a purge entry', () => {
      const { database: db } = opened;
      moveToTrash(db, 'photo', PHOTO_ID, { marker: null });

      writeTransaction(context, (writer) => purgeRow(writer, 'photo', PHOTO_ID, null));

      expect(storedRow(db, 'photo', PHOTO_ID)).toBeUndefined();
      expect(loggedChanges(db)).toEqual([
        {
          entity: 'photo',
          entity_id: PHOTO_ID,
          op: 'purge',
          changed_fields: null,
          changed_at: clock.readings.at(-1),
        },
      ]);
    });

    it.each([
      ['an active row', null, () => undefined],
      [
        'a row of another group',
        GROUP,
        (db: MigratedTestDatabase['database']) =>
          moveToTrash(db, 'photo', PHOTO_ID, { marker: 'synthetic-other-group' }),
      ],
      [
        'a row with a marker when NULL was read',
        null,
        (db: MigratedTestDatabase['database']) =>
          moveToTrash(db, 'photo', PHOTO_ID, { marker: GROUP }),
      ],
    ])('deletes nothing and fails as write-failed for %s', (_case, marker, prepare) => {
      prepare(opened.database);
      const before = storedState(opened.database);

      const error = databaseErrorOf(() =>
        writeTransaction(context, (writer) => purgeRow(writer, 'photo', PHOTO_ID, marker)),
      );

      expect(error.detail).toMatchObject({ code: 'write-failed', entity: 'photo' });
      expect(storedState(opened.database)).toEqual(before);
    });

    it('refuses an id that is no string', () => {
      const rejection = rejectionOf(() =>
        writeTransaction(context, (writer) =>
          purgeRow(writer, 'photo', sql`1` as unknown as string, null),
        ),
      );

      expect(rejection.code).toBe('invalidId');
    });
  });
});
