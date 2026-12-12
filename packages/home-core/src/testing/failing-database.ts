/**
 * Test-only: a database whose chosen statements fail with a chosen error, for the failures a real
 * file system in CI cannot produce on demand: `SQLITE_FULL`, `SQLITE_CORRUPT` or `SQLITE_NOTADB`
 * from one statement. Generalises `failingOn` of `runner.test.ts` to `sql` templates. Runs on
 * Node only; import it from `*.test.ts`.
 */
import type { SQLWrapper } from 'drizzle-orm';
import { SQLiteSyncDialect } from 'drizzle-orm/sqlite-core';
import type { SyncDatabase } from '../database/types';

/** The calls of a Drizzle database that take SQL text or a `sql` template. */
type SqlMethod = 'run' | 'all' | 'get' | 'values';

const isSqlMethod = (property: PropertyKey): property is SqlMethod =>
  property === 'run' || property === 'all' || property === 'get' || property === 'values';

const dialect = new SQLiteSyncDialect();

/** The SQL text of `query` as Drizzle hands it to the driver, with `?` for every bound value. */
export const sqlTextOf = (query: SQLWrapper | string): string =>
  typeof query === 'string' ? query : dialect.sqlToQuery(query.getSQL()).sql;

/** Which statements `failingWhen` fails, and how. */
export interface FailingWhenOptions {
  /** True for the SQL text (`sqlTextOf`) of a statement that fails. */
  readonly matches: (sqlText: string) => boolean;
  /** What a matching statement throws. */
  readonly error: unknown;
  /**
   * Runs a matching statement first, then throws: as when storage ran out half-way through
   * `VACUUM INTO`, which leaves its output file behind. By default it throws before the statement
   * reaches SQLite.
   */
  readonly afterRunning?: boolean;
}

/**
 * `db`, except that `run`, `all`, `get` and `values` with a statement that `options.matches`
 * throw `options.error`. Everything else, the query builder included, goes to `db` as it is.
 */
export function failingWhen<T extends SyncDatabase>(db: T, options: FailingWhenOptions): T {
  const { matches, error, afterRunning = false } = options;
  const failing =
    (method: SqlMethod) =>
    (query: SQLWrapper | string): unknown => {
      if (!matches(sqlTextOf(query))) return callOn(db, method, query);
      if (afterRunning) callOn(db, method, query);
      throw error;
    };
  return new Proxy(db, {
    get: (target, property, receiver) =>
      isSqlMethod(property) ? failing(property) : Reflect.get(target, property, receiver),
  });
}

/** `db[method](query)`, one case per method, since their generic signatures do not unite. */
function callOn(db: SyncDatabase, method: SqlMethod, query: SQLWrapper | string): unknown {
  switch (method) {
    case 'run':
      return db.run(query);
    case 'all':
      return db.all(query);
    case 'get':
      return db.get(query);
    case 'values':
      return db.values(query);
  }
}

/** A synthetic driver error in better-sqlite3's shape: `code` names the (extended) result code. */
export const sqliteDriverError = (code: string): Error =>
  Object.assign(new Error(`synthetic ${code}`), { code });

/**
 * A synthetic driver error in expo-sqlite 58.0.18's shape: the code `ERR_INTERNAL_SQLITE_ERROR`,
 * and the result code only in the prefix of the message (see `src/database/driver-error.ts`).
 */
export const expoSqliteDriverError = (resultCode: number): Error =>
  Object.assign(new Error(`Error code ${resultCode}: synthetic`), {
    code: 'ERR_INTERNAL_SQLITE_ERROR',
  });
