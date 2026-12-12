// The native side of the `FileStat` port on iOS (ADR-0015, sections 2 and 3): `lstat(2)` without
// following links and `realpath(3)`, as synchronous functions over plain absolute paths.
//
// - No `FileManager` and no `fileSystemRepresentation`: the first turns errors into booleans, the
//   second raises an Objective-C exception on a path it cannot represent, which Swift cannot catch.
// - "No entry" is only `ENOENT`, and only `lstat` returns nil for it. Every other error, and every
//   error of `realpath`, throws `ERR_FILE_STAT`.
// - No error holds the path: the only exception thrown is `FileStatException`, whose reason is
//   fixed and carries the errno name as diagnostic, with no cause.

import Darwin
import ExpoModulesCore

/// The only error this module throws. Its reason is fixed apart from the diagnostic, an errno name
/// such as `EACCES`; `index.ts` reads it from the `[diagnostic: …]` marker.
internal final class FileStatException: GenericException<String>, @unchecked Sendable {
  override var code: String {
    "ERR_FILE_STAT"
  }

  override var reason: String {
    "file stat failed [diagnostic: \(param)]"
  }
}

/// The local Expo module `StoredFileStat` (ADR-0015). Two synchronous functions, nothing else; Debug
/// builds add the two functions of the device self-test (ADR-0015 §7, #205).
public final class StoredFileStatModule: Module {
  public func definition() -> ModuleDefinition {
    Name("StoredFileStat")

    Function("lstat") { (path: String) throws -> [String: Any]? in
      try guarded { try lstatEntry(path) }
    }

    Function("realpath") { (path: String) throws -> String in
      try guarded { try canonicalPath(path) }
    }

    #if DEBUG
    // The device self-test's cases (`StoredFileStatSelfTest.swift`): Debug builds only, so a
    // release binary has neither these functions nor the code that creates links and changes modes.
    Function("createSelfTestFixture") { () throws -> [String: Any] in
      try guarded { try createSelfTestFixture(root: selfTestScratchRoot(self.appContext)) }
    }

    Function("removeSelfTestFixture") { () throws in
      try guarded { try removeSelfTestFixture(root: selfTestScratchRoot(self.appContext)) }
    }
    #endif
  }
}

/// Runs `body` and lets only a `FileStatException` out: any other error becomes one with a fixed
/// diagnostic, never its own description, which could hold the path.
private func guarded<Result>(_ body: () throws -> Result) throws -> Result {
  do {
    return try body()
  } catch let error as FileStatException {
    throw error
  } catch {
    throw FileStatException("UnexpectedError")
  }
}

/// `withCString` would cut the path at a NUL; `index.ts` refuses it first, this is the second layer.
private func refuseNul(_ path: String) throws {
  if path.utf8.contains(0) {
    throw FileStatException("NUL")
  }
}

/// The entry at `path` itself as `{ type, size? }`, or nil only for `ENOENT`.
private func lstatEntry(_ path: String) throws -> [String: Any]? {
  try refuseNul(path)
  var info = stat()
  // errno is read inside the closure, right after the failing call, before anything can change it.
  let failure: Int32? = path.withCString { cPath in
    lstat(cPath, &info) == 0 ? nil : errno
  }
  if let failure {
    if failure == ENOENT {
      return nil
    }
    throw FileStatException(errnoName(failure))
  }
  switch info.st_mode & S_IFMT {
  case S_IFREG:
    return ["type": "file", "size": Int(info.st_size)]
  case S_IFDIR:
    return ["type": "directory"]
  case S_IFLNK:
    return ["type": "symlink"]
  default:
    return ["type": "other"]
  }
}

/// The canonical absolute path of `path`, every link resolved. Throws on every error, ENOENT too.
private func canonicalPath(_ path: String) throws -> String {
  try refuseNul(path)
  return try path.withCString { cPath in
    guard let buffer = realpath(cPath, nil) else {
      let failure = errno
      throw FileStatException(errnoName(failure))
    }
    defer { free(buffer) }
    // A name that is no valid UTF-8 throws rather than being repaired into another path.
    guard let resolved = String(validatingUTF8: buffer) else {
      throw FileStatException("EILSEQ")
    }
    return resolved
  }
}

/// The symbolic name of an errno value, the only diagnostic an error carries. Darwin has no
/// function for it (`strerror` gives a sentence), so the values `lstat` and `realpath` document
/// are named here; any other is `ERRNO_<n>`. Internal, not private: the Debug-only self-test uses it.
internal func errnoName(_ value: Int32) -> String {
  switch value {
  case EACCES: return "EACCES"
  case EPERM: return "EPERM"
  case EIO: return "EIO"
  case ELOOP: return "ELOOP"
  case ENAMETOOLONG: return "ENAMETOOLONG"
  case ENOENT: return "ENOENT"
  case ENOTDIR: return "ENOTDIR"
  case EINVAL: return "EINVAL"
  case EFAULT: return "EFAULT"
  case ENOMEM: return "ENOMEM"
  case EOVERFLOW: return "EOVERFLOW"
  case EILSEQ: return "EILSEQ"
  default: return "ERRNO_\(value)"
  }
}
