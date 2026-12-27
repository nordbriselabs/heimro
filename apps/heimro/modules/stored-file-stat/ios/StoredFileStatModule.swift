// The native side of the `FileTree` port on iOS (ADR-0015, sections 2 and 3; ADR-0026 point 5):
// `lstat(2)` without following links, `realpath(3)`, a folder listing over `readdir` with a
// non-following `fstatat` per entry, `unlink(2)`, and `rmdir(2)` for an empty folder (#572), as
// synchronous functions over plain absolute paths; and the asynchronous `syncToStorage` of
// ADR-0035 §2 (`open`, `fstat`, `fsync`, `fcntl(F_FULLFSYNC)`, `close`) and `copyNewFile` of
// ADR-0060 §3 (`open`, `fstat`, `read`, `write`, `close`).
//
// - No `FileManager` and no `fileSystemRepresentation`: the first turns errors into booleans, the
//   second raises an Objective-C exception on a path it cannot represent, which Swift cannot catch.
// - "No entry" is only `ENOENT`, and only `lstat` returns nil for it. Every other error, and every
//   error of `realpath`, `list`, `unlink` and `removeEmptyDirectory`, throws `ERR_FILE_STAT`.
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

/// The local Expo module `StoredFileStat` (ADR-0015, extended by ADR-0026 point 5). Five
/// synchronous functions, plus `createDirectory` and the asynchronous `writeNewFile` of ADR-0040,
/// the asynchronous `copyNewFile` of ADR-0060 §3 and `syncToStorage` of ADR-0035 §2; Debug builds
/// add the functions of the device self-tests (ADR-0015 §7, #205; ADR-0040 §5).
public final class StoredFileStatModule: Module {
  public func definition() -> ModuleDefinition {
    Name("StoredFileStat")

    // #351: counts this JavaScript runtime. On iOS this event is posted while the module is
    // registered, before the runtime loads the app's JavaScript.
    OnCreate {
      JavaScriptRuntimeCount.shared.add()
    }

    Function("lstat") { (path: String) throws -> [String: Any]? in
      try guarded { try lstatEntry(path) }
    }

    Function("realpath") { (path: String) throws -> String in
      try guarded { try canonicalPath(path) }
    }

    Function("list") { (path: String) throws -> [[String: String]] in
      try guarded { try listEntries(path) }
    }

    Function("unlink") { (path: String) throws in
      try guarded { try unlinkEntry(path) }
    }

    Function("removeEmptyDirectory") { (path: String) throws in
      try guarded { try removeEmptyDirectoryEntry(path) }
    }

    // ADR-0040: the writing functions of the live `StoredFileWrites` port.
    Function("createDirectory") { (path: String) throws in
      try guarded { try createDirectoryEntry(path) }
    }

    // `Data` is converted from the JS `Uint8Array` before the call, as a copy, so a change of the
    // JS array during the write cannot change what is written (ADR-0040 §1).
    AsyncFunction("writeNewFile") { (path: String, bytes: Data) throws in
      try guarded { try writeNewFileEntry(path, bytes) }
    }

    // ADR-0060 §3: only the two paths and the size cross the bridge, never the file's bytes.
    AsyncFunction("copyNewFile") {
      (sourcePath: String, destinationPath: String, expectedSize: Double) throws in
      try guarded { try copyNewFileEntry(sourcePath, destinationPath, expectedSize) }
    }

    // ADR-0035 §2: asynchronous, so the flush to storage runs off the JavaScript thread. A `Void`
    // result reaches JS as `undefined`.
    AsyncFunction("syncToStorage") {
      (filePath: String, topDirectory: String, expectedSize: Double) throws in
      try guarded { try syncFileToStorage(filePath, topDirectory, expectedSize) }
    }

    // ADR-0046 §5: the restart latch, in release builds too. No path, no file. Deliberately no
    // `OnDestroy` that resets it: it has to outlive the JavaScript runtime.
    Function("acquireRestoreLatch") { () -> Bool in
      RestoreLatch.shared.acquire()
    }

    Function("releaseRestoreLatch") { () -> Void in
      RestoreLatch.shared.release()
    }

    // #351: how many JavaScript runtimes this process has had, this one included.
    Function("countJavaScriptRuntimes") { () -> Int in
      JavaScriptRuntimeCount.shared.current()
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

    // The cases of the write self-test (`StoredFileWriteSelfTest.swift`, ADR-0040 §5).
    Function("createWriteSelfTestFixture") { () throws -> [String: Any] in
      try guarded { try createWriteSelfTestFixture(root: writeSelfTestScratchRoot(self.appContext)) }
    }

    Function("removeWriteSelfTestFixture") { () throws in
      try guarded { try removeWriteSelfTestFixture(root: writeSelfTestScratchRoot(self.appContext)) }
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

/// The entry at `path` itself as `{ type, size?, mtimeMs? }` (size and time only for a file), or
/// nil only for `ENOENT`.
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
  let type = entryType(info)
  if type == "file" {
    var file: [String: Any] = ["type": type, "size": Int(info.st_size)]
    // Left out when it cannot be represented: the caller then keeps the file (ADR-0026 D5), and
    // the backup, which needs no time, keeps working.
    if let mtimeMs = modificationTimeMs(info) {
      file["mtimeMs"] = mtimeMs
    }
    return file
  }
  return ["type": type]
}

/// The `lstat` type name of an entry, as `index.ts` expects it.
private func entryType(_ info: stat) -> String {
  switch info.st_mode & S_IFMT {
  case S_IFREG:
    return "file"
  case S_IFDIR:
    return "directory"
  case S_IFLNK:
    return "symlink"
  default:
    return "other"
  }
}

/// The largest magnitude a JS number holds exactly (2^53).
private let maxExactJsInteger = 1 << 53

/// The modification time in whole milliseconds since the epoch (ADR-0026 point 5), or nil if it
/// cannot be represented. `tv_nsec` is never negative, so the integer division floors a time before
/// 1970 too. Swift traps on overflow, which would crash the app, so an absurd time is checked with
/// the overflow-reporting operations; beyond 2^53 a JS number would no longer hold it exactly.
private func modificationTimeMs(_ info: stat) -> Int? {
  let (secondsMs, overflow) = Int(info.st_mtimespec.tv_sec).multipliedReportingOverflow(by: 1_000)
  let (total, sumOverflow) = secondsMs.addingReportingOverflow(
    Int(info.st_mtimespec.tv_nsec) / 1_000_000)
  if overflow || sumOverflow || total > maxExactJsInteger || total < -maxExactJsInteger {
    return nil
  }
  return total
}

/// The entries of the folder at `path` with their `lstat` types, without `.` and `..`
/// (ADR-0026 point 5). The folder is opened with `O_NOFOLLOW | O_DIRECTORY`, so a link in its place
/// throws (`ELOOP`) instead of being followed, and a file throws `ENOTDIR`; each entry is typed by
/// `fstatat` with `AT_SYMLINK_NOFOLLOW` (the `lstat(2)` of the entry relative to the opened
/// folder), which never follows it. Every error, `ENOENT` included, throws.
private func listEntries(_ path: String) throws -> [[String: String]] {
  try refuseNul(path)
  // errno is read inside the closure, right after the failing call, before anything can change it.
  let (descriptor, openFailure): (Int32, Int32) = path.withCString { cPath in
    let opened = open(cPath, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
    return (opened, opened < 0 ? errno : 0)
  }
  if descriptor < 0 {
    throw FileStatException(errnoName(openFailure))
  }
  guard let directory = fdopendir(descriptor) else {
    let failure = errno
    close(descriptor)
    throw FileStatException(errnoName(failure))
  }
  // `closedir` closes the descriptor too.
  defer { closedir(directory) }
  var entries: [[String: String]] = []
  while true {
    // `readdir` returns nil both at the end and on an error; only errno tells them apart.
    errno = 0
    guard let entry = readdir(directory) else {
      let failure = errno
      if failure != 0 {
        throw FileStatException(errnoName(failure))
      }
      return entries
    }
    let name = try entryName(entry)
    if name == "." || name == ".." {
      continue
    }
    let info = try lstatInFolder(directory, name)
    entries.append(["name": name, "type": entryType(info)])
  }
}

/// The `lstat` of the entry `name` inside the opened `directory`, never following it; any error,
/// `ENOENT` included, throws.
private func lstatInFolder(_ directory: UnsafeMutablePointer<DIR>, _ name: String) throws -> stat {
  var info = stat()
  let folder = dirfd(directory)
  let failure: Int32? = name.withCString { cName in
    fstatat(folder, cName, &info, AT_SYMLINK_NOFOLLOW) == 0 ? nil : errno
  }
  if let failure {
    throw FileStatException(errnoName(failure))
  }
  return info
}

/// The name of a `readdir` entry. A name that is no valid UTF-8 throws rather than being repaired
/// into another name, which a later `unlink` would miss or, worse, hit.
private func entryName(_ entry: UnsafeMutablePointer<dirent>) throws -> String {
  let name: String? = withUnsafePointer(to: &entry.pointee.d_name) { tuple in
    tuple.withMemoryRebound(to: CChar.self, capacity: Int(entry.pointee.d_namlen) + 1) {
      String(validatingUTF8: $0)
    }
  }
  guard let name else {
    throw FileStatException("EILSEQ")
  }
  return name
}

/// Removes the entry at `path` with `unlink(2)`: a file, or a link itself, never its target. A
/// folder fails (`EPERM` on Darwin) and stays; nothing recurses. Every error throws.
private func unlinkEntry(_ path: String) throws {
  try refuseNul(path)
  let failure: Int32? = path.withCString { cPath in
    unlink(cPath) == 0 ? nil : errno
  }
  if let failure {
    throw FileStatException(errnoName(failure))
  }
}

/// Removes the empty folder at `path` with `rmdir(2)` (ADR-0026 point 5, #572). It never recurses: a
/// folder with entries fails (`ENOTEMPTY`) and keeps them all. It removes only a folder and does not
/// follow a link in the last component: a link or a file at `path` fails (`ENOTDIR`) and stays, and
/// so does the link's target. Every error throws.
private func removeEmptyDirectoryEntry(_ path: String) throws {
  try refuseNul(path)
  // errno is read inside the closure, right after the failing call, before anything can change it.
  let failure: Int32? = path.withCString { cPath in
    rmdir(cPath) == 0 ? nil : errno
  }
  if let failure {
    throw FileStatException(errnoName(failure))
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

/// rwx for the owner only: the mode of a folder `createDirectory` creates (ADR-0040 §2).
private let newDirectoryMode: mode_t = 0o700
/// rw for the owner only: the mode of a file `writeNewFile` creates (ADR-0040 §2).
private let newFileMode: mode_t = 0o600

/// Creates the single folder at `path` with `mkdir(2)`, mode `0700` (ADR-0040 §2). Not recursive.
/// `mkdir` never follows a link in the last component: any entry at `path`, a link or a dangling
/// link included, gives `EEXIST`, which throws like every other error.
private func createDirectoryEntry(_ path: String) throws {
  try refuseNul(path)
  // errno is read inside the closure, right after the failing call, before anything can change it.
  let failure: Int32? = path.withCString { cPath in
    mkdir(cPath, newDirectoryMode) == 0 ? nil : errno
  }
  if let failure {
    throw FileStatException(errnoName(failure))
  }
}

/// Creates a new regular file at `path` and writes all of `bytes` to it (ADR-0040 §2), on one
/// descriptor that is closed on every way out:
///
/// 1. `open` with `O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC`, mode `0600`: any entry
///    at `path` – a file, a folder, a link, a dangling link – fails with `EEXIST`, and nothing is
///    followed. A link in a parent folder is the file service's to rule out (ADR-0040 §2 step 1).
/// 2. Every byte is written, a short write continued, `EINTR` retried.
/// 3. `fstat` of the descriptor: anything but a regular file of `bytes.count` bytes throws.
/// 4. `close`; its error throws.
///
/// No `fsync`: `syncToStorage` makes the file durable. On failure after step 1 the partial file
/// stays; this code never deletes anything.
private func writeNewFileEntry(_ path: String, _ bytes: Data) throws {
  try refuseNul(path)
  // errno is read inside the closure, right after the failing call, before anything can change it.
  let (descriptor, openFailure): (Int32, Int32) = path.withCString { cPath in
    let opened = open(
      cPath, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, newFileMode)
    return (opened, opened < 0 ? errno : 0)
  }
  if descriptor < 0 {
    throw FileStatException(errnoName(openFailure))
  }
  var isOpen = true
  // Closes the descriptor on every way out that did not reach the checked `close` below.
  defer {
    if isOpen {
      close(descriptor)
    }
  }
  try writeAll(descriptor, bytes)
  try checkWrittenFile(descriptor, expectedSize: bytes.count)
  // The descriptor counts as closed whatever `close` returns: retrying it could close another
  // descriptor that took the same number meanwhile.
  isOpen = false
  if close(descriptor) != 0 {
    throw FileStatException(errnoName(errno))
  }
}

/// Writes every byte of `bytes` to `descriptor`: continues after a short write and retries on
/// `EINTR`; every other error throws. Zero bytes write nothing.
private func writeAll(_ descriptor: Int32, _ bytes: Data) throws {
  try bytes.withUnsafeBytes { (buffer: UnsafeRawBufferPointer) in
    try writeBuffer(descriptor, buffer)
  }
}

/// The loop of `writeAll`, also over the filled part of the buffer of `copyNewFileEntry`.
private func writeBuffer(_ descriptor: Int32, _ buffer: UnsafeRawBufferPointer) throws {
  guard let base = buffer.baseAddress else {
    return
  }
  var offset = 0
  while offset < buffer.count {
    let written = write(descriptor, base + offset, buffer.count - offset)
    if written < 0 {
      let failure = errno
      if failure == EINTR {
        continue
      }
      throw FileStatException(errnoName(failure))
    }
    if written == 0 {
      // `write` of more than zero bytes to a regular file never returns 0; looping on it would
      // never end.
      throw FileStatException("ShortWrite")
    }
    offset += written
  }
}

/// The one buffer of `copyNewFile`, 64 KiB (ADR-0060 §3): the memory a copy needs, whatever the
/// size of the file.
private let copyBufferSize = 64 * 1024

/// Creates a new regular file at `destinationPath` and copies the regular file at `sourcePath`,
/// whose size must be `expectedSize`, into it (ADR-0060 §3). Each descriptor is closed on every way
/// out (`withDescriptor`); a failed `close` throws.
///
/// 1. The source: `open` with `O_RDONLY | O_NOFOLLOW | O_CLOEXEC`, so a link at the path throws
///    (`ELOOP`); `fstat`: anything but a regular file of `expectedSize` bytes throws, before
///    anything is created.
/// 2. The destination: `open` as `writeNewFileEntry` does, exclusive and following nothing.
/// 3. The copy (`copyAll`), then `fstat` of the destination: a regular file of `expectedSize`
///    bytes. A source that ended early shows here.
///
/// A link in a parent folder of either path is the file service's to rule out (ADR-0040 §2 step 1).
/// No `fsync`: `syncToStorage` makes the file durable. On failure after the second `open` the
/// partial file stays; this code never deletes anything.
private func copyNewFileEntry(
  _ sourcePath: String, _ destinationPath: String, _ expectedSize: Double
) throws {
  try refuseNul(sourcePath)
  try refuseNul(destinationPath)
  let size = try Int(checkedSize(expectedSize))
  try withDescriptor(sourcePath, O_RDONLY | O_NOFOLLOW | O_CLOEXEC) {
    (source: Int32) throws -> Void in
    try checkWrittenFile(source, expectedSize: size)
    try withDescriptor(
      destinationPath, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, mode: newFileMode
    ) { (destination: Int32) throws -> Void in
      try copyAll(from: source, to: destination, size: size)
      try checkWrittenFile(destination, expectedSize: size)
    }
  }
}

/// Copies `source` to its end into `destination` through one buffer: continues after a short read
/// or write and retries on `EINTR`; every other error throws. Reads until `read` reports the end,
/// so a source that grew after its `fstat` is noticed: more than `size` bytes throw, and none of
/// the bytes beyond `size` are written.
private func copyAll(from source: Int32, to destination: Int32, size: Int) throws {
  let buffer = UnsafeMutableRawBufferPointer.allocate(byteCount: copyBufferSize, alignment: 1)
  defer { buffer.deallocate() }
  var remaining = size
  while true {
    let count = read(source, buffer.baseAddress, buffer.count)
    if count < 0 {
      let failure = errno
      if failure == EINTR {
        continue
      }
      throw FileStatException(errnoName(failure))
    }
    if count == 0 {
      return
    }
    if count > remaining {
      throw FileStatException("SourceTooLong")
    }
    try writeBuffer(destination, UnsafeRawBufferPointer(rebasing: buffer[..<count]))
    remaining -= count
  }
}

/// `fstat(2)` of the written descriptor, or of the source of a copy: a regular file of exactly
/// `expectedSize` bytes, or throws.
private func checkWrittenFile(_ descriptor: Int32, expectedSize: Int) throws {
  var info = stat()
  if fstat(descriptor, &info) != 0 {
    throw FileStatException(errnoName(errno))
  }
  if info.st_mode & S_IFMT != S_IFREG {
    throw FileStatException("NotRegularFile")
  }
  if Int64(info.st_size) != Int64(expectedSize) {
    throw FileStatException("SizeMismatch")
  }
}

/// The largest size a JS number holds exactly (`Number.MAX_SAFE_INTEGER`).
private let maxSafeSize: Double = 9_007_199_254_740_991

/// The byte value of `/`.
private let slashByte = UInt8(ascii: "/")

/// Flushes the regular file at `filePath`, whose size must be `expectedSize`, and every folder
/// from its parent up to and including `topDirectory` to storage (ADR-0035 §2 "Native steps"):
/// 1. open the file with `O_RDONLY | O_NOFOLLOW | O_CLOEXEC`, `fstat` it (a regular file of
///    `expectedSize` bytes), `fsync` it; its descriptor stays open until step 3;
/// 2. each folder: open with `O_RDONLY | O_NOFOLLOW | O_CLOEXEC | O_DIRECTORY`, `fstat` (a
///    folder), `fsync`, close;
/// 3. `fcntl(F_FULLFSYNC)` on the file's descriptor, once, so the drive writes its buffers to
///    permanent storage; then the file's descriptor is closed.
/// Every error throws, a failed `close` too; no error holds a path.
private func syncFileToStorage(_ filePath: String, _ topDirectory: String, _ expectedSize: Double)
  throws
{
  try refuseNul(filePath)
  try refuseNul(topDirectory)
  let size = try checkedSize(expectedSize)
  let folders = try foldersUpTo(filePath, topDirectory)
  try withDescriptor(filePath, O_RDONLY | O_NOFOLLOW | O_CLOEXEC) { (file: Int32) throws -> Void in
    let info = try fstatDescriptor(file)
    if info.st_mode & S_IFMT != S_IFREG {
      throw FileStatException("NotRegularFile")
    }
    if info.st_size != size {
      throw FileStatException("SizeMismatch")
    }
    try fsyncDescriptor(file)
    for folder in folders {
      try withDescriptor(folder, O_RDONLY | O_NOFOLLOW | O_CLOEXEC | O_DIRECTORY) {
        (directory: Int32) throws -> Void in
        if try fstatDescriptor(directory).st_mode & S_IFMT != S_IFDIR {
          throw FileStatException("NotDirectory")
        }
        try fsyncDescriptor(directory)
      }
    }
    if fcntl(file, F_FULLFSYNC) == -1 {
      let failure = errno
      throw FileStatException(errnoName(failure))
    }
  }
}

/// `expectedSize` as a file size: a whole number from 0 to `Number.MAX_SAFE_INTEGER`. `index.ts`
/// refuses anything else first; `NaN` fails every comparison and is refused here too.
private func checkedSize(_ expectedSize: Double) throws -> off_t {
  guard expectedSize >= 0, expectedSize <= maxSafeSize,
    expectedSize.rounded(.towardZero) == expectedSize
  else {
    throw FileStatException("InvalidSize")
  }
  return off_t(expectedSize)
}

/// The folders from the parent of `filePath` up to and including `topDirectory`, nearest first.
/// Compared byte by byte (UTF-8), never by Swift's canonical string equality, so a folder is
/// exactly the one the path names. `index.ts` checks first that `filePath` starts with
/// `topDirectory + "/"`; this check keeps the walk bounded whatever arrives.
private func foldersUpTo(_ filePath: String, _ topDirectory: String) throws -> [String] {
  let file = Array(filePath.utf8)
  let top = Array(topDirectory.utf8)
  guard file.count > top.count + 1, file.starts(with: top), file[top.count] == slashByte else {
    throw FileStatException("OutsideTopDirectory")
  }
  var folders: [String] = []
  var end = file.count
  // `file[top.count]` is a `/`, so the search never ends below it: the last folder is `top`.
  while end > top.count {
    guard let slash = file[..<end].lastIndex(of: slashByte) else {
      throw FileStatException("OutsideTopDirectory")
    }
    end = slash
    folders.append(String(decoding: file[..<end], as: UTF8.self))
  }
  return folders
}

/// Opens `path` with `flags`, runs `body` on the descriptor and closes it on every way out. A
/// failed `close` after `body` succeeded throws; after `body` threw, its error is kept. `mode` is
/// the mode of a file created with `O_CREAT`; without that flag `open` ignores it.
private func withDescriptor<Result>(
  _ path: String, _ flags: Int32, mode: mode_t = 0, _ body: (Int32) throws -> Result
) throws -> Result {
  // errno is read inside the closure, right after the failing call, before anything can change it.
  let (descriptor, openFailure): (Int32, Int32) = path.withCString { cPath in
    let opened = open(cPath, flags, mode)
    return (opened, opened < 0 ? errno : 0)
  }
  if descriptor < 0 {
    throw FileStatException(errnoName(openFailure))
  }
  var isOpen = true
  defer {
    if isOpen {
      close(descriptor)
    }
  }
  let result = try body(descriptor)
  // Never closed twice: after a failed `close` the descriptor's state is unspecified.
  isOpen = false
  if close(descriptor) != 0 {
    let failure = errno
    throw FileStatException(errnoName(failure))
  }
  return result
}

/// `fstat(2)` of an open descriptor; every error throws.
private func fstatDescriptor(_ descriptor: Int32) throws -> stat {
  var info = stat()
  if fstat(descriptor, &info) != 0 {
    let failure = errno
    throw FileStatException(errnoName(failure))
  }
  return info
}

/// `fsync(2)` of an open descriptor; every error throws.
private func fsyncDescriptor(_ descriptor: Int32) throws {
  if fsync(descriptor) != 0 {
    let failure = errno
    throw FileStatException(errnoName(failure))
  }
}

/// The symbolic name of an errno value, the only diagnostic an error carries. Darwin has no
/// function for it (`strerror` gives a sentence), so the values `lstat`, `realpath`, `open`,
/// `readdir`, `fstatat` and `unlink` document are named here; any other is `ERRNO_<n>`. Internal,
/// not private: the Debug-only self-test uses it.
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
  case EISDIR: return "EISDIR"
  case EBUSY: return "EBUSY"
  case EROFS: return "EROFS"
  case EBADF: return "EBADF"
  case EMFILE: return "EMFILE"
  case ENFILE: return "ENFILE"
  // `rmdir` of a folder with entries (#572).
  case ENOTEMPTY: return "ENOTEMPTY"
  // The values `mkdir`, `open` with `O_CREAT | O_EXCL`, `write` and `close` add (ADR-0040).
  case EEXIST: return "EEXIST"
  case ENOSPC: return "ENOSPC"
  case EDQUOT: return "EDQUOT"
  case EFBIG: return "EFBIG"
  case EAGAIN: return "EAGAIN"
  case EINTR: return "EINTR"
  case EMLINK: return "EMLINK"
  // `fcntl(F_FULLFSYNC)` on a file system that does not support it (ADR-0035 §2).
  case ENOTSUP: return "ENOTSUP"
  default: return "ERRNO_\(value)"
  }
}

/// The restart latch (ADR-0046 §5): one boolean in process memory, never stored. The one instance is
/// static, not part of the module, so a JavaScript reload keeps it and only the end of the process
/// frees it. `@unchecked Sendable`: `held` is read and written only under `lock`.
private final class RestoreLatch: @unchecked Sendable {
  static let shared = RestoreLatch()

  private let lock = NSLock()
  private var held = false

  private init() {}

  /// Takes the latch. False if it is already held; nothing changes then.
  func acquire() -> Bool {
    lock.lock()
    defer { lock.unlock() }
    if held {
      return false
    }
    held = true
    return true
  }

  /// Releases the latch. Releasing a free latch does nothing.
  func release() {
    lock.lock()
    defer { lock.unlock() }
    held = false
  }
}
