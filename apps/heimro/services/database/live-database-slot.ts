/**
 * The one handle on `data/home.db` (ADR-0012, amendment 1 to ADR-0011 point 2). expo-sqlite
 * returns its cached connection for the same path, and closing then only lowers a count, so the
 * app opens the file once and never again while the handle is open. The handle lives in a
 * `globalThis` slot, not in a module variable: Fast Refresh re-imports modules and would reset a
 * module variable, while `globalThis` survives it.
 */
import type { StartedDatabase } from './start-database';

/** The `globalThis` property of the slot. Named for the app, so no library can collide with it. */
const SLOT_PROPERTY = '__nordbriseWalloryLiveDatabase';

declare global {
  /** The started database of this JavaScript runtime; see `live-database-slot.ts`. */
  var __nordbriseWalloryLiveDatabase: StartedDatabase | undefined;
}

/** Where the slot lives: `globalThis` in the app, a plain object in tests. */
export type SlotScope = Partial<Pick<typeof globalThis, typeof SLOT_PROPERTY>>;

/**
 * A second handle was about to be stored while one is held. A programming error: the start runs
 * once per runtime (`startDatabaseOnce`), the retry of safe mode (`retry-database-start.ts`)
 * closes and releases the held handle before it stores a new one, and a restore (#59) replaces
 * the handle through its own steps.
 */
export class SecondDatabaseHandleError extends Error {
  override readonly name = 'SecondDatabaseHandleError';
  readonly code = 'secondDatabaseHandle';

  constructor() {
    super('a database handle is already held; home.db must not be opened twice');
  }
}

/** The started database in the slot, or undefined before the first start. */
export function heldDatabase(scope: SlotScope = globalThis): StartedDatabase | undefined {
  return scope[SLOT_PROPERTY];
}

/**
 * Stores the started database.
 *
 * @throws {SecondDatabaseHandleError} if the slot already holds one; the held one stays.
 */
export function holdDatabase(started: StartedDatabase, scope: SlotScope = globalThis): void {
  if (scope[SLOT_PROPERTY] !== undefined) throw new SecondDatabaseHandleError();
  scope[SLOT_PROPERTY] = started;
}

/**
 * Empties the slot and returns what it held. Only for the retry of safe mode
 * (`retry-database-start.ts`), which calls it under the data lock after it closed the held
 * connection, for the close after a `rollback-failed` (`close-after-rollback-failed.ts`), and for
 * the lock after a restore that could not be finished (`hold-restore-recovery-failed.ts`), which
 * closes nothing and keeps the held connection named. All store what follows in the same
 * synchronous step.
 */
export function releaseDatabase(scope: SlotScope = globalThis): StartedDatabase | undefined {
  const held = scope[SLOT_PROPERTY];
  scope[SLOT_PROPERTY] = undefined;
  return held;
}

/**
 * Stores `started` instead of whatever the slot holds, in one assignment, so the slot is never
 * empty in between. Closes nothing: the caller checked that the replaced start names no open
 * connection, or keeps it named in `started`. Only for `startAndHold` (`retry-database-start.ts`),
 * R8 (`../backup/restore-safety-backup.ts`) and R10 (`close-before-swap.ts`) of a restore, and the
 * handover after it (`start-after-restore.ts`).
 */
export function replaceHeldDatabase(started: StartedDatabase, scope: SlotScope): void {
  scope[SLOT_PROPERTY] = started;
}

/**
 * Runs `start` once per runtime and keeps its result in the slot. Every later call, including
 * one from a module re-imported by Fast Refresh, returns the held result without calling
 * `start`, so `home.db` is never opened a second time. A failed start is held too: retrying it is
 * the safe mode's job (`retry-database-start.ts`), which releases the slot deliberately.
 */
export function startDatabaseOnce(
  start: () => StartedDatabase,
  scope: SlotScope = globalThis,
): StartedDatabase {
  const held = heldDatabase(scope);
  if (held !== undefined) return held;
  const started = start();
  holdDatabase(started, scope);
  return started;
}
