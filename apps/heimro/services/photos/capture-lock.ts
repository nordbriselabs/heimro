/**
 * The app-wide capture lock (ADR-0027 §8 "Capture lock", ADR-0026 D3): while it is held, no other
 * capture phase runs, step 1a of the start cleanup run does not empty `<cache>/photo-pipeline/`,
 * and the orphan cleanup (#339) does not look at `data/files/`. So a capture's temporary files are
 * never deleted under it, and its stored file is never seen without its row.
 *
 * Rules for every holder (ADR-0027 §8):
 * - Hold it for bounded work only: the processing phase and the save phase of a capture, step 1a,
 *   the orphan cleanup. Never across user input or any other unbounded wait (a screen, a dialog, a
 *   permission prompt, the camera or picker UI, the app in the background).
 * - Lock order: whoever needs both locks takes the data lock (`data-lock.ts`) first, then this
 *   one. A capture never requests the data lock while it holds this one, so no deadlock can form.
 * - A caller that finds it held waits; it never fails because of it.
 *
 * Built like the data lock: a FIFO queue in a `globalThis` slot, because Fast Refresh re-imports
 * modules and would reset a module variable while a capture still holds the lock.
 */

/** Runs one capture phase or cleanup step at a time. */
export interface CaptureLock {
  /**
   * Runs `operation` once every operation started before it has settled, and holds the lock
   * until `operation` settles, in the order they asked. A failed operation releases the lock too
   * (like a `finally`); its error reaches the caller unchanged.
   *
   * Not re-entrant: an operation that calls `runExclusive` again waits for itself and never ends.
   */
  runExclusive<T>(operation: () => Promise<T>): Promise<T>;
  /** Whether an operation holds the lock or waits for it. */
  isBusy(): boolean;
}

/** The `globalThis` property of the slot. Named for the app, so no library can collide with it. */
const SLOT_PROPERTY = '__nordbriseWalloryCaptureLock';

declare global {
  /** The capture lock of this JavaScript runtime; see `capture-lock.ts`. */
  var __nordbriseWalloryCaptureLock: CaptureLock | undefined;
}

/** Where the slot lives: `globalThis` in the app, a plain object in tests. */
export type CaptureLockScope = Partial<Pick<typeof globalThis, typeof SLOT_PROPERTY>>;

/**
 * A new, free lock: a FIFO queue of operations. Each operation waits for the settling of the one
 * queued before it, so at most one runs at a time.
 */
export function createCaptureLock(): CaptureLock {
  let queueTail: Promise<void> = Promise.resolve();
  let pending = 0;
  const release = (): void => {
    pending -= 1;
  };

  return {
    runExclusive<T>(operation: () => Promise<T>): Promise<T> {
      pending += 1;
      const result = queueTail.then(operation);
      // The queue continues whether the operation succeeded or failed; the caller gets the
      // outcome through `result`, so this branch only keeps the order.
      queueTail = result.then(release, release);
      return result;
    },
    isBusy: () => pending > 0,
  };
}

/** The one capture lock of this runtime, created on first use. */
export function appCaptureLock(scope: CaptureLockScope = globalThis): CaptureLock {
  const held = scope[SLOT_PROPERTY];
  if (held !== undefined) return held;
  const lock = createCaptureLock();
  scope[SLOT_PROPERTY] = lock;
  return lock;
}
