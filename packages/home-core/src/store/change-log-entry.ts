/** Reading `change_log` rows (spec → "`change_log` format"). */

import { getTableName } from 'drizzle-orm';
import { DatabaseError } from '../database/errors';
import { changeLog } from '../schema/change-log';
import { CHANGE_OPERATIONS, SYNCED_ENTITIES, type ChangeLogEntry } from '../sync';
import { parseChangedFields } from './changed-fields';
import { readEnumValue } from './enum-value';

/** A `change_log` row as Drizzle selects it; its enum types are not checked yet. */
export type ChangeLogRow = typeof changeLog.$inferSelect;

/**
 * Maps a `change_log` row to a frozen `ChangeLogEntry`, checking every stored value it relies on.
 * Throws `DatabaseError` `unknown-enum-value` for an `entity` or `op` home-core does not know, and
 * `invalid-stored-value` for a `changed_fields` that breaks its format (`./changed-fields.ts`);
 * both name the row and the column, never the value; the latter also carries the broken rule as
 * `reason`.
 */
export function toChangeLogEntry(row: ChangeLogRow): ChangeLogEntry {
  const location = { table: getTableName(changeLog), id: row.id };
  const entity = readEnumValue({
    ...location,
    column: changeLog.entity.name,
    value: row.entity,
    values: SYNCED_ENTITIES,
  });
  const op = readEnumValue({
    ...location,
    column: changeLog.op.name,
    value: row.op,
    values: CHANGE_OPERATIONS,
  });
  const changedFields = parseChangedFields(op, row.changedFields);
  if (!changedFields.ok) {
    throw new DatabaseError({
      code: 'invalid-stored-value',
      ...location,
      column: changeLog.changedFields.name,
      reason: changedFields.error,
    });
  }

  return Object.freeze({
    id: row.id,
    entity,
    entityId: row.entityId,
    op,
    changedFields: changedFields.value,
    changedAt: row.changedAt,
    deviceId: row.deviceId,
    syncedAt: row.syncedAt,
  });
}
