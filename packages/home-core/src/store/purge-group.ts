/**
 * Deleting one trash group for good (ADR-0026, points 2 and 3; #337). A group is anchored by the
 * marker `trash_group_id` (point 1), never by `deleted_at`. The purge deletes exactly the group's
 * members, clears the references to them that the rules allow, and refuses – with nothing
 * written – while a row outside the group still needs one of them.
 *
 * It deletes rows only. Deleting the members' stored files is a later step under the data lock
 * (point 4); the purge only returns their paths. Due groups, the automatic run, its clock guard
 * and "Papierkorb leeren" build on this function and are not part of it.
 *
 * The caller runs it only in normal mode, holding the app-wide data lock (ADR-0012 B1, R0), and
 * never while `restore.json` or `restore-rollback.json` exists (point 3): home-core has neither
 * the lock nor the files, so it cannot check that itself, as for the backup snapshot. That is why
 * it stays out of the public API (`src/index.ts`) until the trash code that holds the lock
 * calls it.
 */
import { and, asc, eq, getTableColumns, getTableName, inArray, isNotNull, sql } from 'drizzle-orm';
import { getTableConfig, type SQLiteColumn, type SQLiteTable } from 'drizzle-orm/sqlite-core';
import type { SQL } from 'drizzle-orm';
import { isFilePathColumnName } from '../backup/path-rule';
import { DatabaseError } from '../database/errors';
import { PURGE_REFERENCE_RULES, type PurgeReferenceKind } from '../schema/purge-references';
import { SYNCED_ENTITIES, type EntityId, type SyncedEntity } from '../sync';
import { clearReferences, purgeRow, refuseNonStringId } from './entity-writes';
import { SYNCED_TABLES } from './synced-tables';
import { asTimestamp } from './trash-groups';
import type { MigratedDatabase } from '../database/types';
import { writeTransaction, type SyncResult, type WriteContext, type Writer } from './transaction';

/** The root of the trash group to purge: its table and `id` (ADR-0026, point 1). */
export interface PurgeGroupRoot {
  readonly entity: SyncedEntity;
  readonly id: EntityId;
}

/**
 * The state of a group the user confirmed (#165): the root's `deleted_at` and how many members each
 * table holds, as `describeTrashGroup` read them for the confirmation. `TrashGroupSummary` is one.
 */
export interface ConfirmedGroupState {
  /** The root's `deleted_at` as a safe integer, or null where the summary showed no date. */
  readonly deletedAt: number | null;
  /** Members per table, the root included; a table left out holds none. */
  readonly counts: Readonly<Partial<Record<SyncedEntity, number>>>;
}

/** What `purgeGroup` did. Counts and paths only, no IDs. */
export interface PurgeGroupOutcome {
  /**
   * The values of the file path columns (`file_path`, `*_file_path`) of the deleted rows, as
   * stored, each once, sorted. Candidates for the file step of ADR-0026 point 4, which deletes a
   * path only if no remaining row names it and it passes `isStoredFilePath`: a path here may still
   * be shared, or break the path rule. Never logged.
   */
  readonly filePaths: readonly string[];
  /** How many rows were deleted for good, each with its `purge` entry. */
  readonly purgedRows: number;
  /** How many rows outside the group had references cleared, each with one `update` entry. */
  readonly clearedRows: number;
}

/**
 * The order in which members are deleted: leaves first (ADR-0026, point 3). With deferred foreign
 * keys the order is not needed for correctness, but it keeps the `purge` entries in a fixed,
 * readable order. `purge-group.test.ts` checks that it lists every synced table once.
 */
export const PURGE_TABLE_ORDER: readonly SyncedEntity[] = Object.freeze([
  'event_photo',
  'event_material',
  'event_document',
  'measurement',
  'annotation',
  'calibration',
  'photo_alignment',
  'reminder',
  'event',
  'document',
  'device',
  'material',
  'photo',
  'wall',
  'room',
  'floor',
  'contact',
  'property',
  'setting',
] satisfies SyncedEntity[]);

/**
 * Deletes the trash group whose root is `root` for good, in one write transaction (ADR-0026,
 * point 3):
 *
 * 0. `PRAGMA defer_foreign_keys = ON`, so SQLite checks foreign keys at `COMMIT` only; this
 *    resolves the cover photo cycle and `source_annotation_id` chains inside the group.
 * 1. Read the members and check every reference into them from a row outside the group
 *    (`PURGE_REFERENCE_RULES`, point 2). A `parent` reference, or an `assignment` from an active
 *    row, ends the purge with `purge-blocked`; nothing is written.
 * 2. Read the members' stored file paths.
 * 3. Clear the other references (`assignment` from a trashed row, every `link`) with
 *    `clearReferences`: NULL, `updated_at` = `writer.now`, one `update` entry per row.
 * 4. Delete the members leaves first (`PURGE_TABLE_ORDER`) with `purgeRow`, each `DELETE` bound to
 *    a member's `id` and the member condition, each with a `purge` entry. A `DELETE` that removes
 *    no row rolls the whole group back.
 * 5. `COMMIT`. A foreign key that still fails here rolls the whole group back (`write-failed` at
 *    step `commit`); the check of step 1 makes that a backstop.
 *
 * The group: if `root` is a trashed row whose `trash_group_id` is its own `id`, and that `id` is
 * stored in no other table, its members are the trashed rows of every synced table with that
 * marker. A trashed row without a marker, or whose marker names no such root, is a group of its
 * own (robust reading, point 1); a `setting` row always is one in practice.
 *
 * With `confirmed` (#165), step 1 also checks, inside the transaction and before anything is
 * written, that the group is still the one the user confirmed: the root's `deleted_at` and the
 * members per table equal `confirmed`. A group restored and trashed again since, or one whose
 * cascade grew or shrank, ends the purge with `entity-not-found`; nothing is written.
 *
 * Any error but `rollback-failed`, and `write-failed` at step `commit` (whose outcome is
 * uncertain), leaves the group and every other row as they were.
 *
 * @throws {DatabaseError} `purge-blocked` (see its detail) with nothing written.
 *   `entity-not-found` if `root` is no group root: no such row, an active row, or a member of
 *   another group; or if the group differs from `confirmed`. Nothing is written and the app
 *   reloads the trash. `write-failed` or `rollback-failed` from the transaction.
 * @throws {EntityWriteRejectedError} (internal) `invalidId` before any statement if `root.id` is
 *   no string.
 * @throws {Error} before any statement if `root.entity` is no synced table.
 */
export function purgeGroup(
  context: WriteContext,
  root: PurgeGroupRoot,
  confirmed?: ConfirmedGroupState,
): PurgeGroupOutcome {
  refuseNonStringId(root.entity, 'id', root.id);
  // Called for its check only: a table off the allow-list throws before the transaction begins.
  tableOf(root.entity);
  return writeTransaction(context, (writer) => {
    deferForeignKeys(writer);
    const group = readGroup(writer, root);
    if (confirmed !== undefined) requireConfirmedState(writer, group, confirmed);
    const clears = planClears(writer, group);
    const filePaths = readFilePaths(writer, group);
    for (const clear of clears) clearReferences(writer, clear.entity, clear.id, clear.columns);
    const purgedRows = deleteMembers(writer, group);
    return { filePaths, purgedRows, clearedRows: clears.length };
  });
}

/**
 * A synced table with the sync columns the purge reads and every column by SQLite name. The
 * restore (`./trash-restore.ts`) and the cascade (`./trash-cascade.ts`) read through it too, so
 * every trash path finds a group the same way.
 */
export interface TableView {
  readonly table: SQLiteTable;
  readonly id: SQLiteColumn;
  readonly deletedAt: SQLiteColumn;
  readonly trashGroupId: SQLiteColumn;
  readonly byName: ReadonlyMap<string, SQLiteColumn>;
}

function buildTableView(entity: SyncedEntity): TableView {
  const table: SQLiteTable = SYNCED_TABLES[entity];
  const columns: Record<string, SQLiteColumn> = getTableColumns(table);
  const byName = new Map(Object.values(columns).map((column) => [column.name, column]));
  return {
    table,
    id: requiredColumn(byName, 'id'),
    deletedAt: requiredColumn(byName, 'deleted_at'),
    trashGroupId: requiredColumn(byName, 'trash_group_id'),
    byName,
  };
}

function requiredColumn(byName: ReadonlyMap<string, SQLiteColumn>, name: string): SQLiteColumn {
  const column = byName.get(name);
  // Unreachable: every synced table has these columns (schema tests).
  if (column === undefined) throw new Error('a synced table lacks a sync column');
  return column;
}

/** Built once: the schema does not change while the app runs. */
const TABLE_VIEWS: ReadonlyMap<SyncedEntity, TableView> = new Map(
  SYNCED_ENTITIES.map((entity) => [entity, buildTableView(entity)]),
);

/** The view of `entity`, checked at runtime so an untyped caller cannot name another table. */
export function tableOf(entity: SyncedEntity): TableView {
  const view = Object.hasOwn(SYNCED_TABLES, entity) ? TABLE_VIEWS.get(entity) : undefined;
  // Never names the value: it did not come from the allow-list.
  if (view === undefined) throw new Error('a purge named a table that is no synced entity');
  return view;
}

/** One rule of `PURGE_REFERENCE_RULES` with the table its column points to. */
export interface PurgeReference {
  /** The table of the referencing row. */
  readonly entity: SyncedEntity;
  /** The referencing column, by SQLite name. */
  readonly column: string;
  readonly kind: PurgeReferenceKind;
  /** The table the column references. */
  readonly target: SyncedEntity;
}

const isSyncedEntity = (name: string): name is SyncedEntity =>
  (SYNCED_ENTITIES as readonly string[]).includes(name);

/**
 * The table each foreign key column references, from the Drizzle schema: `table.column` →
 * referenced table.
 */
function referencedTables(): ReadonlyMap<string, SyncedEntity> {
  const targets = new Map<string, SyncedEntity>();
  for (const entity of SYNCED_ENTITIES) {
    for (const foreignKey of getTableConfig(SYNCED_TABLES[entity]).foreignKeys) {
      const { columns, foreignTable } = foreignKey.reference();
      const target = getTableName(foreignTable);
      if (!isSyncedEntity(target)) continue;
      for (const column of columns) targets.set(`${entity}.${column.name}`, target);
    }
  }
  return targets;
}

/**
 * Every rule with its referenced table. Built once; a rule whose column holds no foreign key in
 * the Drizzle schema stops the module from loading, since the purge could not check it.
 */
export const PURGE_REFERENCES: readonly PurgeReference[] = (() => {
  const targets = referencedTables();
  return PURGE_REFERENCE_RULES.map((rule) => {
    const target = targets.get(`${rule.table}.${rule.column}`);
    if (target === undefined || !isSyncedEntity(rule.table)) {
      throw new Error('a purge reference rule names no foreign key between synced tables');
    }
    return { entity: rule.table, column: rule.column, kind: rule.kind, target };
  });
})();

/** The group being purged (or restored), as read in step 1. */
export interface PurgeGroup {
  readonly root: PurgeGroupRoot;
  /** The members' `trash_group_id` as read: the root's `id`, or for a group of its own any value. */
  readonly marker: string | null;
  /** True for a group of its own: the root row is its only member. */
  readonly rootOnly: boolean;
  /** The members' IDs by table, sorted; only tables with members. */
  readonly members: ReadonlyMap<SyncedEntity, readonly EntityId[]>;
}

/** `PRAGMA defer_foreign_keys = ON`, the first statement; SQLite resets it at COMMIT or ROLLBACK. */
function deferForeignKeys(writer: Writer): void {
  writer.run(null, (db) => db.run(sql`PRAGMA defer_foreign_keys = ON`));
}

/** A trashed row's own sync state, as the group rules read it. */
export interface TrashState {
  readonly deletedAt: number | null;
  readonly trashGroupId: string | null;
}

/**
 * What the group reads need: a `Writer` inside a transaction, or a reader that runs each select
 * through `readRows` outside one (`./trash-group-summary.ts`).
 */
export interface GroupReader {
  run<R>(entity: SyncedEntity, statement: (db: MigratedDatabase) => SyncResult<R>): SyncResult<R>;
}

/** The sync state of the row `id` of `entity`, or undefined if there is none. */
export function readTrashState(
  writer: GroupReader,
  entity: SyncedEntity,
  id: string,
): TrashState | undefined {
  const view = tableOf(entity);
  const [row] = writer.run(entity, (db) =>
    db
      .select({ deletedAt: view.deletedAt, trashGroupId: view.trashGroupId })
      .from(view.table)
      .where(eq(view.id, id))
      .all(),
  );
  return row as TrashState | undefined;
}

/**
 * The root of group `marker` (ADR-0026, point 1): the one row in all synced tables whose `id` is
 * `marker`, if it is trashed and carries `marker` itself. Null if there is no such row, it is
 * active or carries another marker, or the `id` is stored in more than one table.
 */
export function findGroupRoot(writer: GroupReader, marker: string): PurgeGroupRoot | null {
  const found = SYNCED_ENTITIES.flatMap((entity) => {
    const state = readTrashState(writer, entity, marker);
    return state === undefined ? [] : [{ entity, state }];
  });
  const [only] = found;
  if (found.length !== 1 || only === undefined) return null;
  if (only.state.deletedAt === null || only.state.trashGroupId !== marker) return null;
  return { entity: only.entity, id: marker };
}

/** `entity-not-found` for a `root` that names no group root. */
function notAGroupRoot(root: PurgeGroupRoot): DatabaseError {
  return new DatabaseError({ code: 'entity-not-found', entity: root.entity, id: root.id });
}

/**
 * Step 1, first half: which group `root` is the root of, and its members. The restore reads its
 * group the same way (ADR-0026, point 6: "the same anchor").
 *
 * @throws {DatabaseError} `entity-not-found` if `root` is no group root.
 */
export function readGroup(writer: GroupReader, root: PurgeGroupRoot): PurgeGroup {
  const state = readTrashState(writer, root.entity, root.id);
  if (state === undefined || state.deletedAt === null) throw notAGroupRoot(root);
  const marker = state.trashGroupId;
  const markerRoot = marker === null ? null : findGroupRoot(writer, marker);
  if (markerRoot !== null && (markerRoot.entity !== root.entity || markerRoot.id !== root.id)) {
    throw notAGroupRoot(root);
  }
  const partial = { root, marker, rootOnly: markerRoot === null };
  return { ...partial, members: readMembers(writer, partial) };
}

/**
 * Step 1 with `confirmed`: the root's `deleted_at` (read as `describeTrashGroup` reads it) and the
 * members per table equal what the user confirmed.
 *
 * @throws {DatabaseError} `entity-not-found` if they differ.
 */
function requireConfirmedState(
  writer: GroupReader,
  group: PurgeGroup,
  confirmed: ConfirmedGroupState,
): void {
  const state = readTrashState(writer, group.root.entity, group.root.id);
  const sameCounts = SYNCED_ENTITIES.every(
    (entity) => (group.members.get(entity)?.length ?? 0) === (confirmed.counts[entity] ?? 0),
  );
  if (asTimestamp(state?.deletedAt) !== confirmed.deletedAt || !sameCounts) {
    throw notAGroupRoot(group.root);
  }
}

/**
 * The member condition of `entity` (ADR-0026, point 1): trashed and carrying the group's marker,
 * and for a group of its own the root row only. Undefined if no row of `entity` can be a member.
 */
function memberCondition(
  entity: SyncedEntity,
  group: Omit<PurgeGroup, 'members'>,
): SQL | undefined {
  const view = tableOf(entity);
  const trashedWithMarker = and(
    isNotNull(view.deletedAt),
    sql`${view.trashGroupId} IS ${group.marker}`,
  );
  if (!group.rootOnly) return trashedWithMarker;
  if (entity !== group.root.entity) return undefined;
  return and(eq(view.id, group.root.id), trashedWithMarker);
}

function readMembers(
  writer: GroupReader,
  group: Omit<PurgeGroup, 'members'>,
): ReadonlyMap<SyncedEntity, readonly EntityId[]> {
  const members = new Map<SyncedEntity, readonly EntityId[]>();
  for (const entity of PURGE_TABLE_ORDER) {
    const condition = memberCondition(entity, group);
    if (condition === undefined) continue;
    const view = tableOf(entity);
    const rows = writer.run(entity, (db) =>
      db.select({ id: view.id }).from(view.table).where(condition).orderBy(asc(view.id)).all(),
    );
    if (rows.length > 0)
      members.set(
        entity,
        rows.map((row) => row.id as EntityId),
      );
  }
  return members;
}

/** One row outside the group whose references to members are cleared in step 3. */
interface PlannedClear {
  readonly entity: SyncedEntity;
  readonly id: EntityId;
  /** SQLite names, in the order of `PURGE_REFERENCE_RULES`. */
  readonly columns: string[];
}

/** A row outside the group that references a member through one rule. */
interface OutsideRow {
  readonly id: EntityId;
  readonly deletedAt: number | null;
  readonly trashGroupId: string | null;
}

/**
 * Step 1, second half: every reference from a row outside the group into it, judged by its rule.
 * Throws `purge-blocked` at the first one that blocks; otherwise returns the rows to clear.
 */
function planClears(writer: Writer, group: PurgeGroup): PlannedClear[] {
  const memberKeys = new Set(
    [...group.members].flatMap(([entity, ids]) => ids.map((id) => `${entity}:${id}`)),
  );
  const clears = new Map<string, PlannedClear>();
  for (const reference of PURGE_REFERENCES) {
    if (!group.members.has(reference.target)) continue;
    for (const row of readReferencingRows(writer, group, reference)) {
      const key = `${reference.entity}:${row.id}`;
      if (memberKeys.has(key)) continue;
      if (blocks(reference.kind, row)) throw blocked(writer, group, reference, row);
      const planned = clears.get(key) ?? { entity: reference.entity, id: row.id, columns: [] };
      planned.columns.push(reference.column);
      clears.set(key, planned);
    }
  }
  return [...clears.values()];
}

/**
 * Whether an outside row blocks the purge (ADR-0026, point 2): a `parent` reference always, an
 * `assignment` from an active row; a `link`, or an `assignment` from a trashed row, is cleared.
 */
function blocks(kind: PurgeReferenceKind, row: OutsideRow): boolean {
  if (kind === 'parent') return true;
  return kind === 'assignment' && row.deletedAt === null;
}

/** The rows of `reference.entity` whose `reference.column` names a member of the group. */
function readReferencingRows(
  writer: Writer,
  group: PurgeGroup,
  reference: PurgeReference,
): OutsideRow[] {
  const view = tableOf(reference.entity);
  const target = tableOf(reference.target);
  const condition = memberCondition(reference.target, group);
  const column = view.byName.get(reference.column);
  // Unreachable: `PURGE_REFERENCES` holds only columns of the Drizzle schema, and a target with
  // members has a condition.
  if (column === undefined || condition === undefined) {
    throw new Error('a purge reference names no column');
  }
  const rows = writer.run(reference.entity, (db) =>
    db
      .select({ id: view.id, deletedAt: view.deletedAt, trashGroupId: view.trashGroupId })
      .from(view.table)
      .where(inArray(column, db.select({ id: target.id }).from(target.table).where(condition)))
      .orderBy(asc(view.id))
      .all(),
  );
  return rows as OutsideRow[];
}

/** The `purge-blocked` error for the outside `row` that blocks through `reference`. */
function blocked(
  writer: Writer,
  group: PurgeGroup,
  reference: PurgeReference,
  row: OutsideRow,
): DatabaseError {
  const ownRoot = { entity: reference.entity, id: row.id };
  const blockedBy =
    row.deletedAt === null
      ? { state: 'active' as const, ...ownRoot }
      : {
          state: 'trashed' as const,
          ...((row.trashGroupId === null ? null : findGroupRoot(writer, row.trashGroupId)) ??
            ownRoot),
        };
  return new DatabaseError({
    code: 'purge-blocked',
    entity: group.root.entity,
    id: group.root.id,
    reference: { entity: reference.entity, column: reference.column },
    blockedBy,
  });
}

/**
 * Step 2: the values of the members' file path columns, found by the naming rule of ADR-0012 §1
 * in each member table's own columns, each once and sorted. NULL and non-text values name no file.
 */
function readFilePaths(writer: Writer, group: PurgeGroup): string[] {
  const paths = new Set<string>();
  for (const entity of group.members.keys()) {
    const view = tableOf(entity);
    const condition = memberCondition(entity, group);
    const fileColumns = [...view.byName.values()].filter((column) =>
      isFilePathColumnName(column.name),
    );
    if (condition === undefined || fileColumns.length === 0) continue;
    const selection = Object.fromEntries(fileColumns.map((column) => [column.name, column]));
    const rows: readonly Record<string, unknown>[] = writer.run(entity, (db) =>
      db.select(selection).from(view.table).where(condition).all(),
    );
    for (const value of rows.flatMap((row) => Object.values(row))) {
      if (typeof value === 'string') paths.add(value);
    }
  }
  return [...paths].sort();
}

/** Step 4: deletes every member, leaves first; returns how many. */
function deleteMembers(writer: Writer, group: PurgeGroup): number {
  let purged = 0;
  for (const entity of PURGE_TABLE_ORDER) {
    for (const id of group.members.get(entity) ?? []) {
      purgeRow(writer, entity, id, group.marker);
      purged += 1;
    }
  }
  return purged;
}
