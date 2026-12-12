import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { changeLog } from '../schema/change-log';
import { room } from '../schema/tables';
import { writeTransaction } from '../store/transaction';
import { openMigratedDatabase, type MigratedTestDatabase } from '../testing/migrated-database';
import type { EntityId } from '../sync';
import {
  databaseErrorOf,
  NON_STRING_IDS,
  refusedBeforeSql,
  steppingClock,
  valueOf,
} from '../testing/repository-test-kit';
import type { RepositoryContext } from './context';
import { createFloorRepository } from './floor-repository';
import { createPropertyRepository } from './property-repository';
import { createRoomRepository } from './room-repository';
import { appendedSortOrder, isPermutationOf, reorderChildren } from './sibling-order';

// Synthetic IDs.
const A = 'floor-a';
const B = 'floor-b';
const C = 'floor-c';

describe('isPermutationOf', () => {
  it('accepts every active ID exactly once, in any order', () => {
    expect(isPermutationOf([A, B, C], [A, B, C])).toBe(true);
    expect(isPermutationOf([C, A, B], [A, B, C])).toBe(true);
  });

  it('accepts an empty list for a parent without active children', () => {
    expect(isPermutationOf([], [])).toBe(true);
  });

  it.each([
    ['leaves an active ID out', [A, B]],
    ['adds an ID that is not active', [A, B, C, 'floor-d']],
    ['names an ID twice instead of another', [A, B, B]],
    ['replaces an active ID by another', [A, B, 'floor-d']],
    ['is empty while children are active', []],
  ])('refuses a list that %s', (_case, orderedIds) => {
    expect(isPermutationOf(orderedIds, [A, B, C])).toBe(false);
  });

  it('refuses a non-empty list for a parent without active children', () => {
    expect(isPermutationOf([A], [])).toBe(false);
  });
});

describe('reorderChildren', () => {
  // Synthetic data only.
  const PROPERTY_ID = '019a8f3c-5e2b-7d41-9c3a-000000000001';
  const FLOOR_ID = '019a8f3c-5e2b-7d41-9c3a-000000000011';
  const KITCHEN_ID = '019a8f3c-5e2b-7d41-9c3a-000000000031';
  const BATH_ID = '019a8f3c-5e2b-7d41-9c3a-000000000032';
  const MISSING_ID = '019a8f3c-5e2b-7d41-9c3a-0000000000ff';

  let opened: MigratedTestDatabase;
  let context: RepositoryContext;

  const contents = () => ({
    rooms: opened.database.select().from(room).all(),
    changeLog: opened.database.select().from(changeLog).all(),
  });

  beforeEach(() => {
    opened = openMigratedDatabase();
    context = { db: opened.database, clock: steppingClock(), deviceId: opened.deviceId };
    valueOf(createPropertyRepository(context).create(PROPERTY_ID, { name: 'Haus am See' }));
    valueOf(
      createFloorRepository(context).create(FLOOR_ID, { propertyId: PROPERTY_ID, name: 'EG' }),
    );
    const rooms = createRoomRepository(context);
    valueOf(rooms.create(KITCHEN_ID, { floorId: FLOOR_ID, name: 'Küche' }));
    valueOf(rooms.create(BATH_ID, { floorId: FLOOR_ID, name: 'Bad' }));
  });

  afterEach(() => {
    if (opened.client.open) opened.client.close();
  });

  it('checks no parent: below a missing one it finds no children, and the caller checks the chain', () => {
    const reordered = writeTransaction(context, (writer) =>
      reorderChildren(writer, { entity: 'room', parentId: MISSING_ID, orderedIds: [] }),
    );

    expect(reordered).toEqual([]);
  });

  it('leaves the Writer usable after order-mismatch, so the caller may go on in its transaction', () => {
    const before = contents();

    const reordered = writeTransaction(context, (writer) => {
      const stale = { entity: 'room', parentId: FLOOR_ID, orderedIds: [BATH_ID] } as const;
      const refused = databaseErrorOf(() => reorderChildren(writer, stale));
      expect(refused.detail).toEqual({ code: 'order-mismatch', entity: 'room' });
      expect(contents()).toEqual(before);
      return reorderChildren(writer, { ...stale, orderedIds: [BATH_ID, KITCHEN_ID] });
    });

    expect(reordered.map((row) => [row.id, row.sortOrder])).toEqual([
      [BATH_ID, 0],
      [KITCHEN_ID, 1],
    ]);
    expect(opened.client.inTransaction).toBe(false);
  });

  /** Each entity with its parent column; an untyped caller can pass anything as the parent ID. */
  const PARENT_ID_CASES = (['floor', 'room'] as const).flatMap((entity) =>
    NON_STRING_IDS.map(([idCase, parentId]) => [entity, idCase, parentId] as const),
  );
  const PARENT_COLUMNS = { floor: 'property_id', room: 'floor_id' } as const;

  it.each(PARENT_ID_CASES)(
    'refuses a %s reorder below %s as invalidId before any SQL, and the Writer stays usable',
    (entity, _idCase, parentId) => {
      const before = contents();

      writeTransaction(context, (writer) => {
        const order = { parentId: parentId as EntityId, orderedIds: [] };
        const rejection = refusedBeforeSql(writer, (counted) =>
          entity === 'floor'
            ? reorderChildren(counted, { ...order, entity })
            : reorderChildren(counted, { ...order, entity }),
        );
        expect(rejection).toMatchObject({
          code: 'invalidId',
          entity,
          column: PARENT_COLUMNS[entity],
        });
        expect(appendedSortOrder(writer, { entity: 'room', parentId: FLOOR_ID })).toBe(2);
      });

      expect(contents()).toEqual(before);
    },
  );

  it.each(PARENT_ID_CASES)(
    'refuses the appended sort_order of a %s below %s as invalidId before any SQL',
    (entity, _idCase, parentId) => {
      writeTransaction(context, (writer) => {
        const rejection = refusedBeforeSql(writer, (counted) =>
          appendedSortOrder(counted, { entity, parentId: parentId as EntityId }),
        );
        expect(rejection).toMatchObject({
          code: 'invalidId',
          entity,
          column: PARENT_COLUMNS[entity],
        });
      });
    },
  );
});
