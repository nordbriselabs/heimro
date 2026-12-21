/**
 * Writing synced entity rows together with their `change_log` entry (spec → "`change_log`
 * format", "written in the same transaction"; #47). Each helper runs inside a `writeTransaction`
 * and writes only through its `Writer.run`, so the row and its entry commit together or not at
 * all.
 *
 * Repositories write synced tables only through these helpers, never with their own `Writer.run`
 * and a raw statement: only here is every write paired with its `change_log` entry. The purge
 * (`./purge-group.ts`, ADR-0026) writes through `clearReferences` and `purgeRow`, the restore
 * (`./trash-restore.ts`) through `restoreRow` and `moveToTrashGroup`: the only helpers that write a
 * row in the trash.
 *
 * Every timestamp a helper writes is the transaction's `writer.now`: `created_at`, `updated_at`,
 * `deleted_at` and `changed_at`. So `changed_at` equals the row's `updated_at` by construction,
 * and all rows of one transaction share it. The ID of a new row comes from the caller and must be
 * a lowercase UUID v7 (ADR-0007): it is stored for good, in the row and in `change_log`.
 *
 * A value for a JSON column (`JSON_COLUMNS`) must pass the column's registered Zod schema
 * (`JSON_COLUMN_SCHEMAS`); a column without one refuses every value. The drawing columns of
 * `annotation` and `calibration` have their schemas (ADR-0041), `photo_alignment` since schema
 * version 6 (ADR-0043); until `setting.value` gets its schema, no `setting` row can be inserted
 * (the column is NOT NULL). That is intended: no JSON is stored before its structure is fixed and
 * checked. These helpers accept any finite `photo_alignment.error_px`, so only
 * `PhotoAlignmentRepository` inserts or updates that table, computing it (ADR-0043 §4;
 * `src/repositories/photo-alignment-writers.test.ts`).
 *
 * ADR-0012 R6 checks every backup against storage rules, and one stored value that breaks them
 * makes every later backup fail until the value is gone. The helpers enforce these of them,
 * before any SQL:
 *
 * - The storage type of each column class: a TEXT column gets only `null` or a string, a REAL
 *   column only `null` or a finite number, a boolean column only `null`, `true` or `false`
 *   (`wrongValueType`), and an INTEGER column only `null` or a safe integer, whole and within
 *   ±(2^53−1) (`unsafeInteger`). Drizzle puts a `SQL` object into the statement as it is (on an
 *   update a column too; an insert binds it as a parameter), and it writes the intended 0 or 1
 *   only for a real boolean, since it maps every other value with `value ? 1 : 0`. So no `SQL`
 *   object or column reaches the query builder as a column value of a row or patch, or as the
 *   `id` of a helper call (`invalidId`). `synced-tables.test.ts` fails for a column of any other
 *   class.
 * - A ms timestamp the caller sets (`TIMESTAMP_COLUMNS`, today `photo.taken_at`) lies within
 *   ±`TIMESTAMP_LIMIT` (8.64e15; `timestampOutOfRange`). The helpers' own timestamps come from
 *   `writer.now`, which `writeTransaction` keeps within it.
 * - No string takes more than `TEXT_VALUE_MAX_BYTES` (1 MiB) in UTF-8 (`valueTooLarge`).
 *
 * Two rules that R6 does not list (founder decisions on #98): no string holds U+0000
 * (`nulCharacter`) or a lone surrogate (`loneSurrogate`). With them, every platform stores a
 * string as the same bytes (`src/schema/text-value-limit.ts`).
 *
 * A value of a file path column keeps the path rule of ADR-0012 §1 (`isStoredFilePath`,
 * `invalidFilePath`): 1–8 segments joined by `/`, each 1–100 bytes of `a-z`, `0-9`, `.`, `_`, `-`
 * starting with a letter or digit, at most 200 bytes in total; `null` passes where the column is
 * nullable. The file path columns are found by the naming rule in the table's own columns
 * (`isFilePathColumnName`: `file_path` or `*_file_path`), never from a list, so a new one is
 * checked from its first write. A stored path that breaks the rule would fail every later backup
 * (B3, R6), and the file service could reach outside `files/` with it.
 */
import { and, eq, getTableColumns, is, isNotNull, sql, type SQL } from 'drizzle-orm';
import {
  SQLiteBoolean,
  SQLiteInteger,
  SQLiteReal,
  SQLiteText,
  type SQLiteColumn,
  type SQLiteTable,
} from 'drizzle-orm/sqlite-core';
import { isFilePathColumnName, isStoredFilePath } from '../backup/path-rule';
import { DatabaseError } from '../database/errors';
import { changeLog } from '../schema/change-log';
import { checkJsonColumnValue } from '../schema/json-column-schemas';
import { JSON_COLUMNS } from '../schema/json-columns';
import {
  containsLoneSurrogate,
  containsNulCharacter,
  exceedsTextValueLimit,
} from '../schema/text-value-limit';
import { TIMESTAMP_COLUMNS, TIMESTAMP_LIMIT } from '../schema/timestamp-columns';
import {
  SYNCED_ENTITIES,
  type ChangeOperation,
  type EntityId,
  type SyncedEntity,
  type SyncFields,
  type Timestamp,
} from '../sync';
import { isLowercaseUuidV7 } from '../uuid';
import { encodeChangedFields } from './changed-fields';
import { SYNCED_TABLES, TRASH_GROUP_KEY, type SyncedRow } from './synced-tables';
import type { Writer } from './transaction';

/** The timestamps of `SyncFields`; only the helpers set them, from `writer.now`. */
type SyncTimestampKey = Exclude<keyof SyncFields, 'id'>;

const SYNC_TIMESTAMP_FIELDS: readonly SyncTimestampKey[] = ['createdAt', 'updatedAt', 'deletedAt'];

/**
 * The columns only the helpers write: the timestamps and the trash group marker (ADR-0026, point
 * 1). A new row may not carry them.
 */
const HELPER_COLUMN_KEYS: ReadonlySet<string> = new Set([
  ...SYNC_TIMESTAMP_FIELDS,
  TRASH_GROUP_KEY,
]);

/** The SQLite name of the trash group marker (ADR-0026, point 1). */
const TRASH_GROUP_COLUMN = 'trash_group_id';

/** Every field of `SyncFields` and the trash group marker: a patch may set none of them. */
const PATCH_REFUSED_KEYS: ReadonlySet<string> = new Set(['id', ...HELPER_COLUMN_KEYS]);

/**
 * A new row of `E` for `insertEntity`: every column except the timestamps, which the helper sets,
 * and the trash group marker, which `SyncedRow` leaves out and the helper refuses. The caller
 * creates the `id`.
 */
export type NewRow<E extends SyncedEntity> = Omit<SyncedRow<E>, SyncTimestampKey>;

/**
 * The fields an update may change: every column of `E` except the sync fields and the trash group
 * marker, which `SyncedRow` leaves out and the helper refuses. A key left out or set to
 * `undefined` stays as stored.
 */
export type EntityPatch<E extends SyncedEntity> = Partial<Omit<SyncedRow<E>, keyof SyncFields>>;

/** What `updateEntity` did. */
export interface UpdateOutcome<E extends SyncedEntity> {
  /** False if every value in the patch equals the stored one: then nothing was written. */
  readonly changed: boolean;
  /** The row as stored after the call: updated if `changed`, else as it was. */
  readonly row: SyncedRow<E>;
}

/** Why a write helper refused a call (see `EntityWriteRejectedError`). */
export type EntityWriteRejection =
  /**
   * A row or patch has a key that is no column of the table, one of the sync fields it may not
   * set, or the trash group marker `trashGroupId`, which only the helpers write.
   */
  | 'unknownField'
  /**
   * A new row leaves out (or sets `undefined` for) a column without a default, or a row or patch
   * sets `null` for a NOT NULL column.
   */
  | 'missingField'
  /**
   * A value does not have its column's storage type (ADR-0012 R6): for a TEXT column it is
   * neither `null` nor a string (e.g. a `Uint8Array` or a `Date`), for a REAL column neither
   * `null` nor a finite number (e.g. `'abc'`, `NaN` or an infinity), for a boolean column neither
   * `null`, `true` nor `false` (e.g. `1`). A Drizzle `SQL` object or column counts as no value of
   * any type.
   */
  | 'wrongValueType'
  /** A string takes more than `TEXT_VALUE_MAX_BYTES` (1 MiB) in UTF-8 (ADR-0012 R6). */
  | 'valueTooLarge'
  /**
   * A value of an INTEGER column (not a boolean one) is no safe integer: a fraction, a whole
   * number beyond ±(2^53−1), `NaN`, an infinity or no number at all, e.g. a string or a Drizzle
   * `SQL` object (ADR-0012 R6).
   */
  | 'unsafeInteger'
  /**
   * A value of a ms timestamp column the caller sets (`TIMESTAMP_COLUMNS`) is a safe integer
   * beyond ±`TIMESTAMP_LIMIT`, the range of a `Date` (ADR-0012 R6).
   */
  | 'timestampOutOfRange'
  /** A string holds U+0000, at which expo-sqlite on iOS would cut it (#98). */
  | 'nulCharacter'
  /**
   * A string holds a lone surrogate: a high one without a low one right after it, or a low one
   * without a high one right before it. The drivers store it as different bytes (#98).
   */
  | 'loneSurrogate'
  /** A value of an enum column is not in its list (`column.enumValues`). */
  | 'unknownEnumValue'
  /**
   * A value of a file path column (named `file_path` or `*_file_path`, ADR-0012 §1) that is not
   * `null` breaks the path rule (`isStoredFilePath`), e.g. `''`, `../home.db`, an absolute path,
   * upper case or a space.
   */
  | 'invalidFilePath'
  /**
   * The `id` of a new row is no lowercase UUID v7 (ADR-0007), e.g. `''`, uppercase text or a v4
   * UUID such as `expo-crypto`'s `randomUUID()`. Stored, it would stay in `id` and in
   * `change_log.entity_id` for good. Or the `id` given to `updateEntity`, `softDeleteEntity` or
   * `readActiveRow` is no string, e.g. a Drizzle `SQL` object or column, which Drizzle would put
   * into the `WHERE` clause as it is, or an ID a repository read is given is no string
   * (`refuseNonStringId`). There any string passes, so a stored row with an ID in an older format
   * stays reachable, and one that matches no row is `entity-not-found` (or no row for a read).
   */
  | 'invalidId'
  /** A value for a JSON column whose Zod schema is not registered yet (every value is refused). */
  | 'unvalidatedJsonColumn'
  /** A value for a JSON column that is no JSON text or fails the column's Zod schema. */
  | 'invalidJsonValue';

/**
 * A write helper was called with a row, patch or `id` that breaks its contract. A programmer error,
 * not user input: thrown before any statement of the call, so the call wrote nothing and the
 * Writer stays usable. Kept out of the public API. Neither `message` nor a field holds a key of
 * the input, a value or a value's size.
 */
export class EntityWriteRejectedError extends Error {
  override readonly name = 'EntityWriteRejectedError';
  readonly code: EntityWriteRejection;
  readonly entity: SyncedEntity;
  /**
   * The SQLite name of the column whose value was refused (`id` for `invalidId`); null for
   * `unknownField` and `missingField`, which name no column.
   */
  readonly column: string | null;

  constructor(code: EntityWriteRejection, entity: SyncedEntity, column: string | null = null) {
    super(`a write of ${entity} was refused: ${code}`);
    this.code = code;
    this.entity = entity;
    this.column = column;
  }
}

/**
 * Inserts a new row of `entity` and its `change_log` entry, and returns the stored row.
 * `created_at` and `updated_at` become the transaction's time (`writer.now`), `deleted_at` and
 * `trash_group_id` NULL;
 * the entry gets `op` `insert`, `changed_fields` NULL, `changed_at` = `writer.now`, `synced_at`
 * NULL and this device's ID. So all rows of one transaction share one `changed_at`.
 *
 * The caller creates the ID before the transaction (a lowercase UUID v7 from its `IdGenerator`,
 * ADR-0007) and reuses it when it retries after a failed write. If a COMMIT reported failure but
 * was still replayed from the WAL after a crash, the retry then throws `entity-exists` instead of
 * storing the entity twice: the app can treat that as "already saved".
 *
 * Until the schema of `setting.value` is registered, every insert into `setting` is refused, at
 * the latest with `unvalidatedJsonColumn` (see the file comment).
 *
 * @throws {EntityWriteRejectedError} before any statement: `unknownField` (also for
 *   `createdAt`, `updatedAt`, `deletedAt` or `trashGroupId` in `row`), `missingField`, `wrongValueType`,
 *   `unsafeInteger`, `timestampOutOfRange`, `valueTooLarge` (a string over 1 MiB in UTF-8),
 *   `unknownEnumValue`, `nulCharacter`, `loneSurrogate`, `invalidFilePath` (a file path breaks
 *   the path rule), `unvalidatedJsonColumn`, `invalidJsonValue` or `invalidId` (the `id` is no
 *   lowercase UUID v7).
 * @throws {DatabaseError} `entity-exists` if a row with this ID is stored, active or in the trash;
 *   nothing is written and the Writer stays usable. `write-failed` (step `statement`) for a
 *   driver error, e.g. a foreign key violation; the Writer is failed and `writeTransaction` rolls
 *   back.
 */
export function insertEntity<E extends SyncedEntity>(
  writer: Writer,
  entity: E,
  row: NewRow<E>,
): SyncedRow<E> {
  const table = syncedTable(entity);
  const values = checkedValues(entity, table, row, HELPER_COLUMN_KEYS);
  checkComplete(entity, table, values);
  // The checked value, never `row.id` read a second time: a getter could return another one.
  const id = checkedId(values);
  if (!isLowercaseUuidV7(id)) throw new EntityWriteRejectedError('invalidId', entity, 'id');
  refuseExisting(writer, entity, id);

  const changedAt: Timestamp = writer.now;
  const stored = writer.run(entity, (db) =>
    onlyRow(
      db
        .insert(table.table)
        .values({
          ...values,
          createdAt: changedAt,
          updatedAt: changedAt,
          deletedAt: null,
          [TRASH_GROUP_KEY]: null,
        })
        .returning()
        .all(),
    ),
  );
  appendChangeLogEntry(writer, {
    entity,
    entityId: id,
    op: 'insert',
    changedFields: null,
    changedAt,
  });
  return asSyncedRow<E>(stored);
}

/**
 * Changes the fields in `patch` of the active row `id`, logs the change (`op` `update`,
 * `changed_fields` = the SQLite names of the columns whose value really changed) and returns the
 * stored row. Sets `updated_at` and `changed_at` to the transaction's time. If no value differs
 * from the stored one, it writes neither the row nor an entry.
 *
 * `updated_at` becomes `writer.now` even if the stored value is later: the device clock can go
 * backwards. The trash group marker stays as stored: an active row's marker means nothing
 * (ADR-0026, point 1), and its next soft delete overwrites it.
 *
 * A patch should carry only the fields the caller changes. Every value in it is checked before
 * the stored row is read, unchanged ones too: a patch that repeats a stored value which breaks a
 * rule (e.g. one over 1 MiB, written before the check existed) is refused, while a patch without
 * it still changes the other columns.
 *
 * @throws {EntityWriteRejectedError} before any statement: `unknownField`, `missingField`,
 *   `wrongValueType`, `unsafeInteger`, `timestampOutOfRange`, `valueTooLarge` (a string over
 *   1 MiB in UTF-8), `unknownEnumValue`, `nulCharacter`, `loneSurrogate`, `invalidFilePath` (a
 *   file path breaks the path rule), `unvalidatedJsonColumn`, `invalidJsonValue` (a JSON column
 *   without a registered schema refuses every value, see the file comment) or `invalidId` (the
 *   `id` is no string).
 * @throws {DatabaseError} `entity-not-found` or `entity-deleted` before anything is written; the
 *   Writer stays usable. `write-failed` (step `statement`) for a driver error; the Writer is
 *   failed and `writeTransaction` rolls back.
 */
export function updateEntity<E extends SyncedEntity>(
  writer: Writer,
  entity: E,
  id: EntityId,
  patch: EntityPatch<E>,
): UpdateOutcome<E> {
  const table = syncedTable(entity);
  const values = checkedValues(entity, table, patch, PATCH_REFUSED_KEYS);
  const stored = readActiveValues(writer, entity, id);

  const changes = Object.entries(values).filter(([key, value]) => stored[key] !== value);
  if (changes.length === 0) return { changed: false, row: asSyncedRow<E>(stored) };

  const changedFields = encodeChangedFields(changes.map(([key]) => columnOf(table, key).name));
  const changedAt: Timestamp = writer.now;
  const updated = writer.run(entity, (db) =>
    onlyRow(
      db
        .update(table.table)
        .set({ ...Object.fromEntries(changes), updatedAt: changedAt })
        .where(eq(table.id, id))
        .returning()
        .all(),
    ),
  );
  appendChangeLogEntry(writer, { entity, entityId: id, op: 'update', changedFields, changedAt });
  return { changed: true, row: asSyncedRow<E>(updated) };
}

/**
 * Moves the active row `id` to the trash: `deleted_at` and `updated_at` become the transaction's
 * time, `trash_group_id` becomes `id`, and the entry (`op` `delete`, `changed_fields` NULL) gets the
 * same `changed_at`. One statement writes the timestamps and the marker, so they commit together.
 *
 * The marker anchors the trash group (ADR-0026, point 1): by default the row is the root of a
 * group of one, whatever marker it carried while active. The soft-delete cascade
 * (`./trash-cascade.ts`) passes the root's `id` as `trashGroupId` for every row it takes along.
 *
 * The cascade runs in the same transaction, so every row of it shares one `changed_at`. It selects
 * only the active children (`deleted_at IS NULL`): a child already in the trash keeps its own
 * `deleted_at` and group, and this helper throws `entity-deleted` for it.
 *
 * @throws {EntityWriteRejectedError} `invalidId` before any statement if `id` or `trashGroupId` is
 *   no string.
 * @throws {DatabaseError} `entity-not-found` or `entity-deleted` before anything is written; the
 *   Writer stays usable. `write-failed` (step `statement`) for a driver error, or if the UPDATE
 *   changed no row (e.g. a trigger skipped it with `RAISE(IGNORE)`), so no `delete` entry is
 *   logged for a delete that did not happen; the Writer is failed and `writeTransaction` rolls
 *   back.
 */
export function softDeleteEntity(
  writer: Writer,
  entity: SyncedEntity,
  id: EntityId,
  trashGroupId: EntityId = id,
): void {
  const table = syncedTable(entity);
  refuseNonStringId(entity, 'id', id);
  refuseNonStringId(entity, TRASH_GROUP_COLUMN, trashGroupId);
  readActiveValues(writer, entity, id);

  const changedAt: Timestamp = writer.now;
  // RETURNING rather than the `changes` of `.run()`: `SyncDatabase` types the run result as
  // `unknown`, and the drivers report it differently. One returned row is one changed row (#133).
  writer.run(entity, (db) =>
    onlyRow(
      db
        .update(table.table)
        .set({ deletedAt: changedAt, updatedAt: changedAt, [TRASH_GROUP_KEY]: trashGroupId })
        .where(eq(table.id, id))
        .returning({ id: table.id })
        .all(),
    ),
  );
  appendChangeLogEntry(writer, {
    entity,
    entityId: id,
    op: 'delete',
    changedFields: null,
    changedAt,
  });
}

/**
 * Sets the nullable reference columns `columnNames` (SQLite names) of the row `id` to NULL, active
 * or in the trash, for the purge (ADR-0026, point 2, "Cleared"): `updated_at` becomes the
 * transaction's time, and one `update` entry lists the columns in canonical order. `deleted_at`
 * and `trash_group_id` stay as stored, so a trashed row stays in its group and its due date does
 * not move. Unlike `updateEntity` it takes no values, only columns to clear, and writes a trashed
 * row too, which `updateEntity` refuses. Only the purge calls it, with columns it read as not
 * NULL.
 *
 * @throws {Error} before any statement if `columnNames` is empty, names a column twice, or names
 *   one that is no column of the table or is NOT NULL: a programmer error of the purge.
 * @throws {DatabaseError} `write-failed` (step `statement`) for a driver error, or if the UPDATE
 *   changed no row (the row is gone); the Writer is failed and `writeTransaction` rolls back.
 */
export function clearReferences(
  writer: Writer,
  entity: SyncedEntity,
  id: EntityId,
  columnNames: readonly string[],
): void {
  const table = syncedTable(entity);
  refuseNonStringId(entity, 'id', id);
  const cleared = clearedColumnValues(table, columnNames);
  const changedAt: Timestamp = writer.now;
  writer.run(entity, (db) =>
    onlyRow(
      db
        .update(table.table)
        .set({ ...cleared, updatedAt: changedAt })
        .where(eq(table.id, id))
        .returning({ id: table.id })
        .all(),
    ),
  );
  appendChangeLogEntry(writer, {
    entity,
    entityId: id,
    op: 'update',
    changedFields: encodeChangedFields(columnNames),
    changedAt,
  });
}

/**
 * Deletes the trashed row `id` for good, for the purge (ADR-0026, point 3), and logs it (`op`
 * `purge`, `changed_fields` NULL, `changed_at` = the transaction's time). The `DELETE` is bound
 * to the `id` and repeats the member condition as a second safeguard: `deleted_at IS NOT NULL
 * AND trash_group_id IS trashGroupId`, with the marker the purge read (NULL for a group of its
 * own without one). So it never deletes an active row or one that left the group since.
 *
 * @throws {DatabaseError} `write-failed` (step `statement`) for a driver error, or if the
 *   `DELETE` removed no row because the row is gone or no longer meets the member condition; the
 *   Writer is failed and `writeTransaction` rolls back the whole purge.
 */
export function purgeRow(
  writer: Writer,
  entity: SyncedEntity,
  id: EntityId,
  trashGroupId: string | null,
): void {
  const table = syncedTable(entity);
  refuseNonStringId(entity, 'id', id);
  writer.run(entity, (db) =>
    onlyRow(
      db
        .delete(table.table)
        .where(trashedMemberCondition(table, id, trashGroupId))
        .returning({ id: table.id })
        .all(),
    ),
  );
  appendChangeLogEntry(writer, {
    entity,
    entityId: id,
    op: 'purge',
    changedFields: null,
    changedAt: writer.now,
  });
}

/**
 * Brings the trashed row `id` back from the trash, for the restore of its group (ADR-0026, point
 * 6): `deleted_at` and `trash_group_id` become NULL, the nullable reference columns `clearColumns`
 * (SQLite names) too, and `updated_at` the transaction's time. One `update` entry lists, in
 * canonical order, every column that changed: `deleted_at`, `trash_group_id` unless the row had no
 * marker (`trashGroupId` null, a group of its own), and every column of `clearColumns`.
 *
 * The `UPDATE` repeats the member condition as a safeguard, as `purgeRow` does: `deleted_at IS NOT
 * NULL AND trash_group_id IS trashGroupId`, with the marker the restore read. So it never writes an
 * active row or one that left the group since. Only the restore calls it, with columns it read as
 * not NULL.
 *
 * @throws {EntityWriteRejectedError} `invalidId` before any statement if `id` is no string.
 * @throws {Error} before any statement if `clearColumns` names a column twice, or one that is no
 *   nullable column of the table: a programmer error of the restore.
 * @throws {DatabaseError} `write-failed` (step `statement`) for a driver error, or if the `UPDATE`
 *   changed no row; the Writer is failed and `writeTransaction` rolls back the whole restore.
 */
export function restoreRow(
  writer: Writer,
  entity: SyncedEntity,
  id: EntityId,
  trashGroupId: string | null,
  clearColumns: readonly string[],
): void {
  const table = syncedTable(entity);
  refuseNonStringId(entity, 'id', id);
  const cleared = clearColumns.length === 0 ? {} : clearedColumnValues(table, clearColumns);
  const changedAt: Timestamp = writer.now;
  writer.run(entity, (db) =>
    onlyRow(
      db
        .update(table.table)
        .set({ ...cleared, deletedAt: null, [TRASH_GROUP_KEY]: null, updatedAt: changedAt })
        .where(trashedMemberCondition(table, id, trashGroupId))
        .returning({ id: table.id })
        .all(),
    ),
  );
  const markerColumn = trashGroupId === null ? [] : [TRASH_GROUP_COLUMN];
  appendChangeLogEntry(writer, {
    entity,
    entityId: id,
    op: 'update',
    changedFields: encodeChangedFields(['deleted_at', ...markerColumn, ...clearColumns]),
    changedAt,
  });
}

/**
 * Moves the trashed row `id` from the group `fromTrashGroupId` to the group `toTrashGroupId`, for a
 * link row the restore leaves in the trash (ADR-0026, point 6, "Link rows with a parent in another
 * group"): `trash_group_id` changes, `deleted_at` stays as stored, so the row's due date does not
 * move. `updated_at` becomes the transaction's time, and one `update` entry lists
 * `["trash_group_id"]`. The `UPDATE` repeats the member condition of the old group as a safeguard.
 *
 * @throws {EntityWriteRejectedError} `invalidId` before any statement if `id` or `toTrashGroupId`
 *   is no string.
 * @throws {DatabaseError} `write-failed` (step `statement`) for a driver error, or if the `UPDATE`
 *   changed no row; the Writer is failed and `writeTransaction` rolls back the whole restore.
 */
export function moveToTrashGroup(
  writer: Writer,
  entity: SyncedEntity,
  id: EntityId,
  fromTrashGroupId: string | null,
  toTrashGroupId: EntityId,
): void {
  const table = syncedTable(entity);
  refuseNonStringId(entity, 'id', id);
  refuseNonStringId(entity, TRASH_GROUP_COLUMN, toTrashGroupId);
  const changedAt: Timestamp = writer.now;
  writer.run(entity, (db) =>
    onlyRow(
      db
        .update(table.table)
        .set({ [TRASH_GROUP_KEY]: toTrashGroupId, updatedAt: changedAt })
        .where(trashedMemberCondition(table, id, fromTrashGroupId))
        .returning({ id: table.id })
        .all(),
    ),
  );
  appendChangeLogEntry(writer, {
    entity,
    entityId: id,
    op: 'update',
    changedFields: encodeChangedFields([TRASH_GROUP_COLUMN]),
    changedAt,
  });
}

/** The row `id`, trashed and carrying the marker `trashGroupId` (NULL included). */
function trashedMemberCondition(
  table: SyncedTableView,
  id: EntityId,
  trashGroupId: string | null,
): SQL | undefined {
  const deletedAt = columnOf(table, 'deletedAt');
  const marker = columnOf(table, TRASH_GROUP_KEY);
  return and(eq(table.id, id), isNotNull(deletedAt), sql`${marker} IS ${trashGroupId}`);
}

/**
 * `{ key: null }` for every column of `columnNames`, by field key, for `clearReferences`.
 *
 * @throws {Error} if the list is empty, holds a name twice, or a name is no nullable column of
 *   the table. The message names no column: the purge only passes names from its rules.
 */
function clearedColumnValues(
  table: SyncedTableView,
  columnNames: readonly string[],
): Record<string, null> {
  if (columnNames.length === 0 || new Set(columnNames).size !== columnNames.length) {
    throw new Error('a reference clear needs distinct column names');
  }
  const keysByName = new Map(
    [...table.columns].map(([key, column]) => [column.name, { key, column }]),
  );
  return Object.fromEntries(
    columnNames.map((name) => {
      const found = keysByName.get(name);
      if (found === undefined || found.column.notNull) {
        throw new Error('a reference clear named no nullable column of the table');
      }
      return [found.key, null];
    }),
  );
}

/** A synced table seen through the columns every one of them has. */
interface SyncedTableView {
  readonly table: SQLiteTable;
  /** By field key, e.g. `coverPhotoId`; a Map, so no prototype key ever counts as a column. */
  readonly columns: ReadonlyMap<string, SQLiteColumn>;
  readonly id: SQLiteColumn;
  /** The SQLite names of the table's columns in `JSON_COLUMNS`. */
  readonly jsonColumns: ReadonlySet<string>;
  /** The SQLite names of the table's columns in `TIMESTAMP_COLUMNS`. */
  readonly timestampColumns: ReadonlySet<string>;
  /**
   * The SQLite names of the table's file path columns, found by the naming rule of ADR-0012 §1
   * (`isFilePathColumnName`) in the table's own columns, not in a list.
   */
  readonly filePathColumns: ReadonlySet<string>;
}

function buildTableView(entity: SyncedEntity): SyncedTableView {
  const table: SQLiteTable = SYNCED_TABLES[entity];
  const columns = new Map<string, SQLiteColumn>(Object.entries(getTableColumns(table)));
  const jsonColumns = new Set(
    JSON_COLUMNS.filter((ref) => ref.table === entity).map((ref) => ref.column),
  );
  const timestampColumns = new Set(
    TIMESTAMP_COLUMNS.filter((ref) => ref.table === entity).map((ref) => ref.column),
  );
  const filePathColumns = new Set(
    [...columns.values()].map((column) => column.name).filter(isFilePathColumnName),
  );
  return {
    table,
    columns,
    id: columnOf({ columns }, 'id'),
    jsonColumns,
    timestampColumns,
    filePathColumns,
  };
}

/** Built once: the schema does not change while the app runs. */
const TABLE_VIEWS: ReadonlyMap<SyncedEntity, SyncedTableView> = new Map(
  SYNCED_ENTITIES.map((entity) => [entity, buildTableView(entity)]),
);

/**
 * The table of `entity` from the allow-list `SYNCED_TABLES`, with its columns by key. Checks the
 * key at runtime too, so an untyped caller cannot reach a prototype key such as `__proto__`.
 */
function syncedTable(entity: SyncedEntity): SyncedTableView {
  const view = Object.hasOwn(SYNCED_TABLES, entity) ? TABLE_VIEWS.get(entity) : undefined;
  // Never names the value: it did not come from the allow-list.
  if (view === undefined) throw new Error('a write named a table that is no synced entity');
  return view;
}

function columnOf(view: Pick<SyncedTableView, 'columns'>, key: string): SQLiteColumn {
  const column = view.columns.get(key);
  // Unreachable for the keys passed here, which `checkedValues` and the schema vouch for. The key
  // is not named, in case a caller ever passes one from input.
  if (column === undefined) throw new Error('a write named a key that is no column');
  return column;
}

/**
 * The entries of `input` to write, keyed by field. Every key must be a column and not in
 * `refusedKeys` (`unknownField`), no NOT NULL column may get `null` (`missingField`), and every
 * value must keep the rules of the file comment: its column's storage type (`wrongValueType`,
 * `unsafeInteger`), the timestamp bound (`timestampOutOfRange`), the size ceiling
 * (`valueTooLarge`), its enum list (`unknownEnumValue`), no U+0000 (`nulCharacter`), no lone
 * surrogate (`loneSurrogate`), the path rule of a file path column (`invalidFilePath`) and its
 * registered JSON schema (`unvalidatedJsonColumn`, `invalidJsonValue`).
 *
 * The checks run in this order, the cheap ones first and the only one that parses last. A value
 * that breaks several rules gets the code of the first:
 * 1. key, `null`, storage type and timestamp bound take constant time;
 * 2. the size check reads a string only when its length leaves the answer open, and it bounds
 *    every later check to 1 MiB;
 * 3. the enum check compares with a few short values;
 * 4. the U+0000 and the lone surrogate check scan the string once each;
 * 5. the path rule of a file path column refuses a string of more than 200 characters by its
 *    length and reads a shorter one once. It sits after the character checks for consistent
 *    codes, not for cost: a path with U+0000 or a lone surrogate gets `nulCharacter` or
 *    `loneSurrogate`, as in every other non-enum TEXT column (an enum value gets
 *    `unknownEnumValue` in step 3);
 * 6. the JSON check parses, so `JSON.parse` never reads a value that a cheaper check refuses.
 *
 * A key set to `undefined` counts as not given and is left out: an update keeps the stored
 * value, and `checkComplete` refuses it on insert.
 */
function checkedValues(
  entity: SyncedEntity,
  table: SyncedTableView,
  input: object,
  refusedKeys: ReadonlySet<string>,
): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) {
    const column = table.columns.get(key);
    if (column === undefined || refusedKeys.has(key)) {
      throw new EntityWriteRejectedError('unknownField', entity);
    }
    if (value === undefined) continue;
    if (value === null && column.notNull)
      throw new EntityWriteRejectedError('missingField', entity);
    checkTextType(entity, column, value);
    checkIntegerValue(entity, column, value);
    checkBooleanType(entity, column, value);
    checkRealType(entity, column, value);
    if (table.timestampColumns.has(column.name)) checkTimestampRange(entity, column.name, value);
    checkTextSize(entity, column, value);
    checkEnumValue(entity, column, value);
    checkTextCharacters(entity, column, value);
    if (table.filePathColumns.has(column.name)) checkFilePath(entity, column.name, value);
    if (table.jsonColumns.has(column.name)) checkJsonValue(entity, column.name, value);
    values[key] = value;
  }
  return values;
}

/**
 * Refuses a new row that leaves out a column without a default, before SQL: SQLite would store
 * NULL for it, or fail the Writer for a NOT NULL one. The timestamps are the helper's.
 */
function checkComplete(
  entity: SyncedEntity,
  table: SyncedTableView,
  values: Readonly<Record<string, unknown>>,
): void {
  for (const [key, column] of table.columns) {
    if (HELPER_COLUMN_KEYS.has(key) || column.hasDefault || Object.hasOwn(values, key)) continue;
    throw new EntityWriteRejectedError('missingField', entity);
  }
}

/**
 * The `id` of a new row as `checkedValues` and `checkComplete` let it through: present, not null
 * and a string (the `id` column is TEXT NOT NULL without a default).
 */
function checkedId(values: Readonly<Record<string, unknown>>): EntityId {
  const id = values['id'];
  // Unreachable after those checks. The value is not named, as it came from the caller.
  if (typeof id !== 'string') throw new Error('a checked row has no string id');
  return id;
}

/**
 * Refuses a value of a TEXT column that is neither `null` nor a string, before it reaches SQL
 * (ADR-0012 R6). Drizzle passes such a value on unchanged, and expo-sqlite binds a `Uint8Array`
 * as a BLOB of any size and, on Android, any other object as the text of its native `toString()`
 * (`android/src/main/cpp/NativeStatementBinding.cpp`), so a `Date` would be lost as text like
 * `{}`.
 */
function checkTextType(entity: SyncedEntity, column: SQLiteColumn, value: unknown): void {
  if (!is(column, SQLiteText) || value === null || typeof value === 'string') return;
  throw new EntityWriteRejectedError('wrongValueType', entity, column.name);
}

/**
 * Refuses a value of an INTEGER column that is no safe integer, before it reaches SQL (ADR-0012
 * R6): SQLite would store a fraction as REAL, `NaN` as NULL, and a whole number beyond ±(2^53−1)
 * as an INTEGER that JavaScript cannot read back exactly. Boolean columns are no `SQLiteInteger`;
 * `checkBooleanType` checks them.
 */
function checkIntegerValue(entity: SyncedEntity, column: SQLiteColumn, value: unknown): void {
  if (!is(column, SQLiteInteger) || value === null || Number.isSafeInteger(value)) return;
  throw new EntityWriteRejectedError('unsafeInteger', entity, column.name);
}

/**
 * Refuses a value of a boolean column that is neither `null`, `true` nor `false`, before it
 * reaches SQL (ADR-0012 R6 relies on exactly 0 or 1). Drizzle writes any other value as 1 if it is
 * truthy (`'false'` too) and 0 if not, and puts a `SQL` object into the statement as it is
 * (`` sql`7` `` is stored as 7).
 */
function checkBooleanType(entity: SyncedEntity, column: SQLiteColumn, value: unknown): void {
  if (!is(column, SQLiteBoolean) || value === null || typeof value === 'boolean') return;
  throw new EntityWriteRejectedError('wrongValueType', entity, column.name);
}

/**
 * Refuses a value of a REAL column that is neither `null` nor a finite number, before it reaches
 * SQL (ADR-0012 R6: a value's storage type is its column's). Drizzle passes such a value on as it
 * is: SQLite would store a string that is no number as TEXT and `NaN` as NULL, and an infinity is
 * no measure and turns into `null` in JSON (`JSON.stringify`). A `SQL` object goes into the
 * statement as it is (`` sql`'abc'` `` is stored as TEXT). A numeric string is refused too, as
 * for INTEGER columns: the type of the value decides, not what SQLite would make of it.
 */
function checkRealType(entity: SyncedEntity, column: SQLiteColumn, value: unknown): void {
  if (!is(column, SQLiteReal) || value === null) return;
  if (typeof value === 'number' && Number.isFinite(value)) return;
  throw new EntityWriteRejectedError('wrongValueType', entity, column.name);
}

/**
 * Refuses a ms timestamp beyond ±`TIMESTAMP_LIMIT` for the timestamp column `columnName`, before
 * it reaches SQL (ADR-0012 R6): a safe integer up to ±(2^53−1) passes `checkIntegerValue`, but no
 * `Date` holds it, and every later backup would fail on it.
 */
function checkTimestampRange(entity: SyncedEntity, columnName: string, value: unknown): void {
  if (typeof value !== 'number' || Math.abs(value) <= TIMESTAMP_LIMIT) return;
  throw new EntityWriteRejectedError('timestampOutOfRange', entity, columnName);
}

/**
 * Refuses a string that takes more than `TEXT_VALUE_MAX_BYTES` in UTF-8, before it reaches SQL
 * or a later check (ADR-0012 R6). Only a TEXT column gets a string: every other column class
 * refuses it. The error names the column, never the value or its size.
 */
function checkTextSize(entity: SyncedEntity, column: SQLiteColumn, value: unknown): void {
  if (typeof value !== 'string' || !exceedsTextValueLimit(value)) return;
  throw new EntityWriteRejectedError('valueTooLarge', entity, column.name);
}

/** Refuses a value of an enum column that is not in its list, before it reaches SQL. */
function checkEnumValue(entity: SyncedEntity, column: SQLiteColumn, value: unknown): void {
  const allowed: readonly string[] | undefined = column.enumValues;
  if (allowed === undefined || value === null) return;
  if (typeof value === 'string' && allowed.includes(value)) return;
  throw new EntityWriteRejectedError('unknownEnumValue', entity, column.name);
}

/**
 * Refuses a string with U+0000 or a lone surrogate, before it reaches SQL or `JSON.parse`
 * (founder decisions on #98): the drivers would store it as different bytes. The U+0000 check
 * comes first because it is a native search. The error names the column, never the value or the
 * position of the character.
 */
function checkTextCharacters(entity: SyncedEntity, column: SQLiteColumn, value: unknown): void {
  if (typeof value !== 'string') return;
  if (containsNulCharacter(value)) {
    throw new EntityWriteRejectedError('nulCharacter', entity, column.name);
  }
  if (containsLoneSurrogate(value)) {
    throw new EntityWriteRejectedError('loneSurrogate', entity, column.name);
  }
}

/**
 * Refuses a value of the file path column `columnName` that breaks the path rule (ADR-0012 §1),
 * before it reaches SQL: every later backup would fail on it (B3, R6), and a path such as
 * `../home.db` could lead the file service outside `files/`. `null` passes: a nullable column
 * then names no file, and a NOT NULL one has refused it already (`missingField`). The error
 * names the column, never the value.
 */
function checkFilePath(entity: SyncedEntity, columnName: string, value: unknown): void {
  if (value === null || isStoredFilePath(value)) return;
  throw new EntityWriteRejectedError('invalidFilePath', entity, columnName);
}

/**
 * Refuses a value of the JSON column `columnName` unless it passes the column's registered
 * schema, before it reaches SQL. The error names the column, never the value.
 *
 * This checks only the column schema: for `annotation.points` not the point count per kind,
 * not a patch that changes only `kind`, and not the exact text (extra keys or unrounded
 * coordinates pass). That is enough because the repositories write the drawing columns only as
 * text from `encodeAnnotationPoints` and `encodeCalibrationPoint` (ADR-0041 §2, §4), which round,
 * keep only the format's keys and enforce the per-kind rule.
 */
function checkJsonValue(entity: SyncedEntity, columnName: string, value: unknown): void {
  const rejection = checkJsonColumnValue({ table: entity, column: columnName }, value);
  if (rejection === null) return;
  const code = rejection === 'unregistered' ? 'unvalidatedJsonColumn' : 'invalidJsonValue';
  throw new EntityWriteRejectedError(code, entity, columnName);
}

/**
 * Throws `entity-exists` if a row `id` of `entity` is stored, active or in the trash. Read inside
 * the transaction, whose write lock keeps the answer until COMMIT.
 */
function refuseExisting(writer: Writer, entity: SyncedEntity, id: EntityId): void {
  const table = syncedTable(entity);
  const [existing] = writer.run(entity, (db) =>
    db.select({ id: table.id }).from(table.table).where(eq(table.id, id)).all(),
  );
  if (existing !== undefined) throw new DatabaseError({ code: 'entity-exists', entity, id });
}

/**
 * The active row `id` of `entity`, read inside the transaction, whose write lock keeps it as read
 * until COMMIT. Repositories use it to check a parent before they write below it (spec → "Data
 * model": the repositories check the chain), the helpers before they change a row.
 *
 * @throws {EntityWriteRejectedError} `invalidId` before any statement if `id` is no string.
 * @throws {DatabaseError} `entity-not-found` if there is none, `entity-deleted` if it is in the
 *   trash; nothing is written and the Writer stays usable. `write-failed` (step `statement`) for a
 *   driver error; the Writer is failed and `writeTransaction` rolls back.
 */
export function readActiveRow<E extends SyncedEntity>(
  writer: Writer,
  entity: E,
  id: EntityId,
): SyncedRow<E> {
  return asSyncedRow<E>(readActiveValues(writer, entity, id));
}

/**
 * Refuses an ID that is no string before it reaches a query: `eq` would put a `SQL` object, a
 * column or anything with `getSQL()` into the statement as it is (Drizzle's `bindIfParam`), e.g.
 * `'x' OR 1`, which matches every row. Any string passes, so a stored row with an ID in an older
 * format stays readable and changeable. `readActiveRow`, `updateEntity` and `softDeleteEntity`
 * check their `id` with it, and every repository read every ID it is given (#109), outside
 * `readRows` or `Writer.run`, which would turn the error into `read-failed` or `write-failed`.
 *
 * @param column The SQLite name of the column the ID is compared with, e.g. `id` or `room_id`.
 * @throws {EntityWriteRejectedError} `invalidId` naming `entity` and `column`, never the value.
 */
export function refuseNonStringId(
  entity: SyncedEntity,
  column: string,
  id: unknown,
): asserts id is EntityId {
  if (typeof id === 'string') return;
  throw new EntityWriteRejectedError('invalidId', entity, column);
}

/** `readActiveRow` with the row by field key, as `updateEntity` compares it with a patch. */
function readActiveValues(
  writer: Writer,
  entity: SyncedEntity,
  id: EntityId,
): Readonly<Record<string, unknown>> {
  const table = syncedTable(entity);
  refuseNonStringId(entity, 'id', id);
  const [stored]: readonly Record<string, unknown>[] = writer.run(entity, (db) =>
    db.select().from(table.table).where(eq(table.id, id)).all(),
  );
  if (stored === undefined) throw new DatabaseError({ code: 'entity-not-found', entity, id });
  if (stored['deletedAt'] !== null) {
    throw new DatabaseError({ code: 'entity-deleted', entity, id });
  }
  return stored;
}

/**
 * A row Drizzle selected or returned from `SYNCED_TABLES[entity]` as `SyncedRow<E>`: a copy without
 * the trash group marker, which never leaves home-core's write path (ADR-0026, "`home-core` public
 * API"). The view holds the table as a plain `SQLiteTable`, so Drizzle types the row loosely; the
 * table it came from fixes its shape.
 */
function asSyncedRow<E extends SyncedEntity>(row: Readonly<Record<string, unknown>>): SyncedRow<E> {
  const { [TRASH_GROUP_KEY]: _marker, ...rest } = row;
  return rest as SyncedRow<E>;
}

/**
 * The row an `INSERT … RETURNING` or `UPDATE … RETURNING` of one row returned, read with `all`
 * like every result in home-core, never with `.get()` (#127, `packages/home-core/CLAUDE.md`).
 * Called inside `Writer.run`, so its error fails the Writer as `write-failed`, and the transaction
 * rolls back instead of logging a change for a row that was not written as one.
 *
 * No row means the write did not happen, e.g. a trigger skipped it with `RAISE(IGNORE)`. More
 * than one cannot happen today: the insert writes one row, and the update and the soft delete
 * match the primary key. The check stays, so a write that ever touched more rows rolls back
 * instead of going on.
 *
 * @throws {RangeError} if there is no row or more than one.
 */
function onlyRow<T>(rows: readonly T[]): T {
  const [row] = rows;
  if (row === undefined || rows.length > 1) {
    throw new RangeError(`the write returned ${rows.length} rows instead of one`);
  }
  return row;
}

/** One `change_log` entry, as the helpers describe it. */
interface ChangeLogEntryValues {
  readonly entity: SyncedEntity;
  readonly entityId: EntityId;
  readonly op: ChangeOperation;
  /** Canonical text from `encodeChangedFields` for `update`, else null. */
  readonly changedFields: string | null;
  /** The transaction's time, which is the row's `updated_at`. */
  readonly changedAt: Timestamp;
}

/** Appends the entry with this device's ID and `synced_at` NULL (v1.0 never syncs). */
function appendChangeLogEntry(writer: Writer, entry: ChangeLogEntryValues): void {
  writer.run('change_log', (db) =>
    db
      .insert(changeLog)
      .values({ ...entry, deviceId: writer.deviceId, syncedAt: null })
      .run(),
  );
}
