import { eq, getTableColumns, not, sql, type SQL } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, expectTypeOf, it } from 'vitest';
import { property } from '../schema/tables';
import type { SyncedRow } from '../store/synced-tables';
import { openMigratedDatabase, type MigratedTestDatabase } from '../testing/migrated-database';
import { databaseErrorOf, TEST_START } from '../testing/repository-test-kit';
import { entityColumns, readRows, whereActive } from './reads';

// Synthetic data only.
const ACTIVE_ID = '019a8f3c-5e2b-7d41-9c3a-000000000001';
const TRASHED_ID = '019a8f3c-5e2b-7d41-9c3a-000000000002';
const STORED_AT = TEST_START;

describe('repository reads', () => {
  let opened: MigratedTestDatabase;

  beforeEach(() => {
    opened = openMigratedDatabase();
    // Seeded with plain SQL: these tests are about reading, the write path has its own.
    const insert = opened.client.prepare(
      `INSERT INTO property (id, name, address, cover_photo_id, created_at, updated_at, deleted_at)
       VALUES (?, ?, NULL, NULL, ?, ?, ?)`,
    );
    insert.run(ACTIVE_ID, 'Synthetic house', STORED_AT, STORED_AT, null);
    insert.run(TRASHED_ID, 'Synthetic trashed house', STORED_AT, STORED_AT, STORED_AT);
  });

  afterEach(() => {
    if (opened.client.open) opened.client.close();
  });

  describe('whereActive', () => {
    const idsWhere = (condition: ReturnType<typeof whereActive>) =>
      opened.database
        .select({ id: property.id })
        .from(property)
        .where(condition)
        .all()
        .map((row) => row.id);

    it('leaves rows in the trash out', () => {
      expect(idsWhere(whereActive(property))).toEqual([ACTIVE_ID]);
    });

    it('is always a condition, never undefined', () => {
      expectTypeOf(whereActive(property)).toEqualTypeOf<SQL>();
      expect(whereActive(property)).toBeDefined();
    });

    it('keeps the trash filter when a condition has an or of its own', () => {
      const eitherId = sql`${property.id} = ${ACTIVE_ID} or ${property.id} = ${TRASHED_ID}`;

      expect(idsWhere(whereActive(property, eitherId))).toEqual([ACTIVE_ID]);
    });

    it('stays one condition when embedded in another, such as not(...)', () => {
      // Without parentheses around the whole condition, `not` would bind to its first part only:
      // `not (deleted_at is null) and (id = …)` selects nothing here.
      const notActiveWithId = not(whereActive(property, eq(property.id, ACTIVE_ID)));

      expect(idsWhere(notActiveWithId)).toEqual([TRASHED_ID]);
    });

    it('adds every further condition', () => {
      expect(idsWhere(whereActive(property, eq(property.id, ACTIVE_ID)))).toEqual([ACTIVE_ID]);
      expect(idsWhere(whereActive(property, eq(property.id, TRASHED_ID)))).toEqual([]);
      expect(
        idsWhere(
          whereActive(property, eq(property.id, ACTIVE_ID), eq(property.name, 'Another name')),
        ),
      ).toEqual([]);
    });
  });

  // ADR-0026, "`home-core` public API": the trash group marker never reaches an entity.
  describe('entityColumns', () => {
    it('selects every column but the trash group marker, also when one is stored', () => {
      opened.client
        .prepare('UPDATE property SET trash_group_id = ? WHERE id = ?')
        .run('synthetic-stale-group', ACTIVE_ID);

      const rows = opened.database
        .select(entityColumns(property))
        .from(property)
        .where(whereActive(property))
        .all();

      expect(rows).toEqual([
        {
          id: ACTIVE_ID,
          name: 'Synthetic house',
          address: null,
          coverPhotoId: null,
          createdAt: STORED_AT,
          updatedAt: STORED_AT,
          deletedAt: null,
        },
      ]);
      expectTypeOf(rows).toEqualTypeOf<SyncedRow<'property'>[]>();
    });

    it('leaves the table and its columns as they are', () => {
      const before = Object.keys(getTableColumns(property));

      const columns = entityColumns(property);

      expect(Object.keys(columns)).toEqual(before.filter((key) => key !== 'trashGroupId'));
      expect(Object.keys(getTableColumns(property))).toEqual(before);
    });
  });

  describe('readRows', () => {
    it('returns what the read returns', () => {
      expect(readRows('property', () => 'synthetic result')).toBe('synthetic result');
    });

    it('turns a driver error into read-failed, with the error as hidden cause only', () => {
      opened.client.close();

      const error = databaseErrorOf(() =>
        readRows('property', () =>
          opened.database
            .select()
            .from(property)
            .where(whereActive(property, eq(property.id, ACTIVE_ID)))
            .get(),
        ),
      );

      expect(error.detail).toEqual({ code: 'read-failed', entity: 'property' });
      expect(error.message).toBe('read-failed');
      expect(error.cause).toBeInstanceOf(Error);
      expect(JSON.stringify(error)).not.toContain(ACTIVE_ID);
    });
  });
});
