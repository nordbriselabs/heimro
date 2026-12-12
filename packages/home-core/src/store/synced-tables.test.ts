import { getTableColumns, getTableName, is } from 'drizzle-orm';
import {
  blob,
  integer,
  real,
  SQLiteBoolean,
  SQLiteInteger,
  SQLiteReal,
  sqliteTable,
  SQLiteText,
  text,
  type SQLiteColumn,
  type SQLiteTable,
} from 'drizzle-orm/sqlite-core';
import { describe, expect, it } from 'vitest';
import { TIMESTAMP_COLUMNS } from '../schema/timestamp-columns';
import { SYNCED_ENTITIES, type SyncedEntity } from '../sync';
import { SYNCED_TABLES } from './synced-tables';

/**
 * True if the write helpers check values of `column` by its class (`src/store/entity-writes.ts`):
 * an INTEGER column is a `SQLiteInteger` (`unsafeInteger`) or a `SQLiteBoolean`
 * (`wrongValueType`), a REAL column a `SQLiteReal` (`wrongValueType`), a TEXT column a
 * `SQLiteText` (`wrongValueType` and the string checks). Anything else, such as a `timestamp_ms`
 * or JSON mode column or a BLOB, would slip past the checks.
 */
function isCheckedColumn(column: SQLiteColumn): boolean {
  switch (column.getSQLType()) {
    case 'integer':
      return is(column, SQLiteInteger) || is(column, SQLiteBoolean);
    case 'text':
      return is(column, SQLiteText);
    case 'real':
      return is(column, SQLiteReal);
    default:
      return false;
  }
}

/** The SQLite names of the columns of `table` that `isCheckedColumn` refuses. */
const uncheckedColumns = (table: SQLiteTable): string[] =>
  Object.values(getTableColumns(table))
    .filter((column) => !isCheckedColumn(column))
    .map((column) => column.name);

/**
 * Every INTEGER column of a synced table that is neither a ms timestamp (`TIMESTAMP_COLUMNS`) nor
 * a boolean: orders, sizes and cents, which the helpers check as safe integers only. A new INTEGER
 * column goes here or into `TIMESTAMP_COLUMNS`; its name alone never decides.
 */
const PLAIN_INTEGER_COLUMNS: Readonly<Record<SyncedEntity, readonly string[]>> = {
  property: [],
  floor: ['sort_order'],
  room: ['sort_order'],
  wall: ['width_cm', 'height_cm'],
  photo: ['width_px', 'height_px'],
  annotation: [],
  measurement: [],
  calibration: [],
  photo_alignment: [],
  material: [],
  device: [],
  document: ['amount_cents'],
  reminder: [],
  contact: [],
  event: ['cost_cents'],
  event_photo: [],
  event_material: [],
  event_document: [],
  setting: [],
};

const columnKey = (table: string, column: string): string => `${table}.${column}`;

const timestampKeys: ReadonlySet<string> = new Set(
  TIMESTAMP_COLUMNS.map(({ table, column }) => columnKey(table, column)),
);

const plainIntegerKeys: ReadonlySet<string> = new Set(
  Object.entries(PLAIN_INTEGER_COLUMNS).flatMap(([table, columns]) =>
    columns.map((column) => columnKey(table, column)),
  ),
);

/** How the write helpers check an INTEGER column of the table `tableName`, or null if unclassified. */
function integerClassOf(
  tableName: string,
  column: SQLiteColumn,
): 'timestamp' | 'boolean' | 'plain' | null {
  if (is(column, SQLiteBoolean)) return 'boolean';
  // A `timestamp_ms` column, say, is no `SQLiteInteger`: listing its name does not classify it.
  if (!is(column, SQLiteInteger)) return null;
  const key = columnKey(tableName, column.name);
  if (timestampKeys.has(key)) return 'timestamp';
  if (plainIntegerKeys.has(key)) return 'plain';
  return null;
}

/** The SQLite names of the INTEGER columns of `table` that are in no class. */
function unclassifiedIntegerColumns(table: SQLiteTable): string[] {
  const tableName = getTableName(table);
  return Object.values(getTableColumns(table))
    .filter((column) => column.getSQLType() === 'integer')
    .filter((column) => integerClassOf(tableName, column) === null)
    .map((column) => column.name);
}

describe('SYNCED_TABLES', () => {
  it('has one table per synced entity, in the order of SYNCED_ENTITIES', () => {
    expect(Object.keys(SYNCED_TABLES)).toEqual([...SYNCED_ENTITIES]);
  });

  it('covers the core, the drawing, the record, the timeline and the setting tables', () => {
    expect(Object.keys(SYNCED_TABLES)).toEqual([
      'property',
      'floor',
      'room',
      'wall',
      'photo',
      'annotation',
      'measurement',
      'calibration',
      'photo_alignment',
      'material',
      'device',
      'document',
      'reminder',
      'contact',
      'event',
      'event_photo',
      'event_material',
      'event_document',
      'setting',
    ]);
  });

  it.each(SYNCED_ENTITIES)('maps %s to the table of that SQLite name', (entity) => {
    expect(getTableName(SYNCED_TABLES[entity])).toBe(entity);
  });

  it('is frozen, so no caller can swap a table', () => {
    expect(Object.isFrozen(SYNCED_TABLES)).toBe(true);
  });

  it.each(SYNCED_ENTITIES)(
    'builds every column of %s with a class the write helpers check',
    (entity) => {
      expect(uncheckedColumns(SYNCED_TABLES[entity])).toEqual([]);
    },
  );

  it('tells the column classes the write helpers do not check', () => {
    const synthetic = sqliteTable('synthetic', {
      count: integer('count', { mode: 'number' }),
      flag: integer('flag', { mode: 'boolean' }),
      label: text('label'),
      measure: real('measure'),
      takenAt: integer('taken_at', { mode: 'timestamp_ms' }),
      points: text('points', { mode: 'json' }),
      raw: blob('raw'),
    });

    expect(uncheckedColumns(synthetic)).toEqual(['taken_at', 'points', 'raw']);
  });
});

describe('the INTEGER columns of the synced tables (#98)', () => {
  it.each(SYNCED_ENTITIES)(
    'classifies every INTEGER column of %s as timestamp, boolean or plain integer',
    (entity) => {
      expect(unclassifiedIntegerColumns(SYNCED_TABLES[entity])).toEqual([]);
    },
  );

  it('lists only INTEGER columns of the synced tables that exist, each in one list', () => {
    const synced: ReadonlySet<string> = new Set(SYNCED_ENTITIES);
    const numberColumns = SYNCED_ENTITIES.flatMap((entity) =>
      Object.values(getTableColumns(SYNCED_TABLES[entity]))
        .filter((column) => is(column, SQLiteInteger))
        .map((column) => columnKey(entity, column.name)),
    );
    const listed = [
      ...TIMESTAMP_COLUMNS.filter(({ table }) => synced.has(table)).map(({ table, column }) =>
        columnKey(table, column),
      ),
      ...plainIntegerKeys,
    ];

    expect(listed.sort()).toEqual(numberColumns.sort());
  });

  it('6: fails for a new INTEGER column until it is classified, whatever its name', () => {
    const photoWithNewColumns = sqliteTable('photo', {
      widthPx: integer('width_px', { mode: 'number' }),
      takenAt: integer('taken_at', { mode: 'number' }),
      createdAt: integer('created_at', { mode: 'number' }),
      isFavourite: integer('is_favourite', { mode: 'boolean' }),
      rating: integer('rating', { mode: 'number' }),
      editedAt: integer('edited_at', { mode: 'number' }),
      deletedAt: integer('deleted_at', { mode: 'timestamp_ms' }),
    });

    expect(unclassifiedIntegerColumns(photoWithNewColumns)).toEqual([
      'rating',
      'edited_at',
      'deleted_at',
    ]);
  });
});
