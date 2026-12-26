// The cases of the device self-test (ADR-0015 §6 and §7, #205), compiled into debug builds only:
// Gradle builds `src/debug/` into the debug variant alone, and release builds get the empty stub
// of the same function in `src/release/`.
//
// - Everything lives in one scratch folder in the app's cache directory, never in `data/` or
//   `snapshots/`.
// - `createSelfTestFixture` first removes a leftover of a run that was killed before its cleanup.
//   It does not clean up after itself when a step fails: the JS self-test calls
//   `removeSelfTestFixture` in a `finally` block after every run, a failed one included.
// - `removeSelfTestFixture` restores the modes the cases took away, then deletes the folder.
// - Errors leave through `guarded` as `FileStatException`s with an errno or class name as
//   diagnostic, never a path.
package expo.modules.storedfilestat

import android.system.ErrnoException
import android.system.Os
import android.system.OsConstants
import expo.modules.kotlin.modules.ModuleDefinitionBuilder
import java.io.File
import java.io.IOException
import java.nio.file.FileVisitResult
import java.nio.file.Files
import java.nio.file.LinkOption
import java.nio.file.NoSuchFileException
import java.nio.file.Path
import java.nio.file.Paths
import java.nio.file.SimpleFileVisitor
import java.nio.file.attribute.BasicFileAttributes

/** The scratch folder's name inside the cache directory. */
private const val SCRATCH_FOLDER = "stored-file-stat-self-test"

/** The folder without search (`x`) permission, and the file with mode `000`. */
private const val LOCKED_FOLDER = "locked"
private const val UNREADABLE_FILE = "unreadable.txt"

/** What every regular file of the cases holds; its byte count is the size `lstat` must report. */
private val FILE_CONTENT = "stored-file-stat self-test\n".toByteArray(Charsets.UTF_8)

/** rwx for the owner: what the locked folder gets back before it is deleted. */
private val MODE_OWNER_ALL = OsConstants.S_IRWXU

/** rw for the owner: the locked folder without search permission, and the restored file. */
private val MODE_OWNER_READ_WRITE = OsConstants.S_IRUSR or OsConstants.S_IWUSR

/** No permission at all. */
private const val MODE_NONE = 0

/** The size of the file whose `syncToStorage` time the self-test records: 3 MB, about a photo. */
private const val LARGE_FILE_SIZE = 3 * 1024 * 1024

/**
 * Adds the self-test's two functions to the module. [cacheDirectory] is the app's cache
 * directory, read on each call.
 */
internal fun ModuleDefinitionBuilder.selfTestFunctions(cacheDirectory: () -> File) {
  Function("createSelfTestFixture") {
    guarded { createFixture(scratchRoot(cacheDirectory())) }
  }

  Function("removeSelfTestFixture") {
    guarded { removeFixture(scratchRoot(cacheDirectory())) }
  }
}

private fun scratchRoot(cacheDirectory: File): Path = Paths.get(cacheDirectory.absolutePath, SCRATCH_FOLDER)

/** Creates the cases below [root] and returns their paths for the JS self-test. */
private fun createFixture(root: Path): Map<String, Any> {
  removeFixture(root)
  Files.createDirectory(root)

  val folder = Files.createDirectory(root.resolve("folder"))
  val file = Files.write(folder.resolve("file.txt"), FILE_CONTENT)

  val link = Files.createSymbolicLink(root.resolve("link"), file)
  val danglingLink = Files.createSymbolicLink(root.resolve("dangling"), root.resolve("nowhere"))
  val loop = Files.createSymbolicLink(root.resolve("loop-a"), root.resolve("loop-b"))
  Files.createSymbolicLink(root.resolve("loop-b"), loop)

  val locked = Files.createDirectory(root.resolve(LOCKED_FOLDER))
  val unsearchableEntry = Files.write(locked.resolve("entry.txt"), FILE_CONTENT)
  changeMode(locked, MODE_OWNER_READ_WRITE)

  val unreadable = Files.write(root.resolve(UNREADABLE_FILE), FILE_CONTENT)
  changeMode(unreadable, MODE_NONE)

  // The cases of `syncToStorage` (ADR-0035 §4): a link to a folder, so a file below it has a link
  // among its folders, and a 3 MB file for the time of one call.
  val folderLink = Files.createSymbolicLink(root.resolve("folder-link"), folder)
  val largeFile = Files.write(root.resolve("large.bin"), ByteArray(LARGE_FILE_SIZE))

  // A JS number, as `lstat` passes sizes.
  val size = FILE_CONTENT.size.toDouble()
  return mapOf(
    "root" to root.toString(),
    "file" to file.toString(),
    "fileSize" to size,
    "folder" to folder.toString(),
    "link" to link.toString(),
    "danglingLink" to danglingLink.toString(),
    "loop" to loop.toString(),
    "missing" to root.resolve("missing").toString(),
    "unsearchableEntry" to unsearchableEntry.toString(),
    "unreadableFile" to unreadable.toString(),
    "unreadableFileSize" to size,
    "folderLink" to folderLink.toString(),
    "fileBelowFolderLink" to folderLink.resolve("file.txt").toString(),
    "largeFile" to largeFile.toString(),
    "largeFileSize" to LARGE_FILE_SIZE.toDouble(),
  )
}

/** Restores the modes the cases took away and deletes [root]. Nothing at [root] is no error. */
private fun removeFixture(root: Path) {
  changeMode(root.resolve(LOCKED_FOLDER), MODE_OWNER_ALL, missingIsFine = true)
  changeMode(root.resolve(UNREADABLE_FILE), MODE_OWNER_READ_WRITE, missingIsFine = true)
  try {
    Files.readAttributes(root, BasicFileAttributes::class.java, LinkOption.NOFOLLOW_LINKS)
  } catch (error: NoSuchFileException) {
    return
  }
  // `walkFileTree` follows no links by default: a link is deleted itself, never its target.
  Files.walkFileTree(
    root,
    object : SimpleFileVisitor<Path>() {
      override fun visitFile(file: Path, attributes: BasicFileAttributes): FileVisitResult {
        Files.delete(file)
        return FileVisitResult.CONTINUE
      }

      override fun postVisitDirectory(directory: Path, error: IOException?): FileVisitResult {
        if (error != null) throw error
        Files.delete(directory)
        return FileVisitResult.CONTINUE
      }
    },
  )
}

/**
 * `chmod(2)` on one of the cases, which are never links. With [missingIsFine], `ENOENT` is no
 * error: the cleanup runs after runs that stopped before creating every case. Any other errno
 * throws with its name as diagnostic.
 */
private fun changeMode(path: Path, mode: Int, missingIsFine: Boolean = false) {
  try {
    Os.chmod(path.toString(), mode)
  } catch (error: ErrnoException) {
    if (missingIsFine && error.errno == OsConstants.ENOENT) return
    throw FileStatException(OsConstants.errnoName(error.errno) ?: "ErrnoException")
  }
}
