/**
 * The restart latch port (ADR-0046 §5): one boolean in the memory of the app's process. It survives
 * a JavaScript reload and ends with the process, so a new runtime can tell that a connection or a
 * native call of an earlier one may still be alive. Never stored, and no path or file is involved.
 * Services get it injected; the implementation is `loadRestoreLatch` of the local Expo module
 * `modules/stored-file-stat`.
 */
export interface RestoreLatch {
  /**
   * Takes the latch. True if it was free, false if it is already held in this process; nothing
   * changes then. A throw means "not known", never "free": the caller opens and changes nothing.
   */
  acquire(): boolean;
  /**
   * Releases the latch, whoever took it; releasing a free latch does nothing. After a throw it may
   * still be held.
   */
  release(): void;
}

/** Why a run did not take the latch; a fixed identifier, also for logs. */
export type LatchNotTaken =
  /** The native module could not be loaded. */
  | 'load-latch'
  /** Whether the latch is held is not known. */
  | 'take-latch'
  /** An earlier run or runtime of this process holds it: only a full restart helps. */
  | 'latch-held';

/**
 * Loads the latch and takes it. Returns it if the caller holds it now and may release it, else why
 * not. Never throws.
 */
export function takeRestoreLatch(load: () => RestoreLatch): RestoreLatch | LatchNotTaken {
  let latch: RestoreLatch;
  try {
    latch = load();
  } catch {
    return 'load-latch';
  }
  try {
    return latch.acquire() ? latch : 'latch-held';
  } catch {
    return 'take-latch';
  }
}
