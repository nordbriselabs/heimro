import { index, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { CHANGE_OPERATIONS, SYNCED_ENTITIES } from '../sync';

/**
 * The local change log, basis for the cloud sync of v1.1 (spec → "`change_log` format"). One row
 * per change, written in the same transaction as the change. No sync fields: it describes changes
 * and is never logged itself.
 *
 * `id` is `AUTOINCREMENT`, so an id is never reused, even after the 90-day truncation has emptied
 * the log; a sync cursor that remembers the last id stays valid. `entity_id` and `device_id` have
 * no foreign key: a `purge` entry outlives its row.
 */
export const changeLog = sqliteTable(
  'change_log',
  {
    id: integer('id', { mode: 'number' }).primaryKey({ autoIncrement: true }),
    /** The table name, e.g. `photo`: one of `SYNCED_ENTITIES`. The `enum` only types it. */
    entity: text('entity', { enum: SYNCED_ENTITIES }).notNull(),
    entityId: text('entity_id').notNull(),
    op: text('op', { enum: CHANGE_OPERATIONS }).notNull(),
    /**
     * For `update` only, else `NULL`: a JSON array of the changed fields' SQLite column names,
     * e.g. `["address","name"]`. Names only, never values. The binding format is in the spec
     * (→ "`change_log` format") and in `src/store/changed-fields.ts`.
     */
    changedFields: text('changed_fields'),
    /** ms UTC, equal to the row's `updated_at`. */
    changedAt: integer('changed_at', { mode: 'number' }).notNull(),
    deviceId: text('device_id').notNull(),
    /** Always `NULL` in v1.0. */
    syncedAt: integer('synced_at', { mode: 'number' }),
  },
  (table) => [index('change_log_changed_at_idx').on(table.changedAt)],
);
