// The cases of the write self-test (ADR-0040 §5, #157), compiled into debug builds only: Gradle
// builds `src/debug/` into the debug variant alone, and release builds get the empty stub of the
// same function in `src/release/`.
//
// - Everything lives in one scratch folder in the app's cache directory, never in `data/` or
//   `snapshots/`, apart from the self-test of ADR-0015 (`StoredFileStatSelfTest.kt`).
// - `createWriteSelfTestFixture` first removes a leftover of a run that was killed before its
//   cleanup. The JS self-test calls `removeWriteSelfTestFixture` in a `finally` block after every
//   run, a failed one included.
// - The cases are set up with `java.nio.file` on purpose: this is test setup, not the write path,
//   which `writeNewFile`, `copyNewFile` and `createDirectory` take with `android.system.Os` only
//   (ADR-0040 §2, ADR-0060 §3).
// - Errors leave through `guarded` as `FileStatException`s with an errno or class name as
//   diagnostic, never a path.
package expo.modules.storedfilestat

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
private const val WRITE_SCRATCH_FOLDER = "stored-file-write-self-test"

/** What every regular file of the cases holds; its byte count is the size `lstat` must report. */
private val WRITE_CASE_CONTENT = "stored-file-write self-test\n".toByteArray(Charsets.UTF_8)

/**
 * The large source of `copyNewFile`: 50 chunks of 1 MiB, the largest PDF Heimro takes (ADR-0060 §3).
 */
private const val LARGE_CASE_CHUNK_SIZE = 1024 * 1024
private const val LARGE_CASE_CHUNK_COUNT = 50

/**
 * Adds the write self-test's two functions to the module. [cacheDirectory] is the app's cache
 * directory, read on each call.
 */
internal fun ModuleDefinitionBuilder.writeSelfTestFunctions(cacheDirectory: () -> File) {
  Function("createWriteSelfTestFixture") {
    guarded { createWriteFixture(writeScratchRoot(cacheDirectory())) }
  }

  Function("removeWriteSelfTestFixture") {
    guarded { removeWriteFixture(writeScratchRoot(cacheDirectory())) }
  }
}

private fun writeScratchRoot(cacheDirectory: File): Path =
  Paths.get(cacheDirectory.absolutePath, WRITE_SCRATCH_FOLDER)

/**
 * Creates the cases below [root] and returns their paths for the JS self-test. The paths
 * `newFile`, `newFolder`, `largeFile`, `newCopy`, `refusedCopy` and `largeCopy` are left free for the
 * functions under test.
 */
private fun createWriteFixture(root: Path): Map<String, Any> {
  removeWriteFixture(root)
  Files.createDirectory(root)

  val file = Files.write(root.resolve("file.txt"), WRITE_CASE_CONTENT)
  val folder = Files.createDirectory(root.resolve("folder"))

  val linkTargetFile = Files.write(root.resolve("target.txt"), WRITE_CASE_CONTENT)
  val fileLink = Files.createSymbolicLink(root.resolve("file-link"), linkTargetFile)

  val linkTargetFolder = Files.createDirectory(root.resolve("target-folder"))
  val folderLink = Files.createSymbolicLink(root.resolve("folder-link"), linkTargetFolder)

  val danglingTarget = root.resolve("nowhere")
  val danglingLink = Files.createSymbolicLink(root.resolve("dangling"), danglingTarget)

  val largeSource = root.resolve("large-source.bin")
  writeLargeCaseFile(largeSource)

  return mapOf(
    "root" to root.toString(),
    "file" to file.toString(),
    // A JS number, as `lstat` passes sizes.
    "fileSize" to WRITE_CASE_CONTENT.size.toDouble(),
    "folder" to folder.toString(),
    "fileLink" to fileLink.toString(),
    "linkTargetFile" to linkTargetFile.toString(),
    "folderLink" to folderLink.toString(),
    "linkTargetFolder" to linkTargetFolder.toString(),
    "danglingLink" to danglingLink.toString(),
    "danglingTarget" to danglingTarget.toString(),
    "newFile" to root.resolve("new.bin").toString(),
    "newFolder" to root.resolve("new-folder").toString(),
    "largeFile" to root.resolve("large.bin").toString(),
    "newCopy" to root.resolve("copy.bin").toString(),
    "refusedCopy" to root.resolve("refused-copy.bin").toString(),
    "largeSource" to largeSource.toString(),
    "largeSourceSize" to (LARGE_CASE_CHUNK_SIZE * LARGE_CASE_CHUNK_COUNT).toDouble(),
    "largeCopy" to root.resolve("large-copy.bin").toString(),
  )
}

/**
 * Writes the large source chunk by chunk, so setting it up needs little memory. The bytes are not
 * all alike and each chunk starts with its number, so a chunk copied to the wrong place shows.
 */
private fun writeLargeCaseFile(path: Path) {
  val chunk = ByteArray(LARGE_CASE_CHUNK_SIZE) { index -> (index % 251).toByte() }
  Files.newOutputStream(path).use { stream ->
    for (index in 0 until LARGE_CASE_CHUNK_COUNT) {
      chunk[0] = index.toByte()
      stream.write(chunk)
    }
  }
}

/** Deletes [root] with everything in it. Nothing at [root] is no error. */
private fun removeWriteFixture(root: Path) {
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
