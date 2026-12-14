// The native side of the `BackupExclusion` port on iOS (ADR-0039, sections 1 and 2): sets and reads
// `URLResourceValues.isExcludedFromBackup` (`NSURLIsExcludedFromBackupKey`) on a folder, as
// synchronous functions over plain absolute paths.
//
// - Each call builds a fresh `URL`: a `URL` caches resource values, so a read never reuses the
//   instance a set went through and always asks the file system.
// - No error holds the path: the only exception thrown is `BackupExclusionException`, whose reason
//   is fixed and carries only an identifier of the error's domain and code, with no cause and no
//   `localizedDescription`.
// - No "required reason" API (no `stat`, no timestamp key) and no network code.

import ExpoModulesCore
import Foundation

/// The only error this module throws. Its reason is fixed apart from the diagnostic – `Cocoa<code>`,
/// `Posix<code>` or `Unknown` – which `index.ts` reads from the `[diagnostic: …]` marker.
internal final class BackupExclusionException: GenericException<String>, @unchecked Sendable {
  override var code: String {
    "ERR_BACKUP_EXCLUSION"
  }

  override var reason: String {
    "backup exclusion failed [diagnostic: \(param)]"
  }
}

/// The diagnostic of an error that names neither domain nor code we report, and of a missing value.
private let unknownDiagnostic = "Unknown"

/// The local Expo module `BackupExclusion` (ADR-0039). Two synchronous functions, nothing else.
public final class BackupExclusionModule: Module {
  public func definition() -> ModuleDefinition {
    Name("BackupExclusion")

    Function("setExcludedFromBackup") { (path: String, excluded: Bool) throws in
      try guarded { try setExcluded(path, excluded) }
    }

    Function("isExcludedFromBackup") { (path: String) throws -> Bool in
      try guarded { try isExcluded(path) }
    }
  }
}

/// Runs `body` and lets only a `BackupExclusionException` out: any other error becomes one whose
/// diagnostic names only its domain and code, never its description, which could hold the path.
private func guarded<Result>(_ body: () throws -> Result) throws -> Result {
  do {
    return try body()
  } catch let error as BackupExclusionException {
    throw error
  } catch {
    throw BackupExclusionException(diagnostic(of: error))
  }
}

/// `Cocoa<code>` for `NSCocoaErrorDomain`, `Posix<code>` for `NSPOSIXErrorDomain`, else `Unknown`.
private func diagnostic(of error: Error) -> String {
  let nsError = error as NSError
  switch nsError.domain {
  case NSCocoaErrorDomain:
    return "Cocoa\(nsError.code)"
  case NSPOSIXErrorDomain:
    return "Posix\(nsError.code)"
  default:
    return unknownDiagnostic
  }
}

/// A path with NUL would be cut short by the file system APIs; `index.ts` refuses it first, this is
/// the second layer.
private func refuseNul(_ path: String) throws {
  if path.utf8.contains(0) {
    throw BackupExclusionException(unknownDiagnostic)
  }
}

/// A fresh URL of the folder at `path`, so no cached resource value is ever read.
private func folderURL(_ path: String) -> URL {
  URL(fileURLWithPath: path, isDirectory: true)
}

/// Sets `isExcludedFromBackup` on the entry at `path`. Throws if there is no entry or it fails.
private func setExcluded(_ path: String, _ excluded: Bool) throws {
  try refuseNul(path)
  var url = folderURL(path)
  var values = URLResourceValues()
  values.isExcludedFromBackup = excluded
  try url.setResourceValues(values)
}

/// Reads `isExcludedFromBackup` of the entry at `path`. A missing value throws (`Unknown`).
private func isExcluded(_ path: String) throws -> Bool {
  try refuseNul(path)
  let values = try folderURL(path).resourceValues(forKeys: [.isExcludedFromBackupKey])
  guard let excluded = values.isExcludedFromBackup else {
    throw BackupExclusionException(unknownDiagnostic)
  }
  return excluded
}
