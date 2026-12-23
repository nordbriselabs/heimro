package expo.modules.storedfilestat

/**
 * The number of JavaScript runtimes this process has had (#351): in process memory, never stored.
 * [StoredFileStatModule] adds one when it is constructed. Expo constructs its modules once per
 * runtime, all of them before that runtime's JavaScript can reach any, so a runtime is counted
 * before it can open a database.
 *
 * An `object`, not part of the module, so a JavaScript reload keeps it and only the end of the
 * process ends it. Never reset it or count down in `OnDestroy`: an ended runtime is what it has to
 * remember. [count] is read and written only under the object's lock (`@Synchronized`).
 */
internal object JavaScriptRuntimeCount {
  private var count = 0

  /** Counts one more runtime. */
  @Synchronized
  fun add() {
    count += 1
  }

  /** The runtimes counted so far, the asking one included. */
  @Synchronized
  fun current(): Int = count
}
