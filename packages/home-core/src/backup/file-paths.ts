/**
 * The stored files a database references (ADR-0012 §1): its file path columns, found by the
 * naming rule in the schema it reads, and the stored paths in them, trashed rows included.
 *
 * The one place for every code path that needs to know which stored files a database references:
 * B2's space estimate, B3's file list and path rule check, R6 of a restore, and later the orphan
 * cleanup and the purge (#105). None of them works from a list of columns, so a new
 * `*_file_path` column counts everywhere with no further code change.
 *
 * Discovery sees a table wherever SQLite does. SQLite builds each table from the `sql` text of its
 * `sqlite_schema` row and only checks that `type` and `name` agree with it, ASCII
 * case-insensitively and as C strings, up to the first U+0000 (`sqlite3InitCallback`,
 * `sqlite3CheckObjectName` in expo-sqlite 58.0.18's SQLite 3.53.3). So a row whose `type` reads
 * `tAble`, or is stored as a BLOB, is a table, and so is a column `File_path`: missing them would
 * leave files out of a backup in safe mode. Two premises:
 * - the loader parses `sql` only if it starts with `c` and `r` in any case, so no statement of a
 *   table starts with a space or a comment, and a `type` that does not match its statement fails
 *   the load (pinned by tests here). A row without `sql`, an automatic index's, is not parsed, so
 *   its `type` is never checked; `findFilePathColumns` throws if one says `table`;
 * - home-core never sets `writable_schema`, so it never reads a schema that did not load. For
 *   migrations the bundle test pins this (it refuses every PRAGMA but `defer_foreign_keys`);
 *   everywhere else it is a rule, not a test.
 *
 * The SQL quotes table and column names read from a schema with `sql.identifier`, the one use
 * `packages/home-core/CLAUDE.md` allows in `src/backup/`; every value is a bound parameter. Every
 * statement names the schema `main`, because an unqualified name resolves to a temporary table
 * first, which could shadow a table of the database. Only `readReferencedStoredFiles` is exported from
 * `src/index.ts`; the rest is internal.
 */
import { sql, type SQL } from 'drizzle-orm';
import type { SyncDatabase } from '../database/types';
import { STORED_FILE_PATH_MAX_BYTES } from './format';
import { asciiLowerCase, isFilePathColumnName, isStoredFilePath } from './path-rule';

/** A file path column, by its table and its own name, both as the schema spells them. */
export interface FilePathColumn {
  readonly table: string;
  readonly column: string;
}

/** A table as a schema describes it, as far as finding its file path columns needs. */
export interface SchemaTable {
  readonly name: string;
  /** True for a virtual table (`CREATE VIRTUAL TABLE`, such as FTS5). */
  readonly isVirtual: boolean;
  /** Its columns by position (`cid`), generated columns included. */
  readonly columns: readonly { readonly name: string }[];
}

/** A column as `pragma_table_xinfo` describes it. */
export interface SchemaColumn {
  readonly name: string;
  /** The declared type with A–Z folded, as SQLite compares it (`text`); empty if none. */
  readonly type: string;
  readonly notNull: boolean;
  /** True if the column is part of the primary key. */
  readonly primaryKey: boolean;
  /**
   * SQLite's `hidden` code: 0 for an ordinary column, 1 for a hidden column of a virtual table,
   * 2 for a generated `VIRTUAL` and 3 for a generated `STORED` column.
   */
  readonly hidden: number;
}

/** The first file path column with values that break the path rule. */
export interface InvalidFilePaths {
  readonly table: string;
  readonly column: string;
  /** How many rows hold such a value in that column. */
  readonly count: number;
}

/** What `readReferencedFilePaths` found. */
export interface ReferencedFilePaths {
  /**
   * Every value that passes the path rule, each once, sorted by UTF-16 code unit. Valid paths are
   * ASCII, so that is byte order.
   */
  readonly paths: readonly string[];
  /** The first column, in the order given, with a value that breaks the path rule; else null. */
  readonly invalid: InvalidFilePaths | null;
}

/** `sqlite_schema.type` of every table, ordinary or virtual, after `asciiLowerCase`. */
const TABLE_TYPE = 'table';

/**
 * How the statement of a virtual table starts, after `asciiLowerCase`: SQLite writes it as
 * `"CREATE VIRTUAL TABLE %T"` (`sqlite3VtabFinishParse`, SQLite 3.53.3), and its loader takes the
 * keywords in any case. Other spacing loads too, but only once someone has written the schema
 * through `writable_schema`; such a virtual table counts as ordinary, so its columns are read,
 * which fails loudly if its module is missing. No ordinary table is ever taken for a virtual one.
 */
const VIRTUAL_TABLE_PREFIX = 'create virtual table ';

const NUL = '\u0000';

/**
 * Whether a table may hold a stored file path: only an ordinary one. A virtual table holds derived
 * data only (FTS in M5), and its module may be missing from the build that reads it (safe mode
 * after a downgrade), which would make reading its columns fail. Views are not tables.
 */
const isOrdinaryTable = (table: Pick<SchemaTable, 'isVirtual'>): boolean => !table.isVirtual;

/**
 * The file path columns among `tables` by the naming rule (`isFilePathColumnName`), leaving out
 * virtual tables. For a schema read elsewhere: the reference schema of a restore, built by the
 * migrations at the schema version of the database being read (R6 runs after R5, so at the app's
 * latest), never from Drizzle's table objects. `findFilePathColumns` applies the same filter to a
 * database's own schema. Keeps the order of `tables` and of their columns.
 */
export function filePathColumnsIn(tables: readonly SchemaTable[]): readonly FilePathColumn[] {
  return Object.freeze(
    tables
      .filter(isOrdinaryTable)
      .flatMap((table) =>
        table.columns
          .filter((column) => isFilePathColumnName(column.name))
          .map((column) => Object.freeze({ table: table.name, column: column.name })),
      ),
  );
}

/**
 * The file path columns of `db`'s own schema, by table name, then column position. Finds every
 * column that follows the naming rule, in every ordinary table, generated columns included, so a
 * new column such as `thumbnail_file_path` counts with no code change.
 *
 * Reads only the schema: `sqlite_schema`, then `pragma_table_xinfo` with the table name as a
 * bound parameter, never for a virtual table or a view. A driver error propagates as it is.
 *
 * @throws {UnresolvedTableNameError} when an ordinary table lists no columns under the name read
 *   for it, instead of leaving its files out: its name is not valid UTF-8, or its row is no table
 *   (an automatic index whose `type` says `table`). Only a write through `writable_schema` makes
 *   either. The backup maps it like any failure of the copy (ADR-0013).
 */
export function findFilePathColumns(db: SyncDatabase): readonly FilePathColumn[] {
  const tables = readTables(db)
    .filter(isOrdinaryTable)
    .map((table) => ({ ...table, columns: readColumns(db, table.name) }));
  return filePathColumnsIn(tables);
}

/**
 * A table of `sqlite_schema` lists no columns under the name read for it, so its file path
 * columns cannot be found (see `findFilePathColumns`). Every SQLite table has at least one
 * column, so the name read does not name SQLite's table. Kept out of the public API; it carries no
 * name, since the name is what could not be read.
 */
export class UnresolvedTableNameError extends Error {
  override readonly name = 'UnresolvedTableNameError';
  readonly code = 'unresolvedTableName';

  constructor() {
    super('a table of sqlite_schema has no columns under the name read for it');
  }
}

/** One row of `sqlite_schema`, read as text. */
interface SchemaRow {
  readonly objectType: string;
  readonly objectName: string;
  /** The first characters of `sql`, as many as `VIRTUAL_TABLE_PREFIX` has. */
  readonly statementStart: string;
}

/**
 * Every table of `db`'s schema, ordinary or virtual, by name, with whether it is virtual: the
 * tables SQLite sees (see the file comment). Also the reader of the reference schema
 * (`src/backup/checks/reference-schema.ts`), so both find the same tables.
 */
export function readTables(db: SyncDatabase): Pick<SchemaTable, 'name' | 'isVirtual'>[] {
  // As text, as SQLite reads them, also where they are stored as BLOBs. A row without a name never
  // loads; a NULL `sql` reads as empty, so such a row counts as ordinary and its columns are read.
  const rows = db.all<SchemaRow>(
    sql`SELECT coalesce(CAST(type AS TEXT), '') AS objectType,
        CAST(name AS TEXT) AS objectName,
        coalesce(substr(CAST(sql AS TEXT), 1, ${VIRTUAL_TABLE_PREFIX.length}), '') AS statementStart
      FROM main.sqlite_schema WHERE name IS NOT NULL ORDER BY objectName`,
  );
  return rows
    .filter((row) => asSqliteComparesIt(row.objectType) === TABLE_TYPE)
    .map((row) => ({
      name: untilNul(row.objectName),
      isVirtual: asSqliteComparesIt(row.statementStart) === VIRTUAL_TABLE_PREFIX,
    }));
}

/** One row of `pragma_table_xinfo`, as far as `SchemaColumn` needs it. */
interface ColumnRow {
  readonly name: string;
  readonly type: string;
  readonly notNullFlag: number;
  readonly primaryKeyPosition: number;
  readonly hidden: number;
}

/**
 * The columns of the table `table` of `main` by position; `table_xinfo`, unlike `table_info`,
 * lists generated ones. None means the name does not name a table, since every table has a
 * column: then it throws rather than let that table's files drop out silently. Also the reader of
 * the reference schema, so both see the same columns.
 *
 * @throws {UnresolvedTableNameError} when the table lists no columns.
 */
export function readColumns(db: SyncDatabase, table: string): SchemaColumn[] {
  // `notnull` is quoted and never an alias: bare, it is SQLite's NOTNULL operator.
  const rows = db.all<ColumnRow>(
    sql`SELECT c.name AS name, c.type AS type, c."notnull" AS notNullFlag,
        c.pk AS primaryKeyPosition, c.hidden AS hidden
      FROM pragma_table_xinfo(${table}, 'main') AS c ORDER BY c.cid`,
  );
  if (rows.length === 0) throw new UnresolvedTableNameError();
  return rows.map((row) => ({
    name: row.name,
    type: asciiLowerCase(row.type),
    notNull: row.notNullFlag !== 0,
    primaryKey: row.primaryKeyPosition !== 0,
    hidden: row.hidden,
  }));
}

/** `text` as SQLite reads catalog text: as a C string, which ends at the first U+0000. */
function untilNul(text: string): string {
  const end = text.indexOf(NUL);
  return end === -1 ? text : text.slice(0, end);
}

/** `text` as SQLite compares catalog text: up to the first U+0000, A–Z folded. */
const asSqliteComparesIt = (text: string): string => asciiLowerCase(untilNul(text));

/**
 * The stored paths in `columns` of `db`, from every row: there is no `deleted_at` filter, so the
 * files of trashed rows count (restorable for 30 days, A-Q-1). NULL is no reference.
 *
 * Only a text of printable ASCII (U+0020–U+007E), without U+0000, of at most 200 bytes is read
 * into JavaScript, once per distinct value, and checked with `isStoredFilePath`. Every other
 * value breaks the path rule
 * and is only counted in SQL, so neither memory nor error data ever holds it. Values that break
 * the rule are left out of `paths` and counted in `invalid`, which carries names and a count,
 * never a value.
 *
 * A caller that deletes files deletes none while `invalid` is not null: `paths` leaves out values
 * that break the path rule, and such a value may still name a file (`Photo/A.jpg` names
 * `photo/a.jpg` on a case-insensitive file system). It also deletes none unless every file path
 * column of the reference schema at the database's version is among the columns found (table and
 * column names compared with `asciiLowerCase`), so a database without the bundled schema's tables
 * (fresh, or not migrated) deletes nothing. A database with the schema but no rows does leave
 * every file unreferenced; whether that needs another guard is decided in #105.
 *
 * Pass the columns from `findFilePathColumns` or `filePathColumnsIn`; `invalid` follows their
 * order. A column missing from `db` is a driver error, which propagates as it is.
 */
export function readReferencedFilePaths(
  db: SyncDatabase,
  columns: readonly FilePathColumn[],
): ReferencedFilePaths {
  const reads = columns.map((column) => readColumnPaths(db, column));
  const paths = [...new Set(reads.flatMap((read) => read.paths))].sort();
  const firstInvalid = reads.find((read) => read.invalidCount > 0);
  const invalid =
    firstInvalid === undefined
      ? null
      : Object.freeze({
          table: firstInvalid.column.table,
          column: firstInvalid.column.column,
          count: firstInvalid.invalidCount,
        });
  return Object.freeze({ paths: Object.freeze(paths), invalid });
}

/**
 * Every stored file the open database `db` references, sorted, trashed rows included, found in `db`'s own
 * schema; or null if a value breaks the path rule, so the list would not be complete. It only reads.
 * For the app's look at which files are missing now. No caller deletes files by it: that needs the
 * further checks of `readReferencedFilePaths`.
 *
 * @throws what `findFilePathColumns` and `readReferencedFilePaths` throw.
 */
export function readReferencedStoredFiles(db: SyncDatabase): readonly string[] | null {
  const { paths, invalid } = readReferencedFilePaths(db, findFilePathColumns(db));
  return invalid === null ? paths : null;
}

/** What one file path column holds. */
interface ColumnPaths {
  readonly column: FilePathColumn;
  /** The distinct values that pass the path rule. */
  readonly paths: readonly string[];
  /** Rows whose value is not NULL and breaks the path rule. */
  readonly invalidCount: number;
}

/** The valid paths in one column, and how many of its rows break the path rule. */
function readColumnPaths(db: SyncDatabase, column: FilePathColumn): ColumnPaths {
  const table = sql.identifier(column.table);
  // Qualified with its table, and never unqualified: expo-sqlite 58.0.18's SQLite 3.53.3 is built
  // with the default `SQLITE_DQS=3`, which reads an unknown double-quoted name as a string. A
  // column missing from `db` would then read as the text of its own name, a valid stored path;
  // qualified, it fails as `no such column`.
  const value = sql`${table}.${sql.identifier(column.column)}`;
  // One row: how many values cannot be read as a stored path.
  const unreadable = db.all<{ readonly count: number }>(
    sql`SELECT count(*) AS count FROM main.${table}
      WHERE ${value} IS NOT NULL AND NOT ${isReadableText(value)}`,
  );
  // BINARY, so that a column with another collation (NOCASE) cannot fold `Photo/a.jpg` and
  // `photo/a.jpg` into one group whose value is either of them.
  const readable = db.all<{ readonly value: unknown; readonly count: number }>(
    sql`SELECT ${value} AS value, count(*) AS count FROM main.${table}
      WHERE ${isReadableText(value)} GROUP BY ${value} COLLATE BINARY`,
  );

  const paths: string[] = [];
  let invalidCount = unreadable.reduce((sum, row) => sum + row.count, 0);
  for (const { value: stored, count } of readable) {
    if (isStoredFilePath(stored)) paths.push(stored);
    else invalidCount += count;
  }
  return { column, paths, invalidCount };
}

/**
 * A GLOB that matches a text with a character outside printable ASCII (U+0020–U+007E). GLOB reads
 * invalid UTF-8 as U+FFFD, so that matches too; it stops at U+0000, which the length check below
 * catches.
 */
const OUTSIDE_PRINTABLE_ASCII = '*[^ -~]*';

/**
 * True for a text of at most 200 bytes, the longest a stored path can be, of printable ASCII
 * (U+0020–U+007E) without U+0000, as every valid path is. `length` of a text counts its
 * characters up to the first U+0000 (and an invalid byte as one), so it equals the byte count of
 * the text as a BLOB only without U+0000; the GLOB refuses every other character, invalid UTF-8
 * included. Any other text would not even read the same everywhere: iOS expo-sqlite reads text as
 * a C string (`String(cString:)`) and cuts it at U+0000, so `photo/a.jpg` + U+0000 + `zz` would
 * read there as a valid path, and invalid UTF-8 reads as U+FFFD.
 */
const isReadableText = (value: SQL): SQL =>
  sql`(typeof(${value}) = 'text'
    AND length(CAST(${value} AS BLOB)) <= ${STORED_FILE_PATH_MAX_BYTES}
    AND length(${value}) = length(CAST(${value} AS BLOB))
    AND ${value} NOT GLOB ${OUTSIDE_PRINTABLE_ASCII})`;
