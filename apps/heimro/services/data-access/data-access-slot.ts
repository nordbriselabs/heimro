/**
 * The one data access of this JavaScript runtime, and the way to renew it once another start holds
 * the database (after the repair of an interrupted restore, #304, or a restore while the app runs,
 * #287).
 *
 * Observer: `renewDataAccess` replaces the held data access and notifies the subscribed root
 * layout, which hands the new one to every screen (`data-access-context.tsx`). The slot lives in
 * `globalThis`, like the database's own (`live-database-slot.ts`): Fast Refresh re-runs modules and
 * would reset a module variable, and a renewed data access must not fall back to the one of the
 * start.
 */
import type { MigratedDatabase } from '@nordbrise/home-core';

import type { DatabaseStatus } from '../database/start-database';
import type { DataAccess } from './data-access';

/** A data access with the start it was built from. */
interface HeldDataAccess {
  readonly status: DatabaseStatus;
  readonly access: DataAccess;
}

/** The data access of one runtime. */
interface DataAccessSlot {
  held: HeldDataAccess | null;
  readonly listeners: Set<() => void>;
}

/** The `globalThis` property of the slot. Named for the app, so no library can collide with it. */
const SLOT_PROPERTY = '__nordbriseHeimroDataAccess';

declare global {
  /** The data access of this JavaScript runtime; see `data-access-slot.ts`. */
  var __nordbriseHeimroDataAccess: DataAccessSlot | undefined;
}

/** Where the slot lives: `globalThis` in the app, a plain object in tests. */
export type DataAccessScope = Partial<Pick<typeof globalThis, typeof SLOT_PROPERTY>>;

/** The slot of this runtime, created on first use. */
function dataAccessSlot(scope: DataAccessScope): DataAccessSlot {
  const slot = scope[SLOT_PROPERTY] ?? { held: null, listeners: new Set() };
  scope[SLOT_PROPERTY] = slot;
  return slot;
}

/** The held data access: the same object until a renewal; null before the first. */
export function heldDataAccess(scope: DataAccessScope = globalThis): DataAccess | null {
  return dataAccessSlot(scope).held?.access ?? null;
}

/**
 * Whether `access` is the held data access and was built over `database`. False for a data access
 * that was renewed since, and for any database but its own. So an operation on rows read through
 * `access` knows, once it has waited, whether `database` still is where they were read (#354).
 */
export function isDatabaseOfHeldAccess(
  access: DataAccess,
  database: MigratedDatabase,
  scope: DataAccessScope = globalThis,
): boolean {
  const { held } = dataAccessSlot(scope);
  return (
    held?.access === access && held.status.kind === 'ready' && held.status.database === database
  );
}

/**
 * Holds the data access that `build` makes for `status`, the start the database slot holds now, and
 * tells every subscriber. Returns the held one unchanged, without telling anyone, if it was built
 * from this very status: the connection is the same then, so no screen has to read again or lose
 * input. Every opened database gets a status object of its own (`start-database.ts`).
 */
export function renewDataAccess(
  status: DatabaseStatus,
  build: (status: DatabaseStatus) => DataAccess,
  scope: DataAccessScope = globalThis,
): DataAccess {
  const slot = dataAccessSlot(scope);
  if (slot.held?.status === status) return slot.held.access;
  const access = build(status);
  slot.held = { status, access };
  for (const listener of [...slot.listeners]) listener();
  return access;
}

/**
 * Calls `listener` after every renewal; it reads the new value with `heldDataAccess`.
 *
 * @returns the unsubscribe function.
 */
export function onDataAccessRenewed(
  listener: () => void,
  scope: DataAccessScope = globalThis,
): () => void {
  const { listeners } = dataAccessSlot(scope);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
