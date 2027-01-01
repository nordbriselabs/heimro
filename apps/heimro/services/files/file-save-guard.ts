/**
 * The open-save guard (ADR-0035 §1 "No restore while a save is open", #34 AC 3): one in-memory
 * state that knows the open file saves, the steps of ended saves that still run, and whether a
 * restore runs. It keeps a restore away from a save, so no save writes into a `data/` that a
 * restore swaps, and no row names a file of a swapped `data/`.
 *
 * - It is neither the capture lock nor the data lock: nothing waits on it and nothing is queued
 *   behind it. It only makes a save or a restore refuse to start, and adds nothing to the lock
 *   order (data lock, then capture lock).
 * - Both sides check and set in one synchronous call, with no `await` in between: `openSave`
 *   before step 1 of a save's first attempt, `startRestore` before the restore takes the data lock
 *   for R0. A save and a restore started in the same tick: exactly one of them proceeds.
 * - A save is open from `openSave` until `end` (its row was created, or it was discarded or lost).
 *   A step that runs when the save ends finishes; until it has settled, `startRestore` refuses
 *   with `save-step-running`, and the restore waits with `whenEndedStepsSettled`.
 *
 * The restore side (`startRestore`, `finishRestore` and the refusal `photo-save-open`) is
 * `services/backup/restore-start.ts`; its texts are in `restore-start-message.ts`.
 *
 * Built like the capture lock: the state lives in a `globalThis` slot, because Fast Refresh
 * re-imports modules and would reset a module variable while a save is open.
 */

/**
 * `runStep` was called on a save that had already ended, and the step did not run. `message`
 * holds no path.
 */
export class FileSaveEndedError extends Error {
  override readonly name = 'FileSaveEndedError';
  readonly code = 'fileSaveEnded';

  constructor() {
    super('the file save has ended');
  }
}

/** One open save, from `openSave` until `end`. */
export interface OpenFileSave {
  /** True until `end` was called. */
  readonly isOpen: boolean;
  /**
   * Runs one bounded step of the save (a write, a sync, a create). The guard counts it as running
   * until it settles, also when the save ends meanwhile. The step's outcome reaches the caller
   * unchanged.
   *
   * @throws {FileSaveEndedError} as a rejection, without calling `step`, if the save has ended.
   */
  runStep<T>(step: () => Promise<T>): Promise<T>;
  /**
   * Ends the save: its row was created, or it was discarded or its screen lost (ADR-0035 "When an
   * open save ends"). Idempotent. The guard is released once every running step has settled.
   */
  end(): void;
}

/** Why a restore may not start now. */
export type RestoreRefusal = 'save-open' | 'save-step-running' | 'restore-running';

/** The outcome of `startRestore`. */
export type RestoreStart =
  { readonly started: true } | { readonly started: false; readonly reason: RestoreRefusal };

/** The guard between file saves and a restore. */
export interface FileSaveGuard {
  /**
   * Registers a new open save, or returns null and registers nothing if a restore runs. Check and
   * set in one synchronous step.
   */
  openSave(): OpenFileSave | null;
  /**
   * Keeps a restore away as an open save does, for a photo that is on its way or waits for "Speichern":
   * it lives only in the memory of its screen, which a restore builds anew (#516). Writes nothing and
   * keeps no save away.
   *
   * @returns lets the restore start again; calling it twice does nothing more.
   */
  holdUnsavedPhoto(): () => void;
  /**
   * Marks a restore as running, or refuses: `save-open` while a save or unsaved photo is open, `save-step-running`
   * while a step of an ended save still runs (wait with `whenEndedStepsSettled`, then ask again),
   * `restore-running` while another restore runs. Check and set in one synchronous step.
   */
  startRestore(): RestoreStart;
  /** Clears the restore mark; call it in a `finally` on every exit that does not end the app. */
  finishRestore(): void;
  /** Whether a restore is marked as running. */
  isRestoreRunning(): boolean;
  /** Resolves once no step of an ended save runs any more; at once if none does. */
  whenEndedStepsSettled(): Promise<void>;
}

/** The state of one save inside the guard. */
interface SaveState {
  open: boolean;
  running: number;
}

/** A new guard: no save open, no restore running. */
export function createFileSaveGuard(): FileSaveGuard {
  let restoreRunning = false;
  const saves = new Set<SaveState>();
  const unsavedPhotos = new Set<symbol>();
  let waiters: (() => void)[] = [];

  const hasEndedStepRunning = (): boolean => [...saves].some((save) => !save.open);
  const releaseIfSettled = (save: SaveState): void => {
    if (save.open || save.running > 0) return;
    saves.delete(save);
    if (hasEndedStepRunning()) return;
    const settled = waiters;
    waiters = [];
    for (const resolve of settled) resolve();
  };

  return {
    openSave(): OpenFileSave | null {
      if (restoreRunning) return null;
      const state: SaveState = { open: true, running: 0 };
      saves.add(state);
      return {
        get isOpen() {
          return state.open;
        },
        runStep<T>(step: () => Promise<T>): Promise<T> {
          if (!state.open) return Promise.reject(new FileSaveEndedError());
          state.running += 1;
          let result: Promise<T>;
          try {
            result = step();
          } catch (error) {
            result = Promise.reject(error);
          }
          const settle = (): void => {
            state.running -= 1;
            releaseIfSettled(state);
          };
          return result.then(
            (value) => {
              settle();
              return value;
            },
            (error: unknown) => {
              settle();
              throw error;
            },
          );
        },
        end(): void {
          state.open = false;
          releaseIfSettled(state);
        },
      };
    },
    holdUnsavedPhoto(): () => void {
      const photo = Symbol('unsaved photo');
      unsavedPhotos.add(photo);
      return () => void unsavedPhotos.delete(photo);
    },
    startRestore(): RestoreStart {
      if (restoreRunning) return { started: false, reason: 'restore-running' };
      if (unsavedPhotos.size > 0 || [...saves].some((save) => save.open)) {
        return { started: false, reason: 'save-open' };
      }
      if (hasEndedStepRunning()) return { started: false, reason: 'save-step-running' };
      restoreRunning = true;
      return { started: true };
    },
    finishRestore(): void {
      restoreRunning = false;
    },
    isRestoreRunning: () => restoreRunning,
    whenEndedStepsSettled(): Promise<void> {
      if (!hasEndedStepRunning()) return Promise.resolve();
      return new Promise((resolve) => {
        waiters.push(resolve);
      });
    },
  };
}

/** The `globalThis` property of the slot. Named for the app, so no library can collide with it. */
const SLOT_PROPERTY = '__nordbriseHeimroFileSaveGuard';

declare global {
  /** The open-save guard of this JavaScript runtime; see `file-save-guard.ts`. */
  var __nordbriseHeimroFileSaveGuard: FileSaveGuard | undefined;
}

/** Where the slot lives: `globalThis` in the app, a plain object in tests. */
export type FileSaveGuardScope = Partial<Pick<typeof globalThis, typeof SLOT_PROPERTY>>;

/** The one open-save guard of this runtime, created on first use. */
export function appFileSaveGuard(scope: FileSaveGuardScope = globalThis): FileSaveGuard {
  const held = scope[SLOT_PROPERTY];
  if (held !== undefined) return held;
  const guard = createFileSaveGuard();
  scope[SLOT_PROPERTY] = guard;
  return guard;
}
