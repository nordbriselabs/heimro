/**
 * The reads of the repositories. Every one filters the trash here, centrally (ADR-0004,
 * "Consequences": `deleted_at IS NULL` in home-core, not in every view), and turns a driver error
 * into a typed `DatabaseError`.
 */
import { getTableColumns, isNull, sql, type SQL } from 'drizzle-orm';
import type { SQLiteColumn, SQLiteTable } from 'drizzle-orm/sqlite-core';
import { DatabaseError } from '../database/errors';
import { TRASH_GROUP_KEY } from '../store/synced-tables';
import type { SyncedEntity } from '../sync';

/** A synced table, seen through the column every one of them has for the trash. */
interface TrashableTable {
  readonly deletedAt: SQLiteColumn;
}

/**
 * The condition of every read of active rows of `table`: the row is not in the trash, and each
 * of `conditions` holds. Reads inside a write transaction (e.g. the siblings of a reorder) use it
 * too.
 *
 * Always a condition, never `undefined` (which Drizzle's `and()` may return): `.where(undefined)`
 * would drop the trash filter without a sound. Each part is put in parentheses, so a condition
 * with its own `or` cannot widen the filter, and so is the whole, so it stays one condition when
 * embedded in another, such as `not(...)`.
 */
export function whereActive(table: TrashableTable, ...conditions: SQL[]): SQL {
  const parts = [isNull(table.deletedAt), ...conditions].map((part) => sql`(${part})`);
  return sql`(${sql.join(parts, sql` and `)})`;
}

/**
 * The columns a repository read selects from `table`: every column but the trash group marker
 * (`TRASH_GROUP_KEY`), so no row a repository hands out carries it (ADR-0026, "`home-core` public
 * API"). Pass it to `select`, never select the whole table.
 */
export function entityColumns<T extends SQLiteTable>(
  table: T,
): Omit<T['_']['columns'], typeof TRASH_GROUP_KEY> {
  const { [TRASH_GROUP_KEY]: _marker, ...columns } = getTableColumns(table);
  return columns;
}

/**
 * Runs `read`, a select on the table of `entity` (null for `device_local`, which is no synced
 * table) outside a write transaction, and returns its result.
 *
 * @throws {DatabaseError} `read-failed` if `read` throws. Its error becomes the hidden `cause`
 *   only: a driver's message can name the bound parameters, such as an ID.
 */
export function readRows<T>(entity: SyncedEntity | null, read: () => T): T {
  try {
    return read();
  } catch (error) {
    throw new DatabaseError({ code: 'read-failed', entity }, { cause: error });
  }
}
