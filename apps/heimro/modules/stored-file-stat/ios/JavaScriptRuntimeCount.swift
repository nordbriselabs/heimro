import Foundation

/// The number of JavaScript runtimes this process has had (#351): in process memory, never stored.
/// `StoredFileStatModule` adds one in `OnCreate`. Expo creates its modules once per runtime, before
/// that runtime loads the app's JavaScript, so a runtime is counted before it can open a database.
///
/// The one instance is static, not part of the module, so a JavaScript reload keeps it and only the
/// end of the process ends it. Never reset it or count down in `OnDestroy`: an ended runtime is what
/// it has to remember. `@unchecked Sendable`: `count` is read and written only under `lock`.
internal final class JavaScriptRuntimeCount: @unchecked Sendable {
  static let shared = JavaScriptRuntimeCount()

  private let lock = NSLock()
  private var count = 0

  private init() {}

  /// Counts one more runtime.
  func add() {
    lock.lock()
    defer { lock.unlock() }
    count += 1
  }

  /// The runtimes counted so far, the asking one included.
  func current() -> Int {
    lock.lock()
    defer { lock.unlock() }
    return count
  }
}
