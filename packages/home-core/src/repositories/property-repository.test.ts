import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Property, PropertyPatch } from '../entities/property';
import { changeLog } from '../schema/change-log';
import { property } from '../schema/tables';
import { softDeleteEntity } from '../store/entity-writes';
import { writeTransaction } from '../store/transaction';
import type { EntityId } from '../sync';
import { openMigratedDatabase, type MigratedTestDatabase } from '../testing/migrated-database';
import {
  asStoredRow,
  databaseErrorOf,
  failChangeLogInserts,
  NON_STRING_IDS,
  rejectionOf,
  steppingClock,
  TEST_START,
  valueOf,
  type SteppingClock,
} from '../testing/repository-test-kit';
import type { RepositoryContext } from './context';
import { createPropertyRepository, type PropertyRepository } from './property-repository';

// Synthetic data only.
const PROPERTY_ID = '019a8f3c-5e2b-7d41-9c3a-000000000001';
const OTHER_PROPERTY_ID = '019a8f3c-5e2b-7d41-9c3a-000000000002';
const MISSING_ID = '019a8f3c-5e2b-7d41-9c3a-0000000000ff';
const COVER_PHOTO_ID = '019a8f3c-5e2b-7d41-9c3a-000000000005';

describe('PropertyRepository', () => {
  let opened: MigratedTestDatabase;
  let clock: SteppingClock;
  let context: RepositoryContext;
  let properties: PropertyRepository;

  const contents = () => ({
    properties: opened.database.select().from(property).all(),
    changeLog: opened.database.select().from(changeLog).all(),
  });

  /** Moves the property `id` to the trash; the repository's own delete comes with #55. */
  const trash = (id: EntityId): void => {
    writeTransaction(context, (writer) => softDeleteEntity(writer, 'property', id));
  };

  beforeEach(() => {
    opened = openMigratedDatabase();
    clock = steppingClock();
    context = { db: opened.database, clock, deviceId: opened.deviceId };
    properties = createPropertyRepository(context);
  });

  afterEach(() => {
    if (opened.client.open) opened.client.close();
  });

  describe('create', () => {
    it('stores the cleaned property under the given id, with its insert entry', () => {
      const stored = valueOf(
        properties.create(PROPERTY_ID, {
          name: ' Haus am\r\nSee ',
          address: ' Seeweg 1\n12345 Musterstadt ',
        }),
      );

      // One clock reading, the transaction's: its time is on the row and on the entry.
      expect(clock.readings).toHaveLength(1);
      const writtenAt = clock.readings.at(-1);
      expect(stored).toEqual({
        id: PROPERTY_ID,
        name: 'Haus am See',
        address: 'Seeweg 1\n12345 Musterstadt',
        coverPhotoId: null,
        createdAt: writtenAt,
        updatedAt: writtenAt,
        deletedAt: null,
      });
      expect(contents()).toEqual({
        properties: [asStoredRow(stored)],
        changeLog: [
          {
            id: 1,
            entity: 'property',
            entityId: PROPERTY_ID,
            op: 'insert',
            changedFields: null,
            changedAt: writtenAt,
            deviceId: opened.deviceId,
            syncedAt: null,
          },
        ],
      });
    });

    it('stores a left-out or blank address as null', () => {
      const leftOut = valueOf(properties.create(PROPERTY_ID, { name: 'Wohnung' }));
      const blank = valueOf(properties.create(OTHER_PROPERTY_ID, { name: 'Haus', address: ' ' }));

      expect(leftOut.address).toBeNull();
      expect(blank.address).toBeNull();
    });

    it('reports every invalid field and writes nothing', () => {
      const result = properties.create(PROPERTY_ID, { name: '\n', address: 'a'.repeat(201) });

      expect(result).toEqual({
        ok: false,
        error: {
          kind: 'validation',
          issues: [
            { field: 'name', code: 'required' },
            { field: 'address', code: 'tooLong', max: 200, actual: 201 },
          ],
        },
      });
      expect(contents()).toEqual({ properties: [], changeLog: [] });
      expect(clock.readings).toEqual([]);
    });

    it('turns a retry with the same id into entity-exists, so the property is stored once', () => {
      valueOf(properties.create(PROPERTY_ID, { name: 'Haus am See' }));
      const before = contents();

      const error = databaseErrorOf(() => properties.create(PROPERTY_ID, { name: 'Haus am See' }));

      expect(error.detail).toEqual({ code: 'entity-exists', entity: 'property', id: PROPERTY_ID });
      expect(contents()).toEqual(before);
    });

    it.each([
      ['an empty id', ''],
      ['an uppercase id', PROPERTY_ID.toUpperCase()],
      ['a UUID v4', '0b7f2c1e-4d3a-4f6b-9c2d-8e1f0a3b5c7d'],
    ])('refuses %s as invalidId: nothing written, no open transaction', (_case, id) => {
      const error = rejectionOf(() => properties.create(id, { name: 'Haus am See' }));

      expect(error).toMatchObject({ code: 'invalidId', entity: 'property', column: 'id' });
      expect(contents()).toEqual({ properties: [], changeLog: [] });
      expect(opened.client.inTransaction).toBe(false);
    });

    it('leaves neither the row nor its entry when writing the entry fails', () => {
      failChangeLogInserts(opened.client);

      const error = databaseErrorOf(() => properties.create(PROPERTY_ID, { name: 'Haus' }));

      expect(error.detail).toEqual({
        code: 'write-failed',
        step: 'statement',
        reason: 'error',
        entity: 'change_log',
      });
      expect(contents()).toEqual({ properties: [], changeLog: [] });
      expect(opened.client.inTransaction).toBe(false);
    });
  });

  describe('findById', () => {
    it('returns the active property as stored', () => {
      const stored = valueOf(properties.create(PROPERTY_ID, { name: 'Haus am See' }));

      expect(properties.findById(PROPERTY_ID)).toEqual(stored);
    });

    it('returns null for a missing id and for a property in the trash', () => {
      valueOf(properties.create(PROPERTY_ID, { name: 'Haus am See' }));
      trash(PROPERTY_ID);

      expect(properties.findById(MISSING_ID)).toBeNull();
      expect(properties.findById(PROPERTY_ID)).toBeNull();
    });

    it('throws read-failed if the driver throws', () => {
      opened.client.close();

      const error = databaseErrorOf(() => properties.findById(PROPERTY_ID));

      expect(error.detail).toEqual({ code: 'read-failed', entity: 'property' });
    });

    it.each(NON_STRING_IDS)('refuses %s as invalidId before any SQL', (_case, id) => {
      // With the connection closed, any query would be read-failed.
      opened.client.close();

      const error = rejectionOf(() => properties.findById(id as EntityId));

      expect(error).toMatchObject({ code: 'invalidId', entity: 'property', column: 'id' });
    });
  });

  describe('list', () => {
    it('lists the active properties oldest first and leaves the trash out', () => {
      const trashedId = '019a8f3c-5e2b-7d41-9c3a-000000000000';
      // Created in the opposite order of their IDs, so the order can only come from created_at.
      const oldest = valueOf(properties.create(OTHER_PROPERTY_ID, { name: 'Haus am See' }));
      valueOf(properties.create(trashedId, { name: 'Gartenhaus' }));
      const newest = valueOf(properties.create(PROPERTY_ID, { name: 'Wohnung' }));
      trash(trashedId);

      expect(properties.list()).toEqual([oldest, newest]);
    });

    it('orders properties created at the same time by id', () => {
      const sameTime = new Date(TEST_START);
      context = { ...context, clock: { now: () => sameTime } };
      properties = createPropertyRepository(context);
      const second = valueOf(properties.create(OTHER_PROPERTY_ID, { name: 'Wohnung' }));
      const first = valueOf(properties.create(PROPERTY_ID, { name: 'Haus am See' }));

      expect(properties.list()).toEqual([first, second]);
    });

    it('is empty without properties', () => {
      expect(properties.list()).toEqual([]);
    });

    it('throws read-failed if the driver throws', () => {
      opened.client.close();

      const error = databaseErrorOf(() => properties.list());

      expect(error.detail).toEqual({ code: 'read-failed', entity: 'property' });
    });
  });

  describe('update', () => {
    let created: Property;

    beforeEach(() => {
      created = valueOf(
        properties.create(PROPERTY_ID, { name: 'Haus am See', address: 'Seeweg 1' }),
      );
    });

    it('changes the given fields cleaned and logs the changed columns', () => {
      const updated = valueOf(
        properties.update(PROPERTY_ID, { name: ' Haus am\tFluss ', address: ' Flussweg 2 ' }),
      );

      const writtenAt = clock.readings.at(-1);
      expect(updated).toEqual({
        ...created,
        name: 'Haus am Fluss',
        address: 'Flussweg 2',
        updatedAt: writtenAt,
      });
      expect(contents().properties).toEqual([asStoredRow(updated)]);
      expect(contents().changeLog.at(-1)).toMatchObject({
        entity: 'property',
        entityId: PROPERTY_ID,
        op: 'update',
        changedFields: '["address","name"]',
        changedAt: writtenAt,
      });
    });

    it('keeps a left-out field and clears the address with null', () => {
      const updated = valueOf(properties.update(PROPERTY_ID, { address: null }));

      expect(updated).toMatchObject({ name: 'Haus am See', address: null });
      expect(contents().changeLog.at(-1)?.changedFields).toBe('["address"]');
    });

    it('writes nothing for a patch that changes no value', () => {
      const before = contents();

      const unchanged = valueOf(properties.update(PROPERTY_ID, { name: ' Haus am See ' }));
      const empty = valueOf(properties.update(PROPERTY_ID, {}));

      expect(unchanged).toEqual(created);
      expect(empty).toEqual(created);
      expect(contents()).toEqual(before);
    });

    it('writes nothing for a patch with only fields it may not change, such as a cover photo', () => {
      const before = contents();
      const patch = { coverPhotoId: COVER_PHOTO_ID, deletedAt: TEST_START } as PropertyPatch;

      expect(valueOf(properties.update(PROPERTY_ID, patch))).toEqual(created);
      expect(contents()).toEqual(before);
    });

    it('reports every invalid field and writes nothing', () => {
      const before = contents();

      const result = properties.update(PROPERTY_ID, { name: '', address: 'Weg\u202E1' });

      expect(result).toEqual({
        ok: false,
        error: {
          kind: 'validation',
          issues: [
            { field: 'name', code: 'required' },
            { field: 'address', code: 'invalidCharacters', codePoints: [0x202e] },
          ],
        },
      });
      expect(contents()).toEqual(before);
    });

    it.each([
      ['entity-not-found', MISSING_ID],
      ['entity-deleted', PROPERTY_ID],
    ])('throws %s and writes nothing', (code, id) => {
      trash(PROPERTY_ID);
      const before = contents();

      const error = databaseErrorOf(() => properties.update(id, { name: 'Wohnung' }));

      expect(error.detail).toEqual({ code, entity: 'property', id });
      expect(contents()).toEqual(before);
    });

    it('leaves the row as it was when writing the entry fails', () => {
      const before = contents();
      failChangeLogInserts(opened.client);

      const error = databaseErrorOf(() => properties.update(PROPERTY_ID, { name: 'Wohnung' }));

      expect(error.detail).toMatchObject({ code: 'write-failed', entity: 'change_log' });
      expect(contents()).toEqual(before);
      expect(opened.client.inTransaction).toBe(false);
    });
  });
});
