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
