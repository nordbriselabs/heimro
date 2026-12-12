/**
 * The ms timestamp columns of the schema (ADR-0007) and the bound every stored timestamp keeps
 * (ADR-0012 R6). For home-core only, like `json-columns.ts`; not exported from `src/index.ts`, and
 * not from `src/schema/index.ts` either, which holds tables only.
 *
 * The write helpers (`src/store/entity-writes.ts`) refuse a value beyond `TIMESTAMP_LIMIT` for a
 * listed column the caller sets (today only `photo.taken_at`), and `writeTransaction` refuses a
 * clock reading beyond it, so the helpers' own timestamps keep it too. The R6 storage type check
 * (`src/backup/checks/storage-types.ts`, shared by a backup's B3 (#124) and a restore's R6 (#57))
 * checks every listed column against the same constant.
 *
 * `src/store/synced-tables.test.ts` fails while an INTEGER column of a synced table is neither in
 * this list, nor a boolean, nor in its list of plain integers, so every new one must be classified.
 * The list names its columns; no check infers a timestamp from a name such as an `_at` suffix
 * (calendar days such as `purchased_at` are TEXT).
 */
import { SYNCED_ENTITIES } from '../sync';
import type { SchemaColumnRef } from './json-columns';

/**
 * Bound of every stored ms timestamp in both directions (ADR-0012 R6): the range of a JavaScript
 * `Date`, ±8.64e15 ms around 1970-01-01T00:00:00Z (ECMAScript, "Time Values and Time Range").
 *
 * Part of the stored format, and of backup format v1, whose manifest bounds `created_at` with it
 * (`src/backup/format.ts` re-exports it). So it never changes: timestamps up to it may already be
 * stored on devices and in their backups. `timestamp-columns.test.ts` and `format.test.ts` pin it.
 */
export const TIMESTAMP_LIMIT = 8.64e15;

/** The columns of the `SyncFields` timestamps, which every synced table has (`syncTimestamps()`). */
const SYNC_TIMESTAMP_COLUMNS = ['created_at', 'updated_at', 'deleted_at'] as const;

const columnRef = (table: string, column: string): SchemaColumnRef =>
  Object.freeze({ table, column });

/**
 * Every ms timestamp column (ADR-0007) of the tables in `src/schema/index.ts`: the sync timestamps
 * of every synced table, the moments a caller sets (`photo.taken_at`) and the two of
 * `change_log`. Frozen: it is a security list, like `JSON_COLUMNS`.
 */
export const TIMESTAMP_COLUMNS: readonly SchemaColumnRef[] = Object.freeze([
  ...SYNCED_ENTITIES.flatMap((table) =>
    SYNC_TIMESTAMP_COLUMNS.map((column) => columnRef(table, column)),
  ),
  columnRef('photo', 'taken_at'),
  columnRef('change_log', 'changed_at'),
  columnRef('change_log', 'synced_at'),
]);
