/**
 * The enum and boolean columns of the schema, machine-readable, for the stored-value checks of a
 * database copy (ADR-0012 R6). For home-core only, like `json-columns.ts`; not exported from
 * `src/index.ts`, and not from `src/schema/index.ts` either, which holds tables only.
 *
 * Both lists are derived from the Drizzle tables of `src/schema/index.ts`, as the write helpers
 * (`src/store/entity-writes.ts`) read them: an enum column carries `column.enumValues`, a boolean
 * column is a `SQLiteBoolean`. So a new enum value or boolean column counts in R6 with no further
 * code change. Only the lists come from Drizzle: R6 takes the tables and columns it reads from the
 * reference schema built by the migrations, and a test checks that every listed column exists
 * there (`src/backup/checks/stored-values.test.ts`).
 */
import { getTableColumns, getTableName, is } from 'drizzle-orm';
import { SQLiteBoolean, type SQLiteTable } from 'drizzle-orm/sqlite-core';
import * as schema from './index';
import type { SchemaColumnRef } from './json-columns';

/** An enum column and the values it may hold, by their stored SQLite names. */
export interface EnumColumnRef extends SchemaColumnRef {
  readonly values: readonly string[];
}

/**
 * Every table of `src/schema/index.ts`, by SQLite name (UTF-16 code unit order, as the reference
 * schema orders its tables), so both lists keep one order whatever the export order.
 */
const TABLES: readonly SQLiteTable[] = Object.values<SQLiteTable>(schema).sort((a, b) =>
  getTableName(a) < getTableName(b) ? -1 : 1,
);

const tableColumns = (table: SQLiteTable) => Object.values(getTableColumns(table));

/**
 * Every enum column (`text(name, { enum: … })`) with its current list, by table name, then column
 * order. Frozen, values included: it is a security list, like `JSON_COLUMNS`.
 */
export const ENUM_COLUMNS: readonly EnumColumnRef[] = Object.freeze(
  TABLES.flatMap((table) =>
    tableColumns(table).flatMap((column) => {
      const values: readonly string[] | undefined = column.enumValues;
      if (values === undefined) return [];
      return [
        Object.freeze({
          table: getTableName(table),
          column: column.name,
          values: Object.freeze([...values]),
        }),
      ];
    }),
  ),
);

/**
 * Every boolean column (`integer(name, { mode: 'boolean' })`), by table name, then column order.
 * R6 accepts exactly 0 or 1 in them (founder decision of 25.11., #122). Frozen, like
 * `ENUM_COLUMNS`.
 */
export const BOOLEAN_COLUMNS: readonly SchemaColumnRef[] = Object.freeze(
  TABLES.flatMap((table) =>
    tableColumns(table)
      .filter((column) => is(column, SQLiteBoolean))
      .map((column) => Object.freeze({ table: getTableName(table), column: column.name })),
  ),
);
