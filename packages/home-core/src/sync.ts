/**
 * Sync-ready base fields for all entities (see ADR-0004).
 *
 * camelCase in TypeScript code, snake_case in SQLite (`updated_at` …) –
 * the Drizzle schema handles the mapping.
 */

/**
 * Unix epoch milliseconds in UTC, e.g. `1795107600000` for `2026-11-19T17:00:00.000Z`.
 * Stored as SQLite `INTEGER` (ADR-0007). Calendar dates without time are not timestamps –
 * they stay `YYYY-MM-DD` strings.
 */
export type Timestamp = number;

/**
 * Globally unique, time-sortable ID: UUID v7 (RFC 9562), stored as SQLite `TEXT` (ADR-0007).
 * Generated on the device, never by the database or the server.
 */
export type EntityId = string;

export interface SyncFields {
  id: EntityId;
  createdAt: Timestamp;
  updatedAt: Timestamp;
  /** Soft delete: set instead of deleting the row, so deletions can be synchronized. */
  deletedAt: Timestamp | null;
}

/** Clock as a dependency, so tests are deterministic. */
export interface Clock {
  now(): Date;
}

/**
 * ID generation as a dependency. Must return UUID v7 (ADR-0007); note that `expo-crypto`'s
 * `randomUUID` returns v4 and is therefore not suitable.
 */
export type IdGenerator = () => EntityId;

export interface SyncDeps {
  clock: Clock;
  newId: IdGenerator;
}

export const systemClock: Clock = { now: () => new Date() };

function stamp(clock: Clock): Timestamp {
  return clock.now().getTime();
}

export function createEntity<T extends object>(data: T, deps: SyncDeps): T & SyncFields {
  const now = stamp(deps.clock);
  return { ...data, id: deps.newId(), createdAt: now, updatedAt: now, deletedAt: null };
}

export function touch<T extends SyncFields>(entity: T, clock: Clock): T {
  return { ...entity, updatedAt: stamp(clock) };
}

export function softDelete<T extends SyncFields>(entity: T, clock: Clock): T {
  const now = stamp(clock);
  return { ...entity, updatedAt: now, deletedAt: now };
}

export function isDeleted(entity: Pick<SyncFields, 'deletedAt'>): boolean {
  return entity.deletedAt !== null;
}

/**
 * The stored values of `change_log.op` (spec → "`change_log` format"). Permanent: values are
 * only ever added, never renamed or removed, and a new one comes with a migration (ADR-0011,
 * point 10). `purge` marks a row removed for good after 30 days in the trash. Frozen, so no caller
 * can change the list the enum checks rely on.
 */
export const CHANGE_OPERATIONS = Object.freeze(['insert', 'update', 'delete', 'purge'] as const);

/** One of `CHANGE_OPERATIONS`. */
export type ChangeOperation = (typeof CHANGE_OPERATIONS)[number];

/**
 * The stored values of `change_log.entity`: the names of the tables whose rows carry
 * `SyncFields` and whose changes are logged (spec → "Data model", "`change_log` format"). Each
 * value is the table's SQLite name. Permanent like every enum value (ADR-0011, point 10); a new
 * synced table appends its name here in the PR that adds the table (a test compares the list with
 * `src/schema`). Frozen like `CHANGE_OPERATIONS`.
 */
export const SYNCED_ENTITIES = Object.freeze([
  'property',
  'floor',
  'room',
  'wall',
  'photo',
  'annotation',
  'measurement',
  'calibration',
  'photo_alignment',
  'material',
  'device',
  'document',
  'reminder',
  'contact',
  'event',
  'event_photo',
  'event_material',
  'event_document',
  'setting',
] as const);

/** One of `SYNCED_ENTITIES`. */
export type SyncedEntity = (typeof SYNCED_ENTITIES)[number];

/**
 * One row of the local change log (`change_log`, spec → "`change_log` format"), basis for the
 * later cloud sync (v1.1). Field for field the table, read through a check of every stored value.
 */
export interface ChangeLogEntry {
  /** Sequential and local only; never reused (`AUTOINCREMENT`). */
  readonly id: number;
  /** The table of the changed row. */
  readonly entity: SyncedEntity;
  readonly entityId: EntityId;
  readonly op: ChangeOperation;
  /**
   * For `update`: the SQLite column names of the changed fields, at least one; `null` for every
   * other `op`. Names only, never values.
   */
  readonly changedFields: readonly string[] | null;
  /** Equal to the row's `updated_at`. */
  readonly changedAt: Timestamp;
  /** The `device_id` of the device that made the change. */
  readonly deviceId: string;
  /** Always `null` in v1.0. */
  readonly syncedAt: Timestamp | null;
}
