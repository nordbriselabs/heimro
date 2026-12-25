/**
 * Keeps every copy in `snapshots/` after the start repair finished a restore without existing data
 * (ADR-0057 §5). `data/` was missing, so those copies may be all that is left of it. If the app was
 * updated between the number and that start, the start migrates with a new copy, and the retention
 * would delete old ones (`pruneSnapshots`).
 *
 * From right before the repair renames `restore-staging/` to `data/`, having found neither `data/` nor
 * `data.previous/`, no database start of this runtime deletes a copy, up to and including the first one
 * that ends as `ready`. That covers "Erneut versuchen" after a failed migration too, which starts the
 * database without a repair. After it the retention applies as always.
 *
 * In a `globalThis` slot of its own, like the database handle (`live-database-slot.ts`): Fast Refresh
 * would reset a module variable, and a retry replaces what the database slot holds. Nothing is stored,
 * so the end of the app or a JavaScript reload ends it (ADR-0057, remaining risk 1).
 */

/** The `globalThis` property of the slot. Named for the app, so no library can collide with it. */
const SLOT_PROPERTY = '__nordbriseHeimroSnapshotKeeping';

declare global {
  /** True while no database start may delete a copy; see `snapshot-keeping.ts`. */
  var __nordbriseHeimroSnapshotKeeping: true | undefined;
}

/** Where the slot lives: `globalThis` in the app, a plain object in tests. */
export type SnapshotKeepingScope = Partial<Pick<typeof globalThis, typeof SLOT_PROPERTY>>;

/** From now on no database start deletes a copy, until `endSnapshotKeeping`. */
export function keepSnapshotsUntilReady(scope: SnapshotKeepingScope = globalThis): void {
  scope[SLOT_PROPERTY] = true;
}

/** Whether the retention must delete nothing. */
export function areSnapshotsKept(scope: SnapshotKeepingScope): boolean {
  return scope[SLOT_PROPERTY] === true;
}

/** A database start ended as `ready`: only `finishStart` (`start-database.ts`) calls it. */
export function endSnapshotKeeping(scope: SnapshotKeepingScope): void {
  scope[SLOT_PROPERTY] = undefined;
}
