/**
 * The reference schema of ADR-0012 R4 (c): what the app's own migrations build at a schema
 * version, on an empty in-memory database that the app opens through a port. R4 (c) compares a
 * copy's `sqlite_schema` with it, and R6 (#122) takes every table and column name from it, never
 * from the copy (R4).
 *
 * It is built, read into frozen plain data and its database closed before the first check of a
 * copy runs, so a failure during a check comes from the copy's connection or from home-core, never
 * from the scratch database (ADR-0013, section 2). The reference is built by the migrations, never
 * from Drizzle's table objects (`packages/home-core/CLAUDE.md`). Internal, except the port types,
 * which `src/index.ts` exports for the app's adapter.
 */
import { sql, type SQL } from 'drizzle-orm';
import { setUpConnection } from '../../database/connection';
import type { SyncDatabase } from '../../database/types';
import { bundledMigrations } from '../../migrations/bundle.generated';
import type { Migration } from '../../migrations/migration';
import { applyMigrations } from '../../migrations/runner';
import type { Clock } from '../../sync';
import { readColumns, readTables, type SchemaColumn, type SchemaTable } from '../file-paths';
import { decodeStoredText } from '../utf8';

/**
 * A new, empty in-memory database on its own connection, for the reference schema. On expo-sqlite
 * the app opens it with `openDatabaseSync(':memory:', { useNewConnection: true })` and wraps it
 * with Drizzle; without `useNewConnection`, expo returns a cached in-memory connection.
 *
 * It must be new, empty – no object in `main` or in `temp` – and in memory
 * (`pragma_database_list.file` of `main` is `''`). Otherwise `buildReferenceSchema` throws
 * `NotAScratchDatabaseError` and leaves the handle open on purpose: it may be another database,
 * such as the live one.
 */
export interface ScratchDatabase {
  /** The database, with `setUpConnection` not yet run: `buildReferenceSchema` runs it. */
  readonly db: SyncDatabase;
  /** Closes the connection (`closeSync` on expo-sqlite). */
  close(): void;
}

/**
 * Adapter port: opens a new `ScratchDatabase` on every call, new, empty and in memory as
 * `ScratchDatabase` says.
 */
export type OpenScratchDatabase = () => ScratchDatabase;

/** One row of `sqlite_schema`, with the four values R4 (c) compares. */
export interface SchemaObject {
  readonly type: string;
  readonly name: string;
  readonly tbl_name: string;
  /** Null for an object SQLite creates without a statement, such as an automatic index. */
  readonly sql: string | null;
}

/** A table of the reference schema, with its columns by position. */
export interface ReferenceTable extends SchemaTable {
  readonly columns: readonly SchemaColumn[];
}

/** The reference schema at one schema version; deeply frozen. */
export interface ReferenceSchema {
  readonly version: number;
  /** Every row of `sqlite_schema`, ordered by type and name. */
  readonly objects: readonly SchemaObject[];
  /**
   * The most bytes any value of `objects` has. R4 (c) reads no longer value of a copy into
   * JavaScript, since it could not equal one of the reference.
   */
  readonly longestValueBytes: number;
  /**
   * Every table by name, ordinary or virtual, `sqlite_sequence` and `schema_migration` included,
   * read as `findFilePathColumns` reads a database's own tables.
   */
  readonly tables: readonly ReferenceTable[];
}

/**
 * The database the port opened for the reference schema is not a new, empty in-memory database:
 * it is backed by a file, or it already has a schema. Building the reference on it could write to
 * another database, such as the live one, or read a schema the migrations did not build. Kept out
 * of the public API; B3 maps it as an error without a SQLite result code (ADR-0013). It carries no
 * path and no value.
 */
export class NotAScratchDatabaseError extends Error {
  override readonly name = 'NotAScratchDatabaseError';
  readonly code = 'notAScratchDatabase';

  constructor() {
    super('the database opened for the reference schema is not a new, empty in-memory database');
  }
}

/** Stamps `applied_at` in the scratch database, which nothing reads. */
const SCRATCH_CLOCK: Clock = { now: () => new Date(0) };

/** `pragma_database_list.file` of a database that lives in memory (or in a private temp file). */
const IN_MEMORY_FILE = '';

/**
 * Builds the reference schema at `version`: opens a scratch database with `open`, checks that it
 * is new, empty and in memory, runs `setUpConnection` and `migrations` up to `version` on it
 * (`{ kind: 'none' }`, since there is nothing to copy), reads its schema and closes it.
 *
 * Once the check has passed, the database is closed on every path; if closing fails after an
 * earlier error, both are thrown in an `AggregateError` whose `cause` is the earlier one. A handle
 * that fails the check, or on which the check cannot run, is left open and nothing else runs on
 * it: it may be another database, such as the live one, which closing would cut off.
 *
 * @throws {NotAScratchDatabaseError} if `open` returned a database backed by a file, or one that
 *   already has a schema.
 * @throws {RangeError} if `version` is not one of `migrations`' versions (a caller's mistake).
 * @throws whatever `open`, the setup, the migrations or `close` throw, as it is: none of it is
 *   the copy's (ADR-0013, section 2).
 */
export function buildReferenceSchema(
  open: OpenScratchDatabase,
  version: number,
  migrations: readonly Migration[] = bundledMigrations,
): ReferenceSchema {
  const scratch = open();
  requireNewInMemoryDatabase(scratch.db);
  let reference: ReferenceSchema;
  try {
    reference = migrateAndRead(scratch.db, version, migrations);
  } catch (error) {
    closeAfterFailure(scratch, error);
  }
  scratch.close();
  return reference;
}

/**
 * Throws `NotAScratchDatabaseError` unless `db` lives in memory and has no schema yet, neither in
 * `main` nor in `temp`. A temporary table would shadow the table of the same name that the
 * migrations create, since an unqualified name resolves to `temp` first. An attached database
 * needs no check: `main` comes before it in that lookup.
 */
function requireNewInMemoryDatabase(db: SyncDatabase): void {
  // Both the file and the schema: a database that expo's `deserializeDatabaseSync` loads is in
  // memory too.
  const files = db.all<{ readonly file: unknown }>(
    sql`SELECT d.file AS file FROM pragma_database_list AS d WHERE d.name = 'main'`,
  );
  const [counted] = db.all<{ readonly mainObjects: unknown; readonly tempObjects: unknown }>(
    sql`SELECT (SELECT count(*) FROM main.sqlite_schema) AS mainObjects,
        (SELECT count(*) FROM temp.sqlite_schema) AS tempObjects`,
  );
  const inMemory = files.length === 1 && files[0]?.file === IN_MEMORY_FILE;
  const empty = counted?.mainObjects === 0 && counted.tempObjects === 0;
  if (!inMemory || !empty) throw new NotAScratchDatabaseError();
}

function migrateAndRead(
  db: SyncDatabase,
  version: number,
  migrations: readonly Migration[],
): ReferenceSchema {
  setUpConnection(db);
  applyMigrations(db, migrations, {
    clock: SCRATCH_CLOCK,
    copyBeforeMigrating: { kind: 'none' },
    targetVersion: version,
  });
  const longestValueBytes = readLongestValueBytes(db);
  const read = readSchemaObjects(db, { longestValueBytes, maxRows: Number.POSITIVE_INFINITY });
  // Every value of the reference fits its own longest, so every row is read.
  if (read.objects.length !== read.total) {
    throw new TypeError('the reference schema has a row its own bound leaves out');
  }
  return Object.freeze({
    version,
    objects: Object.freeze(read.objects.map(requireText)),
    longestValueBytes,
    tables: Object.freeze(readTables(db).map((table) => readReferenceTable(db, table))),
  });
}

/** The most bytes a value of `sqlite_schema` has in `db`, as `fitsWithin` measures it. */
function readLongestValueBytes(db: SyncDatabase): number {
  // The inner `max` takes the longest of one row (scalar), the outer the longest of all (aggregate).
  const [row] = db.all<{ readonly longest: unknown }>(
    sql`SELECT max(max(length(CAST(s.type AS BLOB)), length(CAST(s.name AS BLOB)),
        length(CAST(s.tbl_name AS BLOB)), coalesce(length(CAST(s.sql AS BLOB)), 0))) AS longest
      FROM main.sqlite_schema AS s`,
  );
  const longest = row?.longest;
  if (typeof longest !== 'number' || !Number.isSafeInteger(longest)) {
    throw new TypeError('the reference schema has no longest value');
  }
  return longest;
}

function readReferenceTable(
  db: SyncDatabase,
  table: Pick<SchemaTable, 'name' | 'isVirtual'>,
): ReferenceTable {
  const columns = readColumns(db, table.name).map((column) => Object.freeze(column));
  return Object.freeze({
    name: table.name,
    isVirtual: table.isVirtual,
    columns: Object.freeze(columns),
  });
}

/**
 * A row the migrations wrote is always text, and never empty: SQLite stores no empty `type`,
 * `name`, `tbl_name` or `sql` for an object it creates (an automatic index has a NULL `sql`). Any
 * other value is a bug in home-core, or a driver that returns BLOBs as null, which would make
 * every value read as the empty text and the reference useless. A copy's empty value stays a
 * failure of the copy (`readSchemaObjects`).
 */
function requireText(object: SchemaObject | null): SchemaObject {
  if (object === null) throw new TypeError('the reference schema holds a value that is not text');
  const values = [object.type, object.name, object.tbl_name, object.sql];
  if (values.includes('')) throw new TypeError('the reference schema holds an empty value');
  return Object.freeze(object);
}

/**
 * Closes `scratch` after `error` stopped the build, then throws `error`; if closing fails too,
 * throws both in an `AggregateError`, so neither is lost.
 */
function closeAfterFailure(scratch: ScratchDatabase, error: unknown): never {
  try {
    scratch.close();
  } catch (closeError) {
    const aggregate = new AggregateError(
      [error, closeError],
      'building the reference schema failed, and closing its scratch database failed too',
    );
    // Defined rather than passed to the constructor, which Hermes may not support (as in
    // `DatabaseError`): `sqliteErrorCode` follows `cause`, so a `SQLITE_FULL` stays visible.
    Object.defineProperty(aggregate, 'cause', { value: error, writable: true, configurable: true });
    throw aggregate;
  }
  throw error;
}

/** How much of `sqlite_schema` `readSchemaObjects` reads into JavaScript. */
export interface SchemaObjectsBound {
  /** Rows with a longer value are not read. */
  readonly longestValueBytes: number;
  /**
   * At most this many rows are read, the first by rowid (the order SQLite created them in);
   * `Infinity` for every row.
   */
  readonly maxRows: number;
}

/** What `readSchemaObjects` read. */
export interface SchemaObjects {
  /** How many rows `sqlite_schema` has, read or not. */
  readonly total: number;
  /**
   * The rows read, ordered by type and name. A row is null if a value is stored as anything but
   * text (`sql` may be NULL) or is not well-formed UTF-8, so it can equal no row of the reference.
   */
  readonly objects: readonly (SchemaObject | null)[];
}

/** One row of `sqlite_schema` as `readSchemaObjects` reads it. */
interface SchemaObjectRow {
  /** 1 if `type`, `name` and `tbl_name` are stored as text, and `sql` as text or NULL. */
  readonly isText: unknown;
  /** 1 if `sql` is NULL. */
  readonly sqlIsNull: unknown;
  readonly type: unknown;
  readonly name: unknown;
  readonly tableName: unknown;
  readonly statement: unknown;
}

/**
 * The query of R4 (c) – `type`, `name`, `tbl_name` and `sql` of `sqlite_schema`, ordered by type
 * and name – on the reference and on a copy alike. Each value is read as SQLite stores it, byte
 * for byte: its bytes as a BLOB, decoded as strict UTF-8 (`decodeStoredText`).
 *
 * Read as text, a value would not compare the same on every device: SQLite also loads a `type`
 * stored as a BLOB, and iOS expo-sqlite reads text as a C string (`String(cString:)`), which ends
 * at the first U+0000 and turns invalid UTF-8 into U+FFFD. So a copy whose statement goes on after
 * U+0000 would pass on iOS and fail on Android.
 *
 * Only rows whose every value fits `bound.longestValueBytes`, and at most `bound.maxRows` of
 * them, are read into JavaScript. SQLite loads a schema whose text goes on after U+0000 (it reads
 * catalog text as a C string), so a crafted copy can hold a value of any size there; it is counted
 * in `total`, never read. A caller counts the rows not read as `total` minus the rows read, never
 * with the negated condition: a NULL value makes that NULL too, so its row would be neither read
 * nor counted.
 *
 * The rows kept are the first by rowid, the order SQLite created them in: objects a copy has
 * beyond the reference's (statistics, a crafted trigger) were, as a rule, created after the
 * migrations' and are the ones left out.
 *
 * @throws {TypeError} if the driver returns a row in a shape the query does not select: a flag
 *   that is not 0 or 1, or a value of a text that is no BLOB.
 */
export function readSchemaObjects(db: SyncDatabase, bound: SchemaObjectsBound): SchemaObjects {
  const [counted] = db.all<{ readonly total: unknown }>(
    sql`SELECT count(*) AS total FROM main.sqlite_schema`,
  );
  const total = counted?.total;
  if (typeof total !== 'number') throw new TypeError('the driver returned no row count');
  // The LIMIT is never above the row count, so it is always a small integer to bind.
  const rows = db.all<SchemaObjectRow>(
    sql`SELECT
        (typeof(s.type) = 'text' AND typeof(s.name) = 'text' AND typeof(s.tbl_name) = 'text'
          AND typeof(s.sql) IN ('text', 'null')) AS isText,
        s.sql IS NULL AS sqlIsNull,
        CAST(s.type AS BLOB) AS type, CAST(s.name AS BLOB) AS name,
        CAST(s.tbl_name AS BLOB) AS tableName, CAST(s.sql AS BLOB) AS statement
      FROM (
        SELECT * FROM main.sqlite_schema AS s
        WHERE ${fitsWithin(bound.longestValueBytes)}
        ORDER BY s.rowid LIMIT ${Math.min(bound.maxRows, total)}
      ) AS s
      ORDER BY s.type, s.name`,
  );
  return { total, objects: rows.map(toSchemaObject) };
}

/** True for a row of `sqlite_schema` none of whose values has more than `bytes` bytes. */
const fitsWithin = (bytes: number): SQL =>
  sql`(length(CAST(s.type AS BLOB)) <= ${bytes}
    AND length(CAST(s.name AS BLOB)) <= ${bytes}
    AND length(CAST(s.tbl_name AS BLOB)) <= ${bytes}
    AND coalesce(length(CAST(s.sql AS BLOB)), 0) <= ${bytes})`;

function toSchemaObject(row: SchemaObjectRow): SchemaObject | null {
  const sqlIsNull = readFlag(row.sqlIsNull);
  if (!readFlag(row.isText)) return null;
  const type = decodeStoredText(row.type);
  const name = decodeStoredText(row.name);
  const tableName = decodeStoredText(row.tableName);
  const statement = sqlIsNull ? null : decodeStoredText(row.statement);
  if (type === null || name === null || tableName === null) return null;
  if (statement === null && !sqlIsNull) return null;
  return { type, name, tbl_name: tableName, sql: statement };
}

/**
 * A 0/1 flag a query computes in SQL, as a boolean.
 *
 * @throws {TypeError} for any other value: the driver did not return what the query selected.
 */
export function readFlag(value: unknown): boolean {
  if (value === 0 || value === 1) return value === 1;
  throw new TypeError('the driver returned a flag that is neither 0 nor 1');
}
