/**
 * Whether a backup or a restore of this runtime hangs for good, for both of them (#366): the check of
 * a copy, or opening or closing a connection, never ends (`check-copy.ts`, `stuck-call.ts`). That
 * operation never settles and holds the data lock until the app is closed, so every later backup or
 * restore would wait forever, whichever of the two hangs.
 *
 * It lives in a `globalThis` slot, like the data lock it speaks of (`data-lock.ts`): Fast Refresh
 * re-imports modules and would reset a module variable while the lock stays held.
 */

/** A backup or restore that has not settled. */
interface OpenOperation {
  readonly onStuck: () => void;
}

/** The state of one runtime. */
interface StuckCheckSlot {
  isStuck: boolean;
  /**
   * Every operation that has not settled. More than one is open when the user left the screen during
   * one and started the next, which waits for the lock the first one holds.
   */
  readonly open: Set<OpenOperation>;
}

/** The `globalThis` property of the slot. Named for the app, so no library can collide with it. */
const SLOT_PROPERTY = '__nordbriseHeimroStuckCheck';

declare global {
  /** Whether a backup or restore of this JavaScript runtime hangs; see `stuck-check.ts`. */
  var __nordbriseHeimroStuckCheck: StuckCheckSlot | undefined;
}

/** Where the slot lives: `globalThis` in the app, a plain object in tests. */
export type StuckCheckScope = Partial<Pick<typeof globalThis, typeof SLOT_PROPERTY>>;

/** The slot of this runtime, created on first use. */
function slotOf(scope: StuckCheckScope): StuckCheckSlot {
  return (scope[SLOT_PROPERTY] ??= { isStuck: false, open: new Set() });
}

/** True once something hangs for good: no backup and no restore may start until the app was closed. */
export function checkIsStuck(scope: StuckCheckScope = globalThis): boolean {
  return slotOf(scope).isStuck;
}

/**
 * Something hangs for good: refuses every later backup and restore, and tells every open one once,
 * since none of them can end any more. An error of one does not keep the next from being told; it is
 * dropped, since the operation has no one left to report it to.
 */
export function markCheckStuck(scope: StuckCheckScope = globalThis): void {
  const slot = slotOf(scope);
  slot.isStuck = true;
  const open = [...slot.open];
  slot.open.clear();
  for (const { onStuck } of open) {
    try {
      onStuck();
    } catch {
      // Dropped, see above.
    }
  }
}

/**
 * A delete did not run: a backup or restore hangs and holds the data lock until the app is closed. Nothing
 * was erased, and nothing will be if the delete also asks `checkIsStuck` once it has the lock.
 */
export interface CheckStuck {
  readonly status: 'check-stuck';
}

const CHECK_STUCK: CheckStuck = Object.freeze({ status: 'check-stuck' });

/**
 * Runs `operation`, but ends as `check-stuck` if anything hangs for good, before it or while it waits: its
 * own end may never come then.
 */
export async function unlessStuck<T>(operation: () => Promise<T>): Promise<T | CheckStuck> {
  if (checkIsStuck()) return CHECK_STUCK;
  return new Promise((resolve, reject) => {
    toldIfStuck(() => resolve(CHECK_STUCK), operation).then(resolve, reject);
  });
}

/**
 * A copy for sharing was not made, or not in time: a backup or restore hangs and holds the data lock until
 * the app is closed. Trying again helps only then.
 */
export class CheckStuckError extends Error {
  override readonly name = 'CheckStuckError';
  readonly code = 'checkStuck';

  constructor() {
    super('a backup or restore hangs until the app is closed');
  }
}

/**
 * `unlessStuck` for an operation that resolves with what it made.
 *
 * @throws {CheckStuckError} if anything hangs for good, before `operation` or while it waits.
 * @throws whatever `operation` throws.
 */
export async function rejectIfStuck<T>(operation: () => Promise<T>): Promise<T> {
  if (checkIsStuck()) throw new CheckStuckError();
  return new Promise((resolve, reject) => {
    toldIfStuck(() => reject(new CheckStuckError()), operation).then(resolve, reject);
  });
}

/** Runs `operation`; until it settles, `onStuck` is called if anything hangs for good. */
export async function toldIfStuck<T>(
  onStuck: () => void,
  operation: () => Promise<T>,
  scope: StuckCheckScope = globalThis,
): Promise<T> {
  const { open } = slotOf(scope);
  const entry: OpenOperation = { onStuck };
  open.add(entry);
  try {
    return await operation();
  } finally {
    open.delete(entry);
  }
}
