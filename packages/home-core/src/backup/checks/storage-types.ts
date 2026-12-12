/**
 * ADR-0012 R6, first part: the storage types of every stored value of a database copy, over every
 * row, trashed ones included. Shared by B3 of a backup and R6 of a restore (#56, #57). It runs
 * before the other R6 checks (`stored-values.ts`), so every value they read into JavaScript is
 * already known to be of its column's type and within 1 MiB.
 *
 * Every table and column comes from the reference schema, never from the copy (R4); virtual
 * tables are skipped (they hold derived data only). Each column is qualified with its table
 * (`"t"."c"`, `sql.identifier`, the one use `packages/home-core/CLAUDE.md` allows in
 * `src/backup/`): expo-sqlite's SQLite reads an unknown double-quoted name as a string. No value
 * is read into JavaScript: one scan per table counts, per column, the rows that break its rule.
 *
 * Internal: not exported from `src/index.ts`.
 */
import { sql, type SQL } from 'drizzle-orm';
import type { SyncDatabase } from '../../database/types';
import { BOOLEAN_COLUMNS } from '../../schema/column-kinds';
import type { SchemaColumnRef } from '../../schema/json-columns';
import { TEXT_VALUE_MAX_BYTES } from '../../schema/text-value-limit';
import { TIMESTAMP_COLUMNS, TIMESTAMP_LIMIT } from '../../schema/timestamp-columns';
import type { SchemaColumn } from '../file-paths';
import { checkFailure, type CheckFailure } from './check-failure';
import type { ReferenceSchema } from './reference-schema';

/**
 * How R6 checks the values of a column:
 * - `text`: stored as text, at most `TEXT_VALUE_MAX_BYTES` in UTF-8;
 * - `integer`: an integer within ±(2^53−1), so JavaScript reads it exactly;
 * - `timestamp`: an integer ms timestamp within ±`TIMESTAMP_LIMIT` (ADR-0007);
 * - `boolean`: the integer 0 or 1 (founder decision of 25.11., #122);
 * - `real`: stored as a floating point number.
 */
export type StorageKind = 'text' | 'integer' | 'timestamp' | 'boolean' | 'real';

/** The rule of one column: its kind, and whether NULL is allowed. */
export interface StorageRule {
  readonly column: string;
  readonly kind: StorageKind;
  readonly nullable: boolean;
}

/**
 * SQLite's own table of `AUTOINCREMENT` counters. Its columns have no declared type, so they get
 * their rules here: `seq` must stay a safe integer, or the next `change_log.id` would not read
 * exactly and an insert near 2^63 would fail with `SQLITE_FULL` (security review of #140).
 */
const SEQUENCE_TABLE = 'sqlite_sequence';
const SEQUENCE_RULES: Readonly<Record<string, StorageKind>> = Object.freeze({
  name: 'text',
  seq: 'integer',
});

/**
 * The ms timestamp of the migration history, which the runner creates and Drizzle does not know
 * (`SCHEMA_MIGRATION_DDL`). R4 (e) does not compare it, so R6 bounds it (#140).
 */
const HISTORY_TIMESTAMP: SchemaColumnRef = Object.freeze({
  table: 'schema_migration',
  column: 'applied_at',
});

/** `pragma_table_xinfo.hidden` of an ordinary column; 2 and 3 are generated columns. */
const ORDINARY_COLUMN = 0;

const columnKey = (table: string, column: string): string => `${table}.${column}`;

const TIMESTAMP_KEYS: ReadonlySet<string> = new Set(
  [...TIMESTAMP_COLUMNS, HISTORY_TIMESTAMP].map(({ table, column }) => columnKey(table, column)),
);

const BOOLEAN_KEYS: ReadonlySet<string> = new Set(
  BOOLEAN_COLUMNS.map(({ table, column }) => columnKey(table, column)),
);

/**
 * A column of the reference schema that R6 has no rule for: a declared type other than `text`,
 * `integer` and `real`, or a generated column. It is home-core's own schema, so this is a bug in
 * home-core (a migration added a column nobody classified), never a failure of the copy; a test
 * over the bundled reference fails first. Kept out of the public API; it names the column, which
 * comes from home-core's migrations, never from the copy.
 */
export class UnclassifiedColumnError extends Error {
  override readonly name = 'UnclassifiedColumnError';
  readonly code = 'unclassifiedColumn';

  constructor(table: string, column: string) {
    super(`the column ${table}.${column} of the reference schema has no storage rule`);
  }
}

/**
 * The storage rule of `column` of the reference table `table`, from its declared type and the
 * lists of timestamp and boolean columns. `sqlite_sequence` has its own rules, and neither of its
 * columns may be NULL (SQLite never writes one).
 *
 * @throws {UnclassifiedColumnError} for a generated column or an unknown declared type.
 */
export function storageRuleOf(table: string, column: SchemaColumn): StorageRule {
  if (column.hidden !== ORDINARY_COLUMN) throw new UnclassifiedColumnError(table, column.name);
  const kind = storageKindOf(table, column);
  const nullable = table !== SEQUENCE_TABLE && !column.notNull;
  return Object.freeze({ column: column.name, kind, nullable });
}

function storageKindOf(table: string, column: SchemaColumn): StorageKind {
  if (table === SEQUENCE_TABLE) {
    const kind = Object.hasOwn(SEQUENCE_RULES, column.name)
      ? SEQUENCE_RULES[column.name]
      : undefined;
    if (kind === undefined) throw new UnclassifiedColumnError(table, column.name);
    return kind;
  }
  switch (column.type) {
    case 'text':
      return 'text';
    case 'real':
      return 'real';
    case 'integer':
      return integerKindOf(columnKey(table, column.name));
    default:
      throw new UnclassifiedColumnError(table, column.name);
  }
}

function integerKindOf(key: string): StorageKind {
  if (BOOLEAN_KEYS.has(key)) return 'boolean';
  if (TIMESTAMP_KEYS.has(key)) return 'timestamp';
  return 'integer';
}

/**
 * R6, storage types: every value of every column of every ordinary table of `reference` has the
 * type its rule (`storageRuleOf`) allows, or is NULL where the column is nullable, and lies within
 * the rule's range. The rules are built for every table before the first scan, so an unclassified
 * column throws before any statement runs on the copy.
 *
 * A failure is `storage-type` with the first table (by name) and column (by position) that has a
 * row breaking its rule, and how many rows do.
 *
 * @throws {UnclassifiedColumnError} if the reference has a column without a rule (home-core's bug).
 * @throws {TypeError} if the driver returns a count that is no safe integer.
 */
export function checkStorageTypes(
  db: SyncDatabase,
  reference: ReferenceSchema,
): CheckFailure | null {
  const tables = reference.tables
    .filter((table) => !table.isVirtual)
    .map((table) => ({
      name: table.name,
      rules: table.columns.map((column) => storageRuleOf(table.name, column)),
    }));
  for (const table of tables) {
    const failure = scanTable(db, table.name, table.rules);
    if (failure !== null) return failure;
  }
  return null;
}

/** One scan of `table`: per column, how many rows break its rule. */
function scanTable(
  db: SyncDatabase,
  table: string,
  rules: readonly StorageRule[],
): CheckFailure | null {
  const tableName = sql.identifier(table);
  // Each count is aliased with its column's own name, read from the reference schema.
  const counts = sql.join(
    rules.map(
      (rule) =>
        sql`coalesce(sum(${violation(sql`${tableName}.${sql.identifier(rule.column)}`, rule)}), 0)
          AS ${sql.identifier(rule.column)}`,
    ),
    sql`, `,
  );
  const [row] = db.all<Readonly<Record<string, unknown>>>(
    sql`SELECT ${counts} FROM main.${tableName}`,
  );
  for (const rule of rules) {
    const count = row?.[rule.column];
    if (typeof count !== 'number' || !Number.isSafeInteger(count)) {
      throw new TypeError('the driver returned no row count');
    }
    if (count > 0) return checkFailure('storage-type', { table, column: rule.column, count });
  }
  return null;
}

/** 1 for a value that breaks `rule`, else 0. */
function violation(value: SQL, rule: StorageRule): SQL {
  const whenNull = rule.nullable ? sql`0` : sql`1`;
  return sql`CASE WHEN ${value} IS NULL THEN ${whenNull}
    WHEN ${accepts(value, rule.kind)} THEN 0 ELSE 1 END`;
}

/** True for a non-NULL value that `kind` accepts. Bounds are bound parameters. */
function accepts(value: SQL, kind: StorageKind): SQL {
  switch (kind) {
    case 'text':
      return sql`(typeof(${value}) = 'text'
        AND length(CAST(${value} AS BLOB)) <= ${TEXT_VALUE_MAX_BYTES})`;
    case 'integer':
      return sql`(typeof(${value}) = 'integer'
        AND ${value} BETWEEN ${-Number.MAX_SAFE_INTEGER} AND ${Number.MAX_SAFE_INTEGER})`;
    case 'timestamp':
      return sql`(typeof(${value}) = 'integer'
        AND ${value} BETWEEN ${-TIMESTAMP_LIMIT} AND ${TIMESTAMP_LIMIT})`;
    case 'boolean':
      return sql`(typeof(${value}) = 'integer' AND ${value} IN (0, 1))`;
    case 'real':
      // ±Infinity passes on purpose: R6 checks the storage type only, and the write helpers
      // refuse non-finite numbers.
      return sql`(typeof(${value}) = 'real')`;
  }
}
