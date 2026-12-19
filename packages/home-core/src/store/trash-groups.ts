/**
 * Listing the trash groups for the purge (ADR-0026, points 1 and 3; #338): which trashed rows are
 * group roots, ordered oldest first, and which groups are due. A group is anchored by its marker
 * `trash_group_id` (point 1, "Robust reading"), never by `deleted_at`: `deleted_at` only orders
 * the groups and decides whether one is due.
 *
 * Only the automatic purge and "Papierkorb leeren" (`./trash-purge.ts`) read it; it stays out of
 * the public API (`src/index.ts`) with them. The trash screen gets its own reads in #55.
 */
import { inArray, isNotNull } from 'drizzle-orm';
import type { MigratedDatabase } from '../database/types';
import { readRows } from '../repositories/reads';
import { SYNCED_ENTITIES, type EntityId, type SyncedEntity, type Timestamp } from '../sync';
import type { PurgeGroupRoot } from './purge-group';
import { SYNCED_TABLES } from './synced-tables';

/** One day in ms (ADR-0007: timestamps are ms UTC). */
const DAY_MS = 86_400_000;

/** How long a group stays in the trash before it is due: 30 days, in ms (ADR-0026, point 1). */
export const TRASH_RETENTION_MS = 30 * DAY_MS;

/**
 * How many IDs one `IN (…)` list binds. Far below SQLite's limit on bound parameters (32,766 since
 * 3.32), so a large trash never makes a statement fail.
 */
const IDS_PER_STATEMENT = 500;

/** One trash group: its root, and the root's `deleted_at`, which orders the groups. */
export interface TrashGroup extends PurgeGroupRoot {
  /**
   * The root's `deleted_at`, or null if the stored value is no safe integer (damaged or foreign
   * data). Such a group is never due and sorts after every other one.
   */
  readonly deletedAt: Timestamp | null;
}

/** A trashed row as the group rules read it. */
interface TrashedRow {
  readonly entity: SyncedEntity;
  readonly id: EntityId;
  readonly deletedAt: Timestamp | null;
  readonly marker: string | null;
}

/**
 * Every trash group of the database, oldest first: by the root's `deleted_at`, then the root's
 * `id` (then its table, which only damaged data with one `id` in two tables needs).
 *
 * A trashed row is a group root when its marker is NULL, equals its own `id`, or names no root
 * (ADR-0026, point 1): G has a root only if exactly one row in all synced tables has the `id` G,
 * active or trashed, and that row is trashed and carries G itself. Every other trashed row is a
 * member of its marker's group and is not listed. This is the reading `purgeGroup` applies, so
 * every group listed here is one `purgeGroup` accepts as long as nothing was written in between.
 *
 * It reads outside a write transaction and writes nothing.
 *
 * @throws {DatabaseError} `read-failed` naming the table whose read failed.
 */
export function listTrashGroups(db: MigratedDatabase): TrashGroup[] {
  const trashed = SYNCED_ENTITIES.flatMap((entity) => readTrashedRows(db, entity));
  const selfMarked = trashed.filter((row) => row.marker === row.id).map((row) => row.id);
  const roots = idsStoredOnce(db, selfMarked);
  return trashed
    .filter((row) => row.marker === null || row.marker === row.id || !roots.has(row.marker))
    .map(({ entity, id, deletedAt }) => ({ entity, id, deletedAt }))
    .sort(compareOldestFirst);
}

/**
 * The groups of `groups` that are due at `now` (ADR-0026, point 1): the root's `deleted_at` is at
 * most `now − TRASH_RETENTION_MS`. A `deleted_at` after that, in the future included (a clock
 * moved back), or one that is no safe integer, is not due. Keeps the order of `groups`.
 */
export function dueTrashGroups(groups: readonly TrashGroup[], now: Timestamp): TrashGroup[] {
  const dueAtOrBefore = now - TRASH_RETENTION_MS;
  return groups.filter((group) => group.deletedAt !== null && group.deletedAt <= dueAtOrBefore);
}

/** The trashed rows of `entity`. */
function readTrashedRows(db: MigratedDatabase, entity: SyncedEntity): TrashedRow[] {
  const table = SYNCED_TABLES[entity];
  const rows = readRows(entity, () =>
    db
      .select({ id: table.id, deletedAt: table.deletedAt, marker: table.trashGroupId })
      .from(table)
      .where(isNotNull(table.deletedAt))
      .all(),
  );
  return rows.map((row) => ({
    entity,
    id: row.id,
    deletedAt: asTimestamp(row.deletedAt),
    marker: row.marker,
  }));
}

/**
 * `value` if it is a safe integer, else null. Drizzle hands a stored value on as it is, so damaged
 * data can put text or a real into an INTEGER column.
 */
export function asTimestamp(value: unknown): Timestamp | null {
  return Number.isSafeInteger(value) ? (value as Timestamp) : null;
}

/** The IDs of `ids` that exactly one row of all synced tables has, active or trashed. */
function idsStoredOnce(db: MigratedDatabase, ids: readonly EntityId[]): Set<EntityId> {
  const counts = new Map<EntityId, number>();
  for (let start = 0; start < ids.length; start += IDS_PER_STATEMENT) {
    const slice = ids.slice(start, start + IDS_PER_STATEMENT);
    for (const entity of SYNCED_ENTITIES) {
      for (const id of readStoredIds(db, entity, slice)) counts.set(id, (counts.get(id) ?? 0) + 1);
    }
  }
  return new Set([...counts].filter(([, count]) => count === 1).map(([id]) => id));
}

/** The IDs of `ids` that a row of `entity` has. */
function readStoredIds(
  db: MigratedDatabase,
  entity: SyncedEntity,
  ids: readonly EntityId[],
): EntityId[] {
  const table = SYNCED_TABLES[entity];
  const rows = readRows(entity, () =>
    db
      .select({ id: table.id })
      .from(table)
      .where(inArray(table.id, [...ids]))
      .all(),
  );
  return rows.map((row) => row.id);
}

/** Oldest first: `deleted_at` (null last), then `id`, then the table. */
function compareOldestFirst(a: TrashGroup, b: TrashGroup): number {
  return (
    compareDeletedAt(a.deletedAt, b.deletedAt) ||
    compareText(a.id, b.id) ||
    compareText(a.entity, b.entity)
  );
}

function compareDeletedAt(a: Timestamp | null, b: Timestamp | null): number {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return a - b;
}

/** By UTF-16 code units, as `Array.prototype.sort` without a comparator: no locale. */
function compareText(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}
