import { sqliteTable, text } from 'drizzle-orm/sqlite-core';

/**
 * Values that belong to this device only, such as the `device_id` key (ADR-0011, point 9). No
 * sync fields, never in `change_log`, never synced; a restore keeps the device's own rows
 * (ADR-0012). Each key documents its value format.
 */
export const deviceLocal = sqliteTable('device_local', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
});
