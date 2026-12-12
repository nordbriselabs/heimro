/**
 * The setting table of migration 0003 (spec → "Data model"; D4 and D6 on #40). Created in M1 as
 * schema only; its repository and its keys come with its first user in M4 or M5.
 */
import { isNull } from 'drizzle-orm';
import { index, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';
import { idColumn, syncTimestamps, trashGroupColumn } from './columns';

/**
 * Spec entity Setting: a personal preference of the user, e.g. the safety margins of F8 or the
 * reminder lead time. Synced and backed up like every entity, so it never holds a device-local
 * value (those go into `device_local`, ADR-0011 point 9), never a stored file path, and never a
 * secret or token (ADR-0012 §11: backups are unencrypted); those belong in the platform keystore.
 * The key is unique among active rows (#40), held by a partial unique index.
 *
 * `value` is a JSON column (`JSON_COLUMNS`). Until its first user registers the Zod schema of
 * `setting.value`, the write helpers refuse every value, so no row can be written before then
 * (`packages/home-core/CLAUDE.md` → "Database", rule (a)).
 */
export const setting = sqliteTable(
  'setting',
  {
    id: idColumn(),
    /** Plain text; a frozen list of keys comes with the first user (M4 or M5). */
    key: text('key').notNull(),
    /** JSON text, checked by the Zod schema its first user registers. */
    value: text('value').notNull(),
    ...syncTimestamps(),
    ...trashGroupColumn(),
  },
  (table) => [
    index('setting_updated_at_idx').on(table.updatedAt),
    // 0003 was generated with this index last (drizzle-kit writes tables alphabetically and their
    // indexes in declaration order); U3 in `upgrade-0003.test.ts` asserts it. A later migration
    // may add indexes to `setting` as usual.
    uniqueIndex('setting_key_active_unique_idx').on(table.key).where(isNull(table.deletedAt)),
  ],
);
