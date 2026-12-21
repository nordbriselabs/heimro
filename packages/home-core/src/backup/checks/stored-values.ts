/**
 * ADR-0012 R6 on a database copy: its stored values, over every row, trashed ones included.
 * Shared by B3 of a backup (#124) and R6 of a restore (#57); the restore's comparison of
 * referenced paths with the staged files is #57's, not part of these checks.
 *
 * `checkStoredValues` runs them in this order: storage types (`storage-types.ts`), foreign keys,
 * enum values, JSON columns, the path rule. The storage types come first, so every value a later
 * check reads into JavaScript is text of at most 1 MiB.
 *
 * Each returns a `CheckFailure` – check, table, column and count, never a value – or null when
 * the copy passes. A driver error propagates as it is (ADR-0013, section 2). Every statement
 * reads to its end (`db.all`), so none stays active on expo-sqlite (#127). Tables and columns
 * come from the reference schema or from home-core's own lists, which a test holds to the
 * reference; each column is qualified with its table (`"t"."c"`). Internal: not exported from
 * `src/index.ts`.
 */
import { sql, type SQL } from 'drizzle-orm';
import type { SyncDatabase } from '../../database/types';
import { ENUM_COLUMNS, type EnumColumnRef } from '../../schema/column-kinds';
import {
  checkJsonColumnValue,
  JSON_COLUMN_SCHEMAS,
  registeredJsonSchema,
  type JsonColumnSchemas,
} from '../../schema/json-column-schemas';
import { JSON_COLUMNS, type SchemaColumnRef } from '../../schema/json-columns';
import { TEXT_VALUE_MAX_BYTES } from '../../schema/text-value-limit';
import { filePathColumnsIn, readReferencedFilePaths } from '../file-paths';
import { decodeStoredText } from '../utf8';
import { checkFailure, runPlainly, type CheckFailure, type CheckRunner } from './check-failure';
import type { ReferenceSchema } from './reference-schema';
import { checkStorageTypes } from './storage-types';

/** What `checkStoredValues` and `checkJsonColumns` check against, beyond the reference. */
export interface StoredValuesOptions {
  /** The Zod schemas of the JSON columns; `JSON_COLUMN_SCHEMAS` unless a test injects others. */
  readonly jsonSchemas?: JsonColumnSchemas;
  /**
   * Wraps each check of `checkStoredValues` (`CheckRunner`), so a caller can map a driver error by
   * the check it came from; by default it only runs it.
   */
  readonly runCheck?: CheckRunner;
}

/**
 * R6's row checks on `db`, in the order of the file comment; the first failure ends them.
 *
 * @throws whatever the single checks throw: a driver error, or a `TypeError` or
 *   `UnclassifiedColumnError` for a mistake in home-core.
 */
export function checkStoredValues(
  db: SyncDatabase,
  reference: ReferenceSchema,
  options: StoredValuesOptions = {},
): CheckFailure | null {
  const runCheck = options.runCheck ?? runPlainly;
  return (
    runCheck('storage-type', () => checkStorageTypes(db, reference)) ??
    runCheck('foreign-key', () => checkForeignKeys(db)) ??
    runCheck('enum', () => checkEnumValues(db, reference)) ??
    runCheck('json', () => checkJsonColumns(db, reference, options)) ??
    runCheck('path', () => checkFilePaths(db, reference))
  );
}

/**
 * How many characters of a table name `checkForeignKeys` reads. 64 is one more than the longest
 * name `checkFailure` reports, so a longer name arrives cut but still too long and is never
 * reported, and no name is read into JavaScript whole.
 */
const FOREIGN_KEY_TABLE_READ_CHARACTERS = 64;

/**
 * R6: `PRAGMA foreign_key_check` returns nothing. A failure is `foreign-key` with the first table
 * (by name) holding a broken reference, and how many of its references are broken. Only the
 * table's name is read, cut so that a longer name than `checkFailure` reports is never read whole.
 *
 * @throws {TypeError} if the driver returns a count that is no safe integer.
 */
export function checkForeignKeys(db: SyncDatabase): CheckFailure | null {
  const [row] = db.all<{ readonly tableName: unknown; readonly count: unknown }>(
    sql`SELECT substr(fk."table", 1, ${FOREIGN_KEY_TABLE_READ_CHARACTERS}) AS tableName,
        count(*) AS count
      FROM pragma_foreign_key_check AS fk
      GROUP BY fk."table" ORDER BY fk."table" LIMIT 1`,
  );
  if (row === undefined) return null;
  const table = typeof row.tableName === 'string' ? row.tableName : null;
  return checkFailure('foreign-key', { table, count: readCount(row.count) });
}

/**
 * R6: every enum column (`ENUM_COLUMNS`) holds only values of its current list (ADR-0011
 * point 10), `change_log.entity` and `change_log.op` included. The comparison runs in SQL, byte
 * for byte, against the list as bound parameters; NULL, allowed where the column is nullable, is
 * no unknown value. A failure is `enum` with the first column in the list's order with an
 * unknown value, and how many rows hold one.
 *
 * @throws {TypeError} if a listed column is missing from `reference` (home-core's bug), or the
 *   driver returns a count that is no safe integer.
 */
export function checkEnumValues(
  db: SyncDatabase,
  reference: ReferenceSchema,
  columns: readonly EnumColumnRef[] = ENUM_COLUMNS,
): CheckFailure | null {
  columns.forEach((column) => requireReferenceColumn(reference, column));
  for (const column of columns) {
    const { table, value } = qualified(column);
    const allowed = sql.join(
      column.values.map((allowedValue) => sql`${allowedValue}`),
      sql`, `,
    );
    // `COLLATE BINARY`: byte for byte, whatever collation the column declares.
    const count = countRows(db, table, sql`${value} COLLATE BINARY NOT IN (${allowed})`);
    if (count > 0) return checkFailure('enum', { ...column, count });
  }
  return null;
}

/**
 * Most values `checkJsonColumns` reads into JavaScript per statement. It also bounds the rows whose
 * sizes a page query adds up, so a page never scans the rest of the table. Exported for the paging
 * tests only.
 */
export const JSON_PAGE_ROWS = 16;

/**
 * Most bytes of values `checkJsonColumns` reads into JavaScript per statement (#145): 1 MiB, the
 * size of the largest value a readable row may hold (`TEXT_VALUE_MAX_BYTES`). A page holds as many
 * rows as fit, at most `JSON_PAGE_ROWS`, and always its first row, so it progresses; with the first
 * row at most `TEXT_VALUE_MAX_BYTES`, no page exceeds this budget. Without it, a crafted copy could
 * put `JSON_PAGE_ROWS` values of 1 MiB each into one page. Exported for the paging tests only.
 */
export const JSON_PAGE_MAX_BYTES = TEXT_VALUE_MAX_BYTES;

/**
 * R6: every JSON column (`JSON_COLUMNS`) passes its Zod schema (`checkJsonColumnValue`). A column
 * without a registered schema rejects every row, and only its rows are counted, no value read:
 * today only `setting.value` (M4 or M5), so a `setting` row fails. The drawing columns of
 * `annotation` and `calibration` have their schemas since schema version 5 (ADR-0041), the
 * columns `photo_alignment.transform`/`control_points` since schema version 6 (ADR-0043); R6
 * checks `photo_alignment.error_px` only for its storage type (ADR-0043 §4). A failure is `json` with
 * the first column in the list's order that has a rejected row, and how many rows it has.
 *
 * With a schema, the values are read in pages by rowid (at most `JSON_PAGE_ROWS` rows and
 * `JSON_PAGE_MAX_BYTES` bytes each), and only values that are text of at most
 * `TEXT_VALUE_MAX_BYTES` in a row with a safe rowid, read as a BLOB and decoded as strict UTF-8
 * (`decodeStoredText`): iOS expo-sqlite reads text as a C string, which ends at U+0000 and
 * replaces invalid UTF-8, so text read as text could pass on one platform and fail on another. Every other value is rejected and
 * only counted in SQL. U+0000 inside the bytes fails `JSON.parse`; non-ASCII text is decoded
 * exactly. A value whose schema check overflows the stack (`RangeError`, deeply nested input) is
 * rejected too.
 *
 * @throws {TypeError} if a listed column is missing from `reference` (home-core's bug), or the
 *   driver returns rows in a shape the query does not select.
 */
export function checkJsonColumns(
  db: SyncDatabase,
  reference: ReferenceSchema,
  options: StoredValuesOptions = {},
): CheckFailure | null {
  const schemas = options.jsonSchemas ?? JSON_COLUMN_SCHEMAS;
  JSON_COLUMNS.forEach((column) => requireReferenceColumn(reference, column));
  for (const column of JSON_COLUMNS) {
    const count =
      registeredJsonSchema(column, schemas) === undefined
        ? countRows(db, qualified(column).table, sql`1`)
        : countRejectedJson(db, column, schemas);
    if (count > 0) return checkFailure('json', { ...column, count });
  }
  return null;
}

/** One value of a JSON column as `countRejectedJson` reads it. */
interface JsonRow {
  readonly rowId: unknown;
  /** The value as a BLOB; the query has shown that it is text and not NULL. */
  readonly bytes: unknown;
}

/** How many rows of `column` its registered schema rejects, unreadable values included. */
function countRejectedJson(
  db: SyncDatabase,
  column: SchemaColumnRef,
  schemas: JsonColumnSchemas,
): number {
  const { table, value } = qualified(column);
  // `IS NOT NULL AND typeof = 'text'` before `decodeStoredText`, which reads a driver's null as
  // the empty text (a zero-length BLOB): it never decides whether a value is NULL (#122). A row
  // whose rowid JavaScript cannot read exactly is never paged, since the next page starts after
  // it; home-core never stores one (SQLite counts rowids up from 1).
  const readable = sql`(${value} IS NOT NULL AND typeof(${value}) = 'text'
    AND length(CAST(${value} AS BLOB)) <= ${TEXT_VALUE_MAX_BYTES}
    AND ${table}.rowid BETWEEN ${-Number.MAX_SAFE_INTEGER} AND ${Number.MAX_SAFE_INTEGER})`;
  let rejected = countRows(db, table, sql`NOT ${readable}`);
  // Below every rowid paged, and exact as a double (−2^53).
  let afterRowId = -Number.MAX_SAFE_INTEGER - 1;
  for (;;) {
    const rows = db.all<JsonRow>(jsonPageQuery({ table, value, readable, afterRowId }));
    const last = rows.at(-1);
    if (last === undefined) return rejected;
    for (const row of rows) {
      if (isRejectedJson(column, row.bytes, schemas)) rejected += 1;
    }
    afterRowId = readRowId(last.rowId);
  }
}

/** What `jsonPageQuery` reads: the column, which rows count as readable, and where to start. */
interface JsonPageQueryParts {
  readonly table: SQL;
  readonly value: SQL;
  readonly readable: SQL;
  /** The page starts after this rowid. */
  readonly afterRowId: number;
}

/**
 * The next page of readable values after `afterRowId`, by rowid: the first `JSON_PAGE_ROWS` rows,
 * cut after the last one whose running sum of bytes stays within `JSON_PAGE_MAX_BYTES`, and always
 * the first. The sizes are added up in SQL from the stored bytes, so a value is read into
 * JavaScript only once it is in the page. One statement, read to its end by `db.all` (#127).
 */
function jsonPageQuery({ table, value, readable, afterRowId }: JsonPageQueryParts): SQL {
  return sql`SELECT page.rowId AS rowId, CAST(${value} AS BLOB) AS bytes
    FROM (
      SELECT sized.rowId AS rowId,
        sum(sized.size) OVER (ORDER BY sized.rowId ROWS UNBOUNDED PRECEDING) AS runningBytes,
        row_number() OVER (ORDER BY sized.rowId) AS position
      FROM (
        SELECT ${table}.rowid AS rowId, length(CAST(${value} AS BLOB)) AS size
        FROM main.${table}
        WHERE ${table}.rowid > ${afterRowId} AND ${readable}
        ORDER BY ${table}.rowid LIMIT ${JSON_PAGE_ROWS}
      ) AS sized
    ) AS page
    JOIN main.${table} ON ${table}.rowid = page.rowId
    WHERE page.position = 1 OR page.runningBytes <= ${JSON_PAGE_MAX_BYTES}
    ORDER BY page.rowId`;
}

/**
 * True if `bytes`, one value of `column` as `countRejectedJson` reads it, is no strict UTF-8 or
 * fails `checkJsonColumnValue`. A `RangeError` from the schema check – the stack overflow of deeply
 * nested input, which `TEXT_VALUE_MAX_BYTES` does not bound (`packages/home-core/CLAUDE.md`) – is a
 * rejection as well: such a value is no value the app could have written.
 *
 * @throws whatever else the schema check throws, which would be home-core's bug.
 */
function isRejectedJson(
  column: SchemaColumnRef,
  bytes: unknown,
  schemas: JsonColumnSchemas,
): boolean {
  const text = decodeStoredText(bytes);
  if (text === null) return true;
  try {
    return checkJsonColumnValue(column, text, schemas) !== null;
  } catch (error) {
    // Handled, not swallowed: an overflow is this value's rejection, and its message says nothing.
    if (error instanceof RangeError) return true;
    throw error;
  }
}

/**
 * R6: every value of every file path column of `reference` (`filePathColumnsIn`) passes the path
 * rule of ADR-0012 §1, trashed rows included (`readReferencedFilePaths`). A failure is `path` with
 * the first such column that holds a value breaking it, and how many rows do.
 */
export function checkFilePaths(db: SyncDatabase, reference: ReferenceSchema): CheckFailure | null {
  const { invalid } = readReferencedFilePaths(db, filePathColumnsIn(reference.tables));
  return invalid === null ? null : checkFailure('path', invalid);
}

/**
 * Throws unless `column` is a column of an ordinary table of `reference`: a list of home-core's
 * that names another column is a bug, and querying it would fail on the copy as if the copy were
 * damaged.
 */
function requireReferenceColumn(reference: ReferenceSchema, column: SchemaColumnRef): void {
  const table = reference.tables.find((candidate) => candidate.name === column.table);
  const found =
    table !== undefined &&
    !table.isVirtual &&
    table.columns.some((candidate) => candidate.name === column.column);
  if (!found) {
    throw new TypeError(
      `the column ${column.table}.${column.column} is not in the reference schema`,
    );
  }
}

/**
 * `column`'s table and its value, qualified with the table. The names come from `ENUM_COLUMNS` or
 * `JSON_COLUMNS` and reach `sql.identifier` only after `requireReferenceColumn` has shown that they
 * are in the reference schema, never from the copy (`packages/home-core/CLAUDE.md`).
 */
function qualified(column: SchemaColumnRef): { readonly table: SQL; readonly value: SQL } {
  const table = sql`${sql.identifier(column.table)}`;
  return { table, value: sql`${table}.${sql.identifier(column.column)}` };
}

/** How many rows of `table` match `condition`. */
function countRows(db: SyncDatabase, table: SQL, condition: SQL): number {
  const [row] = db.all<{ readonly count: unknown }>(
    sql`SELECT count(*) AS count FROM main.${table} WHERE ${condition}`,
  );
  return readCount(row?.count);
}

/**
 * A count the driver returned, as a number.
 *
 * @throws {TypeError} for anything but a non-negative safe integer.
 */
function readCount(count: unknown): number {
  if (typeof count === 'number' && Number.isSafeInteger(count) && count >= 0) return count;
  throw new TypeError('the driver returned no row count');
}

/**
 * A rowid the driver returned, as a number. The query pages only rowids within ±(2^53−1).
 *
 * @throws {TypeError} for anything but a safe integer.
 */
function readRowId(rowId: unknown): number {
  if (typeof rowId === 'number' && Number.isSafeInteger(rowId)) return rowId;
  throw new TypeError('the driver returned no safe rowid');
}
