import { is } from 'drizzle-orm';
import { getTableConfig, SQLiteInteger, type SQLiteTable } from 'drizzle-orm/sqlite-core';
import { describe, expect, it } from 'vitest';
import { SYNCED_ENTITIES } from '../sync';
import * as schema from './index';
import type { SchemaColumnRef } from './json-columns';
import { TIMESTAMP_COLUMNS, TIMESTAMP_LIMIT } from './timestamp-columns';

const ALL_TABLES: readonly SQLiteTable[] = Object.values(schema);

const key = ({ table, column }: SchemaColumnRef) => `${table}.${column}`;

/** Every INTEGER column in `mode: 'number'` of the schema, as `table.column`. */
function numberColumnsOfSchema(): ReadonlySet<string> {
  return new Set(
    ALL_TABLES.flatMap((table) => {
      const config = getTableConfig(table);
      return config.columns
        .filter((column) => is(column, SQLiteInteger))
        .map((column) => key({ table: config.name, column: column.name }));
    }),
  );
}

const listed = TIMESTAMP_COLUMNS.map(key);

describe('TIMESTAMP_LIMIT', () => {
  // Part of the stored format (ADR-0012 R6) and of backup format v1: it never changes.
  it('pins the bound at 8.64e15 ms', () => {
    expect(TIMESTAMP_LIMIT).toBe(8_640_000_000_000_000);
  });

  it('is the range of a JavaScript Date in both directions', () => {
    expect(new Date(TIMESTAMP_LIMIT).getTime()).toBe(TIMESTAMP_LIMIT);
    expect(new Date(-TIMESTAMP_LIMIT).getTime()).toBe(-TIMESTAMP_LIMIT);
    expect(new Date(TIMESTAMP_LIMIT + 1).getTime()).toBeNaN();
    expect(new Date(-TIMESTAMP_LIMIT - 1).getTime()).toBeNaN();
  });

  it('lies within the safe integers, so a safe integer can be beyond it', () => {
    expect(Number.isSafeInteger(TIMESTAMP_LIMIT + 1)).toBe(true);
  });
});

describe('TIMESTAMP_COLUMNS', () => {
  it('lists the sync timestamps of every synced table, photo.taken_at and those of change_log', () => {
    const syncTimestamps = SYNCED_ENTITIES.flatMap((table) => [
      `${table}.created_at`,
      `${table}.updated_at`,
      `${table}.deleted_at`,
    ]);

    expect(listed).toEqual([
      ...syncTimestamps,
      'photo.taken_at',
      'change_log.changed_at',
      'change_log.synced_at',
    ]);
  });

  it('names only INTEGER columns in number mode that exist, each once', () => {
    const numberColumns = numberColumnsOfSchema();

    expect(listed.filter((column) => !numberColumns.has(column))).toEqual([]);
    expect(new Set(listed).size).toBe(listed.length);
  });

  it('is frozen, entries included, so no caller can widen or narrow the check', () => {
    expect(Object.isFrozen(TIMESTAMP_COLUMNS)).toBe(true);
    for (const entry of TIMESTAMP_COLUMNS) expect(Object.isFrozen(entry)).toBe(true);
  });
});
