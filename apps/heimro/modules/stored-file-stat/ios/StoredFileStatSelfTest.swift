// The cases of the device self-test (ADR-0015 §6 and §7, #205), compiled into Debug builds only:
// the whole file sits inside `#if DEBUG`, so a release binary holds none of it.
//
// - Everything lives in one scratch folder in the app's cache directory, never in `data/` or
//   `snapshots/`.
// - `createSelfTestFixture` first removes a leftover of a run that was killed before its cleanup.
//   It does not clean up after itself when a step fails: the JS self-test calls
//   `removeSelfTestFixture` in a `finally` block after every run, a failed one included.
// - `removeSelfTestFixture` restores the modes the cases took away, then deletes the folder.
// - Errors are `FileStatException`s with an errno name or a fixed word as diagnostic, never a path;
//   any other error becomes `UnexpectedError` in the module's `guarded`.

#if DEBUG
import Darwin
import ExpoModulesCore
import Foundation

/// The scratch folder's name inside the cache directory.
private let scratchFolder = "stored-file-stat-self-test"
/// What every regular file of the cases holds; its byte count is the size `lstat` must report.
private let fileContent = Data("stored-file-stat self-test\n".utf8)
/// The folder without search (`x`) permission, and the file with mode `000`.
private let lockedFolder = "locked"
private let unreadableFile = "unreadable.txt"
/// rwx for the owner: what the locked folder gets back before it is deleted.
private let modeOwnerAll: mode_t = 0o700
/// rw for the owner: the locked folder without search permission, and the restored file.
private let modeOwnerReadWrite: mode_t = 0o600
/// No permission at all.
private let modeNone: mode_t = 0o000
/// The size of the file whose `syncToStorage` time the self-test records: 3 MB, about a photo.
private let largeFileSize = 3 * 1024 * 1024

/// The scratch folder of the self-test in the app's cache directory, as a plain absolute path.
func selfTestScratchRoot(_ appContext: AppContext?) throws -> String {
  guard let cacheDirectory = appContext?.config.cacheDirectory else {
    throw FileStatException("NoCacheDirectory")
  }
  return cacheDirectory.appendingPathComponent(scratchFolder, isDirectory: true).path
}

/// Creates the cases below `root` and returns their paths for the JS self-test.
func createSelfTestFixture(root: String) throws -> [String: Any] {
  try removeSelfTestFixture(root: root)
  let manager = FileManager.default
  try manager.createDirectory(atPath: root, withIntermediateDirectories: false)

  let folder = join(root, "folder")
  try manager.createDirectory(atPath: folder, withIntermediateDirectories: false)
  let file = join(folder, "file.txt")
  try writeFile(file)

  let link = join(root, "link")
  try manager.createSymbolicLink(atPath: link, withDestinationPath: file)
  let danglingLink = join(root, "dangling")
  try manager.createSymbolicLink(atPath: danglingLink, withDestinationPath: join(root, "nowhere"))
  let loop = join(root, "loop-a")
  try manager.createSymbolicLink(atPath: loop, withDestinationPath: join(root, "loop-b"))
  try manager.createSymbolicLink(atPath: join(root, "loop-b"), withDestinationPath: loop)

  let locked = join(root, lockedFolder)
  try manager.createDirectory(atPath: locked, withIntermediateDirectories: false)
  let unsearchableEntry = join(locked, "entry.txt")
  try writeFile(unsearchableEntry)
  try changeMode(locked, to: modeOwnerReadWrite)

  let unreadable = join(root, unreadableFile)
  try writeFile(unreadable)
  try changeMode(unreadable, to: modeNone)

  // The cases of `syncToStorage` (ADR-0035 §4): a link to a folder, so a file below it has a link
  // among its folders, and a 3 MB file for the time of one call.
  let folderLink = join(root, "folder-link")
  try manager.createSymbolicLink(atPath: folderLink, withDestinationPath: folder)
  let largeFile = join(root, "large.bin")
  guard manager.createFile(atPath: largeFile, contents: Data(count: largeFileSize)) else {
    throw FileStatException("CreateFileFailed")
  }

  return [
    "root": root,
    "file": file,
    "fileSize": fileContent.count,
    "folder": folder,
    "link": link,
    "danglingLink": danglingLink,
    "loop": loop,
    "missing": join(root, "missing"),
    "unsearchableEntry": unsearchableEntry,
    "unreadableFile": unreadable,
    "unreadableFileSize": fileContent.count,
    "folderLink": folderLink,
    "fileBelowFolderLink": join(folderLink, "file.txt"),
    "largeFile": largeFile,
    "largeFileSize": largeFileSize,
  ]
}

/// Restores the modes the cases took away and deletes `root`. Nothing at `root` is no error.
func removeSelfTestFixture(root: String) throws {
  try changeMode(join(root, lockedFolder), to: modeOwnerAll, missingIsFine: true)
  try changeMode(join(root, unreadableFile), to: modeOwnerReadWrite, missingIsFine: true)
  var info = stat()
  let failure: Int32? = root.withCString { cPath in
    lstat(cPath, &info) == 0 ? nil : errno
  }
  if let failure {
    if failure == ENOENT {
      return
    }
    throw FileStatException(errnoName(failure))
  }
  // Removes a link itself, never its target, and folders with everything in them.
  try FileManager.default.removeItem(atPath: root)
}

private func join(_ folder: String, _ name: String) -> String {
  "\(folder)/\(name)"
}

/// `createFile` reports failure only as false, so it is turned into an error here.
private func writeFile(_ path: String) throws {
  guard FileManager.default.createFile(atPath: path, contents: fileContent) else {
    throw FileStatException("CreateFileFailed")
  }
}

/// `chmod(2)` on one of the cases, which are never links. With `missingIsFine`, `ENOENT` is no
/// error: the cleanup runs after runs that stopped before creating every case.
private func changeMode(_ path: String, to mode: mode_t, missingIsFine: Bool = false) throws {
  // errno is read inside the closure, right after the failing call, before anything can change it.
  let failure: Int32? = path.withCString { cPath in
    chmod(cPath, mode) == 0 ? nil : errno
  }
  guard let failure else {
    return
  }
  if missingIsFine && failure == ENOENT {
    return
  }
  throw FileStatException(errnoName(failure))
}
#endif
