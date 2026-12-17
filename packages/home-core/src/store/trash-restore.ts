/**
 * Restoring one trash group (ADR-0026, point 6; spec → "Deletion behavior"; #1). A group is
 * anchored by its marker `trash_group_id` exactly as for the purge (`readGroup`, point 1), never by
 * `deleted_at`: a row the user deleted on its own, at the same millisecond or not, stays in the
 * trash.
 *
 * The restore first reads every member and decides, before any write:
 *
 * - a member's `parent` reference (NOT NULL) to a row trashed outside the group blocks
 *   (`restore-blocked`), except for a link row (`event_photo`, `event_material`, `event_document`,
 *   `photo_alignment`) whose one other parent is trashed in another group H with a root: that link
 *   row stays in the trash and moves to H (founder choice 4b);
 * - a member's `assignment` (Room, Wall or – for a Contact – Property) to a row trashed outside the
 *   group is cleared and reported, the target is not touched;
 * - `property.cover_photo_id` to a Photo trashed outside the group is cleared (#132); every other
 *   `link` stays as it is (#104 (b));
 * - a member that would break a partial unique index (one active calibration per photo …) blocks
 *   (`restore-blocked` naming the active row).
 *
 * Then it writes, in the same transaction: the moved link rows (`moveToTrashGroup`), then every
 * other member (`restoreRow`: `deleted_at` and `trash_group_id` NULL, cleared columns NULL, one
 * `update` entry listing them in canonical order). A refusal or an error writes nothing.
 */
import { and, asc, eq, inArray, is, isNull, ne } from 'drizzle-orm';
import { getTableConfig, SQLiteColumn } from 'drizzle-orm/sqlite-core';
import { DatabaseError } from '../database/errors';
import type { EntityId, SyncedEntity } from '../sync';
import { moveToTrashGroup, refuseNonStringId, restoreRow } from './entity-writes';
import {
  findGroupRoot,
  PURGE_REFERENCES,
  PURGE_TABLE_ORDER,
  readGroup,
  readTrashState,
  tableOf,
  type PurgeGroup,
  type PurgeGroupRoot,
  type PurgeReference,
} from './purge-group';
import type { Writer } from './transaction';

/** An assignment the restore cleared because its target lies in another trash group. */
export interface ClearedAssignment {
  /** The restored row: its table and `id`. */
  readonly entity: SyncedEntity;
  readonly id: EntityId;
  /** The cleared column, by SQLite name, e.g. `wall_id`. */
  readonly column: string;
  /**
   * The root of the trash group the target lies in, so the app can offer to restore it too; the
   * target itself if its group has no root (damaged or foreign data).
   */
  readonly trashedIn: PurgeGroupRoot;
}

/** What `restoreGroup` did. */
export interface RestoreOutcome {
  /** How many rows came back from the trash, the root included, each with one `update` entry. */
  readonly restoredRows: number;
  /** How many link rows stayed in the trash and moved to the group of their other parent. */
  readonly movedLinkRows: number;
  /** Every assignment cleared, by table, then `id`, then column. */
  readonly clearedAssignments: readonly ClearedAssignment[];
}

/** The link tables: rows with two NOT NULL parents (ADR-0026, point 6). */
const LINK_ROW_TABLES: ReadonlySet<SyncedEntity> = new Set([
  'event_photo',
  'event_material',
  'event_document',
  'photo_alignment',
]);

/** How many IDs one `IN (…)` list binds (see `trash-cascade.ts`). */
const IDS_PER_STATEMENT = 500;

/** The one `link` the restore clears when its target stays in the trash (#132). */
const isCoverPhoto = (reference: PurgeReference): boolean =>
  reference.entity === 'property' && reference.column === 'cover_photo_id';

/** A member's columns the restore reads: its references and its unique index columns. */
type MemberValues = Readonly<Record<string, unknown>>;

/** A partial unique index of a synced table, by its columns. */
interface UniqueIndex {
  readonly columns: readonly SQLiteColumn[];
}

/** What the restore does with one member, decided before any write. */
type MemberPlan =
  | {
      readonly kind: 'restore';
      readonly entity: SyncedEntity;
      readonly id: EntityId;
      readonly clear: string[];
    }
  | {
      readonly kind: 'move';
      readonly entity: SyncedEntity;
      readonly id: EntityId;
      readonly to: EntityId;
    };

/**
 * Restores the trash group whose root is `root`, inside the caller's write transaction (see the
 * file comment).
 *
 * @throws {DatabaseError} `entity-not-found` if `root` is no group root (no such row, an active
 *   row, or a member of another group); `restore-blocked` (see its detail). Both before anything
 *   is written. `write-failed` for a driver error; the transaction rolls back.
 * @throws {EntityWriteRejectedError} (internal) `invalidId` before any statement if `root.id` is
 *   no string.
 * @throws {Error} before any statement if `root.entity` is no synced table.
 */
export function restoreGroup(writer: Writer, root: PurgeGroupRoot): RestoreOutcome {
  refuseNonStringId(root.entity, 'id', root.id);
  tableOf(root.entity);
  const group = readGroup(writer, root);
  const memberKeys = new Set(
    [...group.members].flatMap(([entity, ids]) => ids.map((id) => `${entity}:${id}`)),
  );
  const plans: MemberPlan[] = [];
  const clearedAssignments: ClearedAssignment[] = [];
  for (const entity of PURGE_TABLE_ORDER) {
    for (const [id, values] of readMemberValues(writer, group, entity)) {
      const decided = planMember(writer, group, memberKeys, entity, id, values);
      plans.push(decided.plan);
      clearedAssignments.push(...decided.cleared);
      if (decided.plan.kind === 'restore') refuseUniqueConflict(writer, group, entity, id, values);
    }
  }
  for (const plan of plans) {
    if (plan.kind === 'move') moveToTrashGroup(writer, plan.entity, plan.id, group.marker, plan.to);
  }
  for (const plan of plans) {
    if (plan.kind === 'restore') restoreRow(writer, plan.entity, plan.id, group.marker, plan.clear);
  }
  const restoredRows = plans.filter((plan) => plan.kind === 'restore').length;
  return {
    restoredRows,
    movedLinkRows: plans.length - restoredRows,
    clearedAssignments: clearedAssignments.sort(compareCleared),
  };
}

/** A member's parent reference that points to a row trashed outside the group. */
interface OutsideParent {
  readonly column: string;
  readonly target: PurgeGroupRoot;
  /** The target's group root, or null if its group has none. */
  readonly targetRoot: PurgeGroupRoot | null;
}

/** The plan for one member and the assignments it clears. */
function planMember(
  writer: Writer,
  group: PurgeGroup,
  memberKeys: ReadonlySet<string>,
  entity: SyncedEntity,
  id: EntityId,
  values: MemberValues,
): { plan: MemberPlan; cleared: ClearedAssignment[] } {
  const outsideParents: OutsideParent[] = [];
  const clear: string[] = [];
  const cleared: ClearedAssignment[] = [];
  for (const reference of PURGE_REFERENCES) {
    if (reference.entity !== entity) continue;
    const targetId = values[reference.column];
    if (typeof targetId !== 'string' || memberKeys.has(`${reference.target}:${targetId}`)) continue;
    const state = readTrashState(writer, reference.target, targetId);
    if (state === undefined || state.deletedAt === null) continue;
    const target = { entity: reference.target, id: targetId };
    const targetRoot =
      state.trashGroupId === null ? null : findGroupRoot(writer, state.trashGroupId);
    if (reference.kind === 'parent') {
      outsideParents.push({ column: reference.column, target, targetRoot });
    } else if (reference.kind === 'assignment') {
      clear.push(reference.column);
      cleared.push({ entity, id, column: reference.column, trashedIn: targetRoot ?? target });
    } else if (isCoverPhoto(reference)) {
      clear.push(reference.column);
    }
  }
  const [first] = outsideParents;
  if (first === undefined) return { plan: { kind: 'restore', entity, id, clear }, cleared };
  if (LINK_ROW_TABLES.has(entity) && outsideParents.length === 1 && first.targetRoot !== null) {
    return { plan: { kind: 'move', entity, id, to: first.targetRoot.id }, cleared: [] };
  }
  throw new DatabaseError({
    code: 'restore-blocked',
    entity: group.root.entity,
    id: group.root.id,
    reference: { entity, column: first.column },
    blockedBy: { state: 'trashed', ...(first.targetRoot ?? first.target) },
  });
}

/**
 * Throws `restore-blocked` if restoring the member `id` would break a partial unique index of
 * `entity`: an active row outside the group already holds its key. A key with a NULL value never
 * conflicts (SQLite treats NULLs as distinct). Two members with one key cannot both have been
 * active; if damaged data holds them, the index fails the `UPDATE` and the restore rolls back.
 */
function refuseUniqueConflict(
  writer: Writer,
  group: PurgeGroup,
  entity: SyncedEntity,
  id: EntityId,
  values: MemberValues,
): void {
  const view = tableOf(entity);
  for (const index of uniqueIndexesOf(entity)) {
    const keys = index.columns.map((column) => [column, values[column.name]] as const);
    if (keys.some(([, value]) => value === null || value === undefined)) continue;
    const [active] = writer.run(entity, (db) =>
      db
        .select({ id: view.id })
        .from(view.table)
        .where(
          and(
            isNull(view.deletedAt),
            ne(view.id, id),
            ...keys.map(([column, value]) => eq(column, value)),
          ),
        )
        .orderBy(asc(view.id))
        .all(),
    );
    if (active === undefined) continue;
    throw new DatabaseError({
      code: 'restore-blocked',
      entity: group.root.entity,
      id: group.root.id,
      reference: null,
      blockedBy: { state: 'active', entity, id: active.id as EntityId },
    });
  }
}

/** The unique indexes of every synced table, from the Drizzle schema. Built once. */
const UNIQUE_INDEXES: ReadonlyMap<SyncedEntity, readonly UniqueIndex[]> = new Map(
  PURGE_TABLE_ORDER.map((entity) => {
    const indexes = getTableConfig(tableOf(entity).table)
      .indexes.filter((index) => index.config.unique)
      .map((index) => {
        const columns = index.config.columns.filter((column) => is(column, SQLiteColumn));
        // Unreachable today: every unique index lists plain columns (schema snapshot).
        if (columns.length !== index.config.columns.length) {
          throw new Error('a unique index lists an expression');
        }
        return { columns };
      });
    return [entity, indexes] as const;
  }),
);

function uniqueIndexesOf(entity: SyncedEntity): readonly UniqueIndex[] {
  return UNIQUE_INDEXES.get(entity) ?? [];
}

/**
 * The members of `entity` with the values of their reference columns and unique index columns, by
 * SQLite name, in `id` order.
 */
function readMemberValues(
  writer: Writer,
  group: PurgeGroup,
  entity: SyncedEntity,
): [EntityId, MemberValues][] {
  const ids = group.members.get(entity);
  if (ids === undefined) return [];
  const view = tableOf(entity);
  const names = new Set([
    ...PURGE_REFERENCES.filter((reference) => reference.entity === entity).map((r) => r.column),
    ...uniqueIndexesOf(entity).flatMap((index) => index.columns.map((column) => column.name)),
  ]);
  const selection = Object.fromEntries(
    [...names].map((name) => [name, view.byName.get(name)] as const),
  ) as Record<string, SQLiteColumn>;
  const result: [EntityId, MemberValues][] = [];
  for (let start = 0; start < ids.length; start += IDS_PER_STATEMENT) {
    const slice = ids.slice(start, start + IDS_PER_STATEMENT);
    const rows: readonly Record<string, unknown>[] = writer.run(entity, (db) =>
      db
        .select({ ...selection, __id: view.id })
        .from(view.table)
        .where(inArray(view.id, [...slice]))
        .orderBy(asc(view.id))
        .all(),
    );
    for (const row of rows) result.push([row['__id'] as EntityId, row]);
  }
  return result;
}

/** By table, then `id`, then column; by UTF-16 code units, no locale. */
function compareCleared(a: ClearedAssignment, b: ClearedAssignment): number {
  const keyA = [a.entity, a.id, a.column];
  const keyB = [b.entity, b.id, b.column];
  for (let index = 0; index < keyA.length; index += 1) {
    const left = keyA[index] ?? '';
    const right = keyB[index] ?? '';
    if (left !== right) return left < right ? -1 : 1;
  }
  return 0;
}
