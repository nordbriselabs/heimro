/**
 * The app-wide data lock (ADR-0012, B1 and R0): a backup or a restore holds it from its leftover
 * cleanup to its last step, and housekeeping, emptying the trash and deleting permanently take it
 * too, so they wait until the backup or restore has ended instead of changing the data under it.
 *
 * Two operations also block every write while they hold the lock, and `writesBlocked()` tells the
 * repositories of the data access (`services/data-access/`) to refuse:
 * - a restore (R0: "From here until R12 ends, every write is blocked");
 * - writing support data (§6: "every write stays blocked while it is written"): it copies
 *   `home.db` and `home.db-wal` as raw bytes, so a write in between would give it a torn copy.
 *
 * A backup and the other operations hold the lock without blocking writes: a backup reads a
 * `VACUUM INTO` copy, so writes during it are safe.
 *
 * The lock lives in a `globalThis` slot, like the database handle (`live-database-slot.ts`):
 * Fast Refresh re-imports modules and would reset a module variable while an operation still
 * holds the lock.
 */

/**
 * How an operation holds the lock. Required on every call, so each operation states whether it
 * blocks writes instead of inheriting a default.
 */
export interface ExclusiveOptions {
  /**
   * True for every operation that reads the data in a way a concurrent write would tear: a
   * restore (ADR-0012 R0–R12) and writing support data (§6, raw bytes of `home.db`). False for
   * operations a write cannot harm: a backup (it reads a `VACUUM INTO` copy), deleting support
   * data, housekeeping. Every write is refused from the moment the operation starts until it
   * settles; not while it still waits for the lock: the operation before it (a backup, say) may
   * not block writes.
   */
  readonly blocksWrites: boolean;
}

/** Runs one data operation at a time. */
export interface DataLock {
  /**
   * Runs `operation` once every operation started before it has settled, and holds the lock
   * until `operation` settles. Operations run in the order they asked. A failed operation
   * releases the lock too; its error reaches the caller unchanged.
   *
   * Not re-entrant: an operation that calls `runExclusive` (or `runDataOperation`) again waits
   * for itself and never ends. Inside an operation, call the steps directly; R8, the safety
   * backup within a restore, calls B2–B9, never `runDataOperation`. A held-flag cannot catch
   * this: a nested call and a second caller elsewhere look the same, and the second must wait.
   */
  runExclusive<T>(operation: () => Promise<T>, options: ExclusiveOptions): Promise<T>;
  /** Whether an operation holds the lock or waits for it, e.g. to tell the user it is busy. */
  isBusy(): boolean;
  /**
   * Whether the operation that holds the lock now blocks writes (`blocksWrites`: a restore or
   * writing support data). Read it right before a write, in the same synchronous step: the
   * repositories write synchronously, so no such operation can start between the check and the
   * write.
   */
  writesBlocked(): boolean;
}

/** The `globalThis` property of the slot. Named for the app, so no library can collide with it. */
const SLOT_PROPERTY = '__nordbriseWalloryDataLock';

declare global {
  /** The data lock of this JavaScript runtime; see `data-lock.ts`. */
  var __nordbriseWalloryDataLock: DataLock | undefined;
}

/** Where the slot lives: `globalThis` in the app, a plain object in tests. */
export type DataLockScope = Partial<Pick<typeof globalThis, typeof SLOT_PROPERTY>>;

/**
 * A new, free lock: a FIFO queue of operations. Each operation waits for the settling of the one
 * queued before it, so at most one runs at a time; so one flag is enough for `writesBlocked`.
 */
export function createDataLock(): DataLock {
  let queueTail: Promise<void> = Promise.resolve();
  let pending = 0;
  let blockingWrites = false;

  /** `operation`, wrapped so writes stay blocked from its start until it settles. */
  function blockingWritesDuring<T>(operation: () => Promise<T>): () => Promise<T> {
    return async () => {
      blockingWrites = true;
      try {
        return await operation();
      } finally {
        blockingWrites = false;
      }
    };
  }

  return {
    runExclusive<T>(operation: () => Promise<T>, options: ExclusiveOptions): Promise<T> {
      pending += 1;
      const run = options.blocksWrites ? blockingWritesDuring(operation) : operation;
      const result = queueTail.then(run);
      // The queue continues whether the operation succeeded or failed; the caller gets the
      // outcome through `result`, so this branch only keeps the order.
      queueTail = result.then(
        () => {
          pending -= 1;
        },
        () => {
          pending -= 1;
        },
      );
      return result;
    },
    isBusy: () => pending > 0,
    writesBlocked: () => blockingWrites,
  };
}

/** The one data lock of this runtime, created on first use. */
export function appDataLock(scope: DataLockScope = globalThis): DataLock {
  const held = scope[SLOT_PROPERTY];
  if (held !== undefined) return held;
  const lock = createDataLock();
  scope[SLOT_PROPERTY] = lock;
  return lock;
}
