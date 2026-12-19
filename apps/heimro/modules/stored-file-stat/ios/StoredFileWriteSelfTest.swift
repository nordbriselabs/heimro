// The cases of the write self-test (ADR-0040 §5, #157), compiled into Debug builds only: the whole
// file sits inside `#if DEBUG`, so a release binary holds none of it.
//
// - Everything lives in one scratch folder in the app's cache directory, never in `data/` or
//   `snapshots/`, apart from the self-test of ADR-0015 (`StoredFileStatSelfTest.swift`).
// - `createWriteSelfTestFixture` first removes a leftover of a run that was killed before its
//   cleanup. The JS self-test calls `removeWriteSelfTestFixture` in a `finally` block after every
//   run, a failed one included.
// - The cases are set up with `FileManager` on purpose: this is test setup, not the write path,
//   which `writeNewFile` and `createDirectory` take without it (ADR-0040 §2).
// - Errors are `FileStatException`s with an errno name or a fixed word as diagnostic, never a path;
//   any other error becomes `UnexpectedError` in the module's `guarded`.

#if DEBUG
import Darwin
import ExpoModulesCore
import Foundation

/// The scratch folder's name inside the cache directory.
private let writeScratchFolder = "stored-file-write-self-test"
/// What every regular file of the cases holds; its byte count is the size `lstat` must report.
private let writeCaseContent = Data("stored-file-write self-test\n".utf8)

/// The scratch folder of the write self-test in the app's cache directory, a plain absolute path.
func writeSelfTestScratchRoot(_ appContext: AppContext?) throws -> String {
  guard let cacheDirectory = appContext?.config.cacheDirectory else {
    throw FileStatException("NoCacheDirectory")
  }
  return cacheDirectory.appendingPathComponent(writeScratchFolder, isDirectory: true).path
}

/// Creates the cases below `root` and returns their paths for the JS self-test. The paths
/// `newFile`, `newFolder` and `largeFile` are left free for the functions under test.
func createWriteSelfTestFixture(root: String) throws -> [String: Any] {
  try removeWriteSelfTestFixture(root: root)
  let manager = FileManager.default
  try manager.createDirectory(atPath: root, withIntermediateDirectories: false)

  let file = joinWriteCase(root, "file.txt")
  try writeCaseFile(file)
  let folder = joinWriteCase(root, "folder")
  try manager.createDirectory(atPath: folder, withIntermediateDirectories: false)

  let linkTargetFile = joinWriteCase(root, "target.txt")
  try writeCaseFile(linkTargetFile)
  let fileLink = joinWriteCase(root, "file-link")
  try manager.createSymbolicLink(atPath: fileLink, withDestinationPath: linkTargetFile)

  let linkTargetFolder = joinWriteCase(root, "target-folder")
  try manager.createDirectory(atPath: linkTargetFolder, withIntermediateDirectories: false)
  let folderLink = joinWriteCase(root, "folder-link")
  try manager.createSymbolicLink(atPath: folderLink, withDestinationPath: linkTargetFolder)

  let danglingTarget = joinWriteCase(root, "nowhere")
  let danglingLink = joinWriteCase(root, "dangling")
  try manager.createSymbolicLink(atPath: danglingLink, withDestinationPath: danglingTarget)

  return [
    "root": root,
    "file": file,
    "fileSize": writeCaseContent.count,
    "folder": folder,
    "fileLink": fileLink,
    "linkTargetFile": linkTargetFile,
    "folderLink": folderLink,
    "linkTargetFolder": linkTargetFolder,
    "danglingLink": danglingLink,
    "danglingTarget": danglingTarget,
    "newFile": joinWriteCase(root, "new.bin"),
    "newFolder": joinWriteCase(root, "new-folder"),
    "largeFile": joinWriteCase(root, "large.bin"),
  ]
}

/// Deletes `root` with everything in it. Nothing at `root` is no error.
func removeWriteSelfTestFixture(root: String) throws {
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

private func joinWriteCase(_ folder: String, _ name: String) -> String {
  "\(folder)/\(name)"
}

/// `createFile` reports failure only as false, so it is turned into an error here.
private func writeCaseFile(_ path: String) throws {
  guard FileManager.default.createFile(atPath: path, contents: writeCaseContent) else {
    throw FileStatException("CreateFileFailed")
  }
}
#endif
