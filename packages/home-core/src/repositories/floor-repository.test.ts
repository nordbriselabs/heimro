import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Floor, FloorPatch, NewFloorInput } from '../entities/floor';
import { changeLog } from '../schema/change-log';
import { floor, property } from '../schema/tables';
import { insertEntity, softDeleteEntity } from '../store/entity-writes';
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
import { createFloorRepository, type FloorRepository } from './floor-repository';

// Synthetic data only.
const PROPERTY_ID = '019a8f3c-5e2b-7d41-9c3a-000000000001';
const OTHER_PROPERTY_ID = '019a8f3c-5e2b-7d41-9c3a-000000000002';
const CELLAR_ID = '019a8f3c-5e2b-7d41-9c3a-000000000011';
const GROUND_ID = '019a8f3c-5e2b-7d41-9c3a-000000000012';
const UPPER_ID = '019a8f3c-5e2b-7d41-9c3a-000000000013';
const ATTIC_ID = '019a8f3c-5e2b-7d41-9c3a-000000000014';
const OTHER_FLOOR_ID = '019a8f3c-5e2b-7d41-9c3a-000000000021';
const NEW_FLOOR_ID = '019a8f3c-5e2b-7d41-9c3a-000000000022';
const MISSING_ID = '019a8f3c-5e2b-7d41-9c3a-0000000000ff';

describe('FloorRepository', () => {
  let opened: MigratedTestDatabase;
  let clock: SteppingClock;
  let context: RepositoryContext;
  let floors: FloorRepository;

  const contents = () => ({
    properties: opened.database.select().from(property).all(),
    floors: opened.database.select().from(floor).all(),
    changeLog: opened.database.select().from(changeLog).all(),
  });

  /** Stores an active property through the write path, as the property repository does. */
  const seedProperty = (id: EntityId): void => {
    writeTransaction(context, (writer) =>
      insertEntity(writer, 'property', {
        id,
        name: 'Haus am See',
        address: null,
        coverPhotoId: null,
      }),
    );
  };

  /** Moves the row `id` to the trash; the repositories' own delete comes with #55. */
  const trash = (entity: 'property' | 'floor', id: EntityId): void => {
    writeTransaction(context, (writer) => softDeleteEntity(writer, entity, id));
  };

  /** The input of a new Floor of the property, without a `sort_order`. */
  const newFloor = (): NewFloorInput => ({ propertyId: PROPERTY_ID, name: 'Neues Geschoss' });

  /** Creates a Floor of the property, at `sort_order` 0 unless `input` says otherwise. */
  const addFloor = (id: EntityId, input: Partial<NewFloorInput> = {}): Floor =>
    valueOf(floors.create(id, { propertyId: PROPERTY_ID, name: 'Keller', sortOrder: 0, ...input }));

  beforeEach(() => {
    opened = openMigratedDatabase();
    clock = steppingClock();
    context = { db: opened.database, clock, deviceId: opened.deviceId };
    floors = createFloorRepository(context);
    seedProperty(PROPERTY_ID);
  });

  afterEach(() => {
    if (opened.client.open) opened.client.close();
  });

  describe('create', () => {
    it('stores the cleaned floor below its active property, with its insert entry', () => {
      const stored = valueOf(
        floors.create(CELLAR_ID, { propertyId: PROPERTY_ID, name: ' Keller\n', sortOrder: 3 }),
      );

      const writtenAt = clock.readings.at(-1);
      expect(stored).toEqual({
        id: CELLAR_ID,
        propertyId: PROPERTY_ID,
        name: 'Keller',
        sortOrder: 3,
        createdAt: writtenAt,
        updatedAt: writtenAt,
        deletedAt: null,
      });
      expect(contents().floors).toEqual([asStoredRow(stored)]);
      expect(contents().changeLog.at(-1)).toEqual({
        id: 2,
        entity: 'floor',
        entityId: CELLAR_ID,
        op: 'insert',
        changedFields: null,
        changedAt: writtenAt,
        deviceId: opened.deviceId,
        syncedAt: null,
      });
    });

    it.each([
      ['a given sortOrder', { sortOrder: 2 }],
      ['sortOrder left out', { sortOrder: undefined }],
    ])('reads the clock once with %s; its time is on the row and the entry', (_case, input) => {
      const readingsBefore = clock.readings.length;

      const stored = addFloor(CELLAR_ID, input);

      // One clock reading, the transaction's, also when it reads the position first.
      expect(clock.readings).toHaveLength(readingsBefore + 1);
      const writtenAt = clock.readings.at(-1);
      expect(stored).toMatchObject({ createdAt: writtenAt, updatedAt: writtenAt });
      expect(contents().changeLog.at(-1)?.changedAt).toBe(writtenAt);
    });

    it('refuses a missing property with entity-not-found naming it, and writes nothing', () => {
      const before = contents();

      const error = databaseErrorOf(() =>
        floors.create(CELLAR_ID, { propertyId: MISSING_ID, name: 'Keller', sortOrder: 0 }),
      );

      expect(error.detail).toEqual({
        code: 'entity-not-found',
        entity: 'property',
        id: MISSING_ID,
      });
      expect(contents()).toEqual(before);
      expect(opened.client.inTransaction).toBe(false);
    });

    it('refuses a property in the trash with entity-deleted naming it, and writes nothing', () => {
      trash('property', PROPERTY_ID);
      const before = contents();

      const error = databaseErrorOf(() => addFloor(CELLAR_ID));

      expect(error.detail).toEqual({ code: 'entity-deleted', entity: 'property', id: PROPERTY_ID });
      expect(contents()).toEqual(before);
    });

    it('reports every invalid field before it reads the property, and writes nothing', () => {
      const before = contents();
      const readingsBefore = clock.readings.length;

      const result = floors.create(CELLAR_ID, { propertyId: ' ', name: '', sortOrder: 1.5 });

      expect(result).toEqual({
        ok: false,
        error: {
          kind: 'validation',
          issues: [
            { field: 'propertyId', code: 'required' },
            { field: 'name', code: 'required' },
            { field: 'sortOrder', code: 'notInteger' },
          ],
        },
      });
      expect(contents()).toEqual(before);
      expect(clock.readings).toHaveLength(readingsBefore);
    });

    it('turns a retry with the same id into entity-exists, so the floor is stored once', () => {
      addFloor(CELLAR_ID);
      const before = contents();

      const error = databaseErrorOf(() => addFloor(CELLAR_ID));

      expect(error.detail).toEqual({ code: 'entity-exists', entity: 'floor', id: CELLAR_ID });
      expect(contents()).toEqual(before);
    });

    it.each([
      ['an empty id', ''],
      ['an uppercase id', CELLAR_ID.toUpperCase()],
      ['a UUID v4', '0b7f2c1e-4d3a-4f6b-9c2d-8e1f0a3b5c7d'],
    ])('refuses %s as invalidId: nothing written, no open transaction', (_case, id) => {
      const before = contents();

      const error = rejectionOf(() => addFloor(id));

      expect(error).toMatchObject({ code: 'invalidId', entity: 'floor', column: 'id' });
      expect(contents()).toEqual(before);
      expect(opened.client.inTransaction).toBe(false);
    });

    it('leaves neither the row nor its entry when writing the entry fails', () => {
      const before = contents();
      failChangeLogInserts(opened.client);

      const error = databaseErrorOf(() => addFloor(CELLAR_ID));

      expect(error.detail).toEqual({
        code: 'write-failed',
        step: 'statement',
        reason: 'error',
        entity: 'change_log',
      });
      expect(contents()).toEqual(before);
      expect(opened.client.inTransaction).toBe(false);
    });
  });

  describe('create without sortOrder', () => {
    /** Creates a Floor of `propertyId` without a `sort_order` and returns the one it got. */
    const appended = (id: EntityId, propertyId = PROPERTY_ID): number =>
      valueOf(floors.create(id, { propertyId, name: 'Neues Geschoss' })).sortOrder;

    it('starts at 0 and puts every new floor after the last one', () => {
      expect([appended(CELLAR_ID), appended(GROUND_ID), appended(UPPER_ID)]).toEqual([0, 1, 2]);
      expect(floors.listByProperty(PROPERTY_ID).map((row) => row.id)).toEqual([
        CELLAR_ID,
        GROUND_ID,
        UPPER_ID,
      ]);
    });

    it('goes after the highest active sort_order, not after the count, when floors are trashed', () => {
      addFloor(CELLAR_ID, { sortOrder: 0 });
      addFloor(GROUND_ID, { sortOrder: 1 });
      addFloor(UPPER_ID, { sortOrder: 2 });
      addFloor(ATTIC_ID, { sortOrder: 3 });
      trash('floor', CELLAR_ID);
      trash('floor', GROUND_ID);

      expect(appended(NEW_FLOOR_ID)).toBe(4);
      expect(floors.listByProperty(PROPERTY_ID).map((row) => row.id)).toEqual([
        UPPER_ID,
        ATTIC_ID,
        NEW_FLOOR_ID,
      ]);
    });

    it('counts neither floors in the trash nor floors of other properties', () => {
      seedProperty(OTHER_PROPERTY_ID);
      addFloor(OTHER_FLOOR_ID, { propertyId: OTHER_PROPERTY_ID, sortOrder: 8 });
      addFloor(CELLAR_ID, { sortOrder: 9 });
      trash('floor', CELLAR_ID);

      expect(appended(NEW_FLOOR_ID)).toBe(0);
    });

    it('stays a safe integer at the ceiling and ties with the last floor', () => {
      addFloor(CELLAR_ID, { sortOrder: Number.MAX_SAFE_INTEGER });

      expect(appended(NEW_FLOOR_ID)).toBe(Number.MAX_SAFE_INTEGER);
      // The stepping clock moved forward, so the newer floor lists after the older one.
      expect(floors.listByProperty(PROPERTY_ID).map((row) => row.id)).toEqual([
        CELLAR_ID,
        NEW_FLOOR_ID,
      ]);
    });

    it('logs the insert with the position it got, in the same transaction', () => {
      addFloor(CELLAR_ID, { sortOrder: 4 });
      const entriesBefore = contents().changeLog.length;

      appended(NEW_FLOOR_ID);

      const writtenAt = clock.readings.at(-1);
      expect(floors.findById(NEW_FLOOR_ID)).toMatchObject({ sortOrder: 5, createdAt: writtenAt });
      expect(contents().changeLog.slice(entriesBefore)).toEqual([
        expect.objectContaining({ entityId: NEW_FLOOR_ID, op: 'insert', changedAt: writtenAt }),
      ]);
    });

    it('checks a given sortOrder as before: invalid ones and null are refused', () => {
      const negative = floors.create(NEW_FLOOR_ID, { ...newFloor(), sortOrder: -1 });
      const nulled = floors.create(NEW_FLOOR_ID, {
        ...newFloor(),
        sortOrder: null,
      } as unknown as NewFloorInput);

      expect(negative).toEqual({
        ok: false,
        error: {
          kind: 'validation',
          issues: [
            { field: 'sortOrder', code: 'outOfRange', min: 0, max: Number.MAX_SAFE_INTEGER },
          ],
        },
      });
      expect(nulled).toEqual({
        ok: false,
        error: { kind: 'validation', issues: [{ field: 'sortOrder', code: 'required' }] },
      });
      expect(contents().floors).toEqual([]);
    });

    it('refuses a missing property before it looks for a position', () => {
      const error = databaseErrorOf(() => appended(NEW_FLOOR_ID, MISSING_ID));

      expect(error.detail).toEqual({
        code: 'entity-not-found',
        entity: 'property',
        id: MISSING_ID,
      });
      expect(contents().floors).toEqual([]);
    });
  });

  describe('findById', () => {
    it('returns the active floor as stored', () => {
      const stored = addFloor(CELLAR_ID);

      expect(floors.findById(CELLAR_ID)).toEqual(stored);
    });

    it('returns null for a missing id and for a floor in the trash', () => {
      addFloor(CELLAR_ID);
      trash('floor', CELLAR_ID);

      expect(floors.findById(MISSING_ID)).toBeNull();
      expect(floors.findById(CELLAR_ID)).toBeNull();
    });

    it('throws read-failed if the driver throws', () => {
      opened.client.close();

      const error = databaseErrorOf(() => floors.findById(CELLAR_ID));

      expect(error.detail).toEqual({ code: 'read-failed', entity: 'floor' });
    });

    it.each(NON_STRING_IDS)('refuses %s as invalidId before any SQL', (_case, id) => {
      // With the connection closed, any query would be read-failed.
      opened.client.close();

      const error = rejectionOf(() => floors.findById(id as EntityId));

      expect(error).toMatchObject({ code: 'invalidId', entity: 'floor', column: 'id' });
    });
  });

  describe('listByProperty', () => {
    it('lists the active floors of the property by sort_order, ties oldest first', () => {
      seedProperty(OTHER_PROPERTY_ID);
      const attic = addFloor(ATTIC_ID, { name: 'Dachgeschoss', sortOrder: 7 });
      // Equal sort_order, created in the opposite order of their IDs: created_at decides.
      const upper = addFloor(UPPER_ID, { name: 'Obergeschoss', sortOrder: 2 });
      const ground = addFloor(GROUND_ID, { name: 'Erdgeschoss', sortOrder: 2 });
      addFloor(CELLAR_ID, { sortOrder: 0 });
      trash('floor', CELLAR_ID);
      addFloor(OTHER_FLOOR_ID, { propertyId: OTHER_PROPERTY_ID, sortOrder: 1 });

      expect(floors.listByProperty(PROPERTY_ID)).toEqual([upper, ground, attic]);
    });

    it('orders floors with equal sort_order created at the same time by id', () => {
      const sameTime = new Date(TEST_START);
      floors = createFloorRepository({ ...context, clock: { now: () => sameTime } });
      const upper = addFloor(UPPER_ID, { sortOrder: 1 });
      const ground = addFloor(GROUND_ID, { sortOrder: 1 });

      expect(floors.listByProperty(PROPERTY_ID)).toEqual([ground, upper]);
    });

    it('is empty for a property without floors and for a missing one', () => {
      expect(floors.listByProperty(PROPERTY_ID)).toEqual([]);
      expect(floors.listByProperty(MISSING_ID)).toEqual([]);
    });

    it('throws read-failed if the driver throws', () => {
      opened.client.close();

      const error = databaseErrorOf(() => floors.listByProperty(PROPERTY_ID));

      expect(error.detail).toEqual({ code: 'read-failed', entity: 'floor' });
    });

    it.each(NON_STRING_IDS)('refuses %s as invalidId before any SQL', (_case, id) => {
      // With the connection closed, any query would be read-failed.
      opened.client.close();

      const error = rejectionOf(() => floors.listByProperty(id as EntityId));

      expect(error).toMatchObject({ code: 'invalidId', entity: 'floor', column: 'property_id' });
    });
  });

  describe('update', () => {
    let created: Floor;

    beforeEach(() => {
      created = addFloor(CELLAR_ID);
    });

    it('renames the floor cleaned and logs the name column', () => {
      const updated = valueOf(floors.update(CELLAR_ID, { name: ' Unter\tgeschoss ' }));

      const writtenAt = clock.readings.at(-1);
      expect(updated).toEqual({ ...created, name: 'Unter geschoss', updatedAt: writtenAt });
      expect(contents().floors).toEqual([asStoredRow(updated)]);
      expect(contents().changeLog.at(-1)).toMatchObject({
        entity: 'floor',
        entityId: CELLAR_ID,
        op: 'update',
        changedFields: '["name"]',
        changedAt: writtenAt,
      });
    });

    it('writes nothing for a patch that changes no value', () => {
      const before = contents();

      expect(valueOf(floors.update(CELLAR_ID, { name: 'Keller ' }))).toEqual(created);
      expect(valueOf(floors.update(CELLAR_ID, {}))).toEqual(created);
      expect(contents()).toEqual(before);
    });

    it('changes only the name when a patch also names its property or position', () => {
      seedProperty(OTHER_PROPERTY_ID);
      const patch = { name: 'Untergeschoss', sortOrder: 5, propertyId: OTHER_PROPERTY_ID };

      const updated = valueOf(floors.update(CELLAR_ID, patch as FloorPatch));

      expect(updated).toMatchObject({
        propertyId: PROPERTY_ID,
        name: 'Untergeschoss',
        sortOrder: 0,
      });
      expect(contents().changeLog.at(-1)?.changedFields).toBe('["name"]');
    });

    it('leaves the row as it was when writing the entry fails', () => {
      const before = contents();
      failChangeLogInserts(opened.client);

      const error = databaseErrorOf(() => floors.update(CELLAR_ID, { name: 'Untergeschoss' }));

      expect(error.detail).toEqual({
        code: 'write-failed',
        step: 'statement',
        reason: 'error',
        entity: 'change_log',
      });
      expect(contents()).toEqual(before);
      expect(opened.client.inTransaction).toBe(false);
    });

    it('reports an invalid name and writes nothing', () => {
      const before = contents();

      const result = floors.update(CELLAR_ID, { name: 'Kel\u2028ler' });

      expect(result).toEqual({
        ok: false,
        error: {
          kind: 'validation',
          issues: [{ field: 'name', code: 'invalidCharacters', codePoints: [0x2028] }],
        },
      });
      expect(contents()).toEqual(before);
    });

    it.each([
      ['entity-not-found', MISSING_ID],
      ['entity-deleted', CELLAR_ID],
    ])('throws %s and writes nothing', (code, id) => {
      trash('floor', CELLAR_ID);
      const before = contents();

      const error = databaseErrorOf(() => floors.update(id, { name: 'Untergeschoss' }));

      expect(error.detail).toEqual({ code, entity: 'floor', id });
      expect(contents()).toEqual(before);
    });
  });

  describe('reorder', () => {
    /** The floors as stored, by ID. */
    const storedFloors = (): ReadonlyMap<EntityId, Floor> =>
      new Map(contents().floors.map((row) => [row.id, row]));

    beforeEach(() => {
      addFloor(CELLAR_ID, { name: 'Keller', sortOrder: 0 });
      addFloor(GROUND_ID, { name: 'Erdgeschoss', sortOrder: 1 });
      addFloor(UPPER_ID, { name: 'Obergeschoss', sortOrder: 2 });
    });

    it('stores each index as sort_order in one transaction and logs only the changed floors', () => {
      const before = storedFloors();
      const entriesBefore = contents().changeLog.length;

      const reordered = floors.reorder(PROPERTY_ID, [GROUND_ID, CELLAR_ID, UPPER_ID]);

      const writtenAt = clock.readings.at(-1);
      expect(reordered.map(asStoredRow)).toEqual([
        { ...before.get(GROUND_ID), sortOrder: 0, updatedAt: writtenAt },
        { ...before.get(CELLAR_ID), sortOrder: 1, updatedAt: writtenAt },
        before.get(UPPER_ID),
      ]);
      expect(floors.listByProperty(PROPERTY_ID)).toEqual(reordered);
      const entries = contents().changeLog.slice(entriesBefore);
      expect(entries).toEqual([
        expect.objectContaining({ entityId: GROUND_ID, op: 'update', changedAt: writtenAt }),
        expect.objectContaining({ entityId: CELLAR_ID, op: 'update', changedAt: writtenAt }),
      ]);
      expect(entries.map((entry) => entry.changedFields)).toEqual([
        '["sort_order"]',
        '["sort_order"]',
      ]);
    });

    it('replaces gaps and ties written before by 0, 1, 2 in the order shown', () => {
      seedProperty(OTHER_PROPERTY_ID);
      addFloor(ATTIC_ID, { propertyId: OTHER_PROPERTY_ID, name: 'Dachgeschoss', sortOrder: 9 });
      addFloor(OTHER_FLOOR_ID, { propertyId: OTHER_PROPERTY_ID, sortOrder: 9 });
      const shown = floors.listByProperty(OTHER_PROPERTY_ID).map((row) => row.id);

      const reordered = floors.reorder(OTHER_PROPERTY_ID, shown);

      expect(reordered.map((row) => [row.id, row.sortOrder])).toEqual([
        [ATTIC_ID, 0],
        [OTHER_FLOOR_ID, 1],
      ]);
    });

    it('leaves floors in the trash and floors of other properties as they were', () => {
      seedProperty(OTHER_PROPERTY_ID);
      addFloor(ATTIC_ID, { sortOrder: 5 });
      trash('floor', ATTIC_ID);
      addFloor(OTHER_FLOOR_ID, { propertyId: OTHER_PROPERTY_ID, sortOrder: 4 });
      const before = storedFloors();

      floors.reorder(PROPERTY_ID, [UPPER_ID, GROUND_ID, CELLAR_ID]);

      expect(storedFloors().get(ATTIC_ID)).toEqual(before.get(ATTIC_ID));
      expect(storedFloors().get(OTHER_FLOOR_ID)).toEqual(before.get(OTHER_FLOOR_ID));
    });

    it('writes nothing when the order stays the same', () => {
      const before = contents();

      const reordered = floors.reorder(PROPERTY_ID, [CELLAR_ID, GROUND_ID, UPPER_ID]);

      expect(reordered).toEqual(floors.listByProperty(PROPERTY_ID));
      expect(contents()).toEqual(before);
    });

    it('accepts an empty list for a property without active floors', () => {
      seedProperty(OTHER_PROPERTY_ID);
      const before = contents();

      expect(floors.reorder(OTHER_PROPERTY_ID, [])).toEqual([]);
      expect(contents()).toEqual(before);
    });

    it.each([
      ['leaves a floor out', () => [GROUND_ID, CELLAR_ID]],
      ['names a floor twice', () => [GROUND_ID, CELLAR_ID, CELLAR_ID]],
      ['names an unknown id', () => [GROUND_ID, CELLAR_ID, UPPER_ID, MISSING_ID]],
      ['names a floor in the trash', () => [GROUND_ID, CELLAR_ID, UPPER_ID, ATTIC_ID]],
      ['names a floor of another property', () => [GROUND_ID, CELLAR_ID, UPPER_ID, OTHER_FLOOR_ID]],
    ])('throws order-mismatch and writes nothing when the list %s', (_case, floorIds) => {
      seedProperty(OTHER_PROPERTY_ID);
      addFloor(ATTIC_ID);
      trash('floor', ATTIC_ID);
      addFloor(OTHER_FLOOR_ID, { propertyId: OTHER_PROPERTY_ID });
      const before = contents();

      const error = databaseErrorOf(() => floors.reorder(PROPERTY_ID, floorIds()));

      expect(error.detail).toEqual({ code: 'order-mismatch', entity: 'floor' });
      expect(contents()).toEqual(before);
      expect(opened.client.inTransaction).toBe(false);
    });

    it.each([
      ['entity-not-found', MISSING_ID],
      ['entity-deleted', OTHER_PROPERTY_ID],
    ])('throws %s for the property and writes nothing', (code, propertyId) => {
      seedProperty(OTHER_PROPERTY_ID);
      trash('property', OTHER_PROPERTY_ID);
      const before = contents();

      const error = databaseErrorOf(() => floors.reorder(propertyId, []));

      expect(error.detail).toEqual({ code, entity: 'property', id: propertyId });
      expect(contents()).toEqual(before);
    });

    it('rolls back every floor when a later one fails, so no order is half-stored', () => {
      const before = contents();
      opened.client.exec(
        `CREATE TEMP TRIGGER fail_floor_update BEFORE UPDATE ON floor WHEN NEW.id = '${UPPER_ID}'
         BEGIN SELECT RAISE(ABORT, 'synthetic floor failure'); END`,
      );

      // The ground floor's change is written first, then the upper floor's fails.
      const error = databaseErrorOf(() =>
        floors.reorder(PROPERTY_ID, [GROUND_ID, UPPER_ID, CELLAR_ID]),
      );

      expect(error.detail).toEqual({
        code: 'write-failed',
        step: 'statement',
        reason: 'error',
        entity: 'floor',
      });
      expect(contents()).toEqual(before);
      expect(opened.client.inTransaction).toBe(false);
    });
  });
});
