// The native side of the `FileTree` port on Android (ADR-0015, sections 2 and 3; ADR-0026 point 5):
// `lstat` without following links, `realpath`, a folder listing with a non-following `lstat` per
// entry, and `unlink`, as synchronous functions over plain absolute paths; and the asynchronous
// `syncToStorage` of ADR-0035 §2 (`Os.open`, `Os.fstat`, `Os.fsync`, `Os.close`).
//
// - java.nio.file (API 26+, `minSdkVersion` 26) and, for `unlink`, `android.system.Os.unlink`: no
//   `java.io.File`, which turns errors into booleans, and no `Files.delete`, `Files.deleteIfExists`
//   or `File.delete`, which also remove an empty folder.
// - "No entry" is only `NoSuchFileException` (the JDK maps exactly ENOENT to it), and only `lstat`
//   returns null for it. Every other exception, and every exception of `realpath`, `list` and
//   `unlink`, throws `ERR_FILE_STAT`.
// - No error holds the path: JDK exceptions carry it as their message, so the only exception
//   thrown is `FileStatException`, with a fixed message, the exception's class name as diagnostic
//   (for an `ErrnoException` of `Os.unlink` the errno name, such as `EISDIR`) and no cause.
package expo.modules.storedfilestat

import android.system.ErrnoException
import android.system.Os
import android.system.OsConstants
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.FileDescriptor
import java.nio.file.Files
import java.nio.file.LinkOption
import java.nio.file.NoSuchFileException
import java.nio.file.Path
import java.nio.file.Paths
import java.nio.file.attribute.BasicFileAttributes

/** The code of every error this module throws; `index.ts` reads it. */
private const val ERROR_CODE = "ERR_FILE_STAT"

/** The diagnostic for a listed folder that `lstat` does not report as a folder, a link included. */
private const val NOT_A_DIRECTORY_DIAGNOSTIC = "ENOTDIR"

/** The largest magnitude a JS number holds exactly (2^53). */
private const val MAX_EXACT_JS_INTEGER = 1L shl 53

/** The diagnostic for a class without a simple name (an anonymous class). */
private const val ANONYMOUS_DIAGNOSTIC = "AnonymousThrowable"

/**
 * The only error this module throws. Its message is fixed apart from the diagnostic, a class name
 * such as `AccessDeniedException`; `index.ts` reads it from the `[diagnostic: …]` marker.
 */
internal class FileStatException(diagnostic: String) :
  CodedException(ERROR_CODE, "file stat failed [diagnostic: $diagnostic]", null)

/**
 * The local Expo module `StoredFileStat` (ADR-0015, extended by ADR-0026 point 5 and ADR-0035 §2).
 * Four synchronous functions and one asynchronous, nothing else; debug builds add the two functions
 * of the device self-test (ADR-0015 §7, #205).
 */
class StoredFileStatModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("StoredFileStat")

    Function("lstat") { path: String ->
      guarded { lstatEntry(path) }
    }

    Function("realpath") { path: String ->
      guarded { canonicalPath(path) }
    }

    Function("list") { path: String ->
      guarded { listEntries(path) }
    }

    Function("unlink") { path: String ->
      guarded { unlinkEntry(path) }
    }

    // ADR-0035 §2: asynchronous, so the flush to storage runs off the JavaScript thread. Expo
    // resolves a `Unit` result with `null`.
    AsyncFunction("syncToStorage") { filePath: String, topDirectory: String, expectedSize: Double ->
      guarded { syncFileToStorage(filePath, topDirectory, expectedSize) }
    }

    // The device self-test's cases: `src/debug/` defines them, the empty stub in `src/release/`
    // keeps release builds free of them.
    selfTestFunctions { appContext.cacheDirectory }
  }
}

/**
 * Runs [block] and lets only a [FileStatException] out: any other throwable becomes one with its
 * class name as diagnostic, never its message, which could hold the path. Internal, not private:
 * the debug-only self-test uses it. Not inline, so it may use this file's private constant.
 */
internal fun <T> guarded(block: () -> T): T =
  try {
    block()
  } catch (error: FileStatException) {
    throw error
  } catch (error: ErrnoException) {
    // `ErrnoException` names only the call and the errno, but its class name would hide which
    // errno it was; the errno name (`EISDIR`) is the diagnostic instead, as on iOS.
    throw FileStatException(errnoDiagnostic(error.errno))
  } catch (error: Throwable) {
    throw FileStatException(error.javaClass.simpleName.ifEmpty { ANONYMOUS_DIAGNOSTIC })
  }

/** `index.ts` refuses a NUL first; this is the second layer, as a native path would cut at it. */
private fun refuseNul(path: String) {
  if (path.contains('\u0000')) throw FileStatException("NUL")
}

/** The errno name of [errno] (`EISDIR`), or `ERRNO_<n>` if Android has none for it. */
private fun errnoDiagnostic(errno: Int): String = OsConstants.errnoName(errno) ?: "ERRNO_$errno"

/**
 * The entry at [path] itself as `{ type, size?, mtimeMs? }` (size and time only for a file), or
 * null only for `NoSuchFileException`.
 */
private fun lstatEntry(path: String): Map<String, Any>? {
  refuseNul(path)
  val attributes =
    try {
      lstatAttributes(Paths.get(path))
    } catch (error: NoSuchFileException) {
      return null
    }
  val type = entryType(attributes)
  if (type != "file") return mapOf("type" to type)
  // A JS number holds every size up to 2^53 exactly; home-core rejects anything else.
  val file = mutableMapOf<String, Any>("type" to type, "size" to attributes.size().toDouble())
  // Whole milliseconds since the epoch (ADR-0026 point 5); `toMillis()` truncates toward zero, so
  // a time before 1970 is rounded up by less than a millisecond. Left out when a JS number cannot
  // hold it exactly: the caller then keeps the file (ADR-0026 D5), and the backup keeps working.
  val mtimeMs = attributes.lastModifiedTime().toMillis()
  // A range, not `abs`: `toMillis()` saturates at `Long.MIN_VALUE`, whose `abs` stays negative.
  if (mtimeMs in -MAX_EXACT_JS_INTEGER..MAX_EXACT_JS_INTEGER) file["mtimeMs"] = mtimeMs.toDouble()
  return file
}

/** The attributes of the entry at [path] itself, never following a link. */
private fun lstatAttributes(path: Path): BasicFileAttributes =
  Files.readAttributes(path, BasicFileAttributes::class.java, LinkOption.NOFOLLOW_LINKS)

/** The `lstat` type name of an entry, as `index.ts` expects it. */
private fun entryType(attributes: BasicFileAttributes): String =
  when {
    attributes.isRegularFile -> "file"
    attributes.isDirectory -> "directory"
    attributes.isSymbolicLink -> "symlink"
    else -> "other"
  }

/**
 * The entries of the folder at [path] with their `lstat` types (ADR-0026 point 5). The folder
 * itself must be a folder by a non-following `lstat`, so a link in its place throws instead of
 * being followed by `Files.newDirectoryStream`; each entry is typed with `NOFOLLOW_LINKS`. The
 * stream never returns `.` or `..`. Every exception, `NoSuchFileException` included, throws.
 */
private fun listEntries(path: String): List<Map<String, String>> {
  refuseNul(path)
  val folder = Paths.get(path)
  if (!lstatAttributes(folder).isDirectory) throw FileStatException(NOT_A_DIRECTORY_DIAGNOSTIC)
  return Files.newDirectoryStream(folder).use { stream ->
    stream.map { entry ->
      mapOf("name" to entry.fileName.toString(), "type" to entryType(lstatAttributes(entry)))
    }
  }
}

/**
 * Removes the entry at [path] with `unlink(2)`: a file, or a link itself, never its target. A
 * folder fails (`EISDIR`) and stays; nothing recurses. Every error throws.
 */
private fun unlinkEntry(path: String) {
  refuseNul(path)
  Os.unlink(path)
}

/** The canonical absolute path of [path], every link resolved. Throws on every error. */
private fun canonicalPath(path: String): String {
  refuseNul(path)
  return Paths.get(path).toRealPath().toString()
}

/** The largest size a JS number holds exactly (`Number.MAX_SAFE_INTEGER`). */
private const val MAX_SAFE_SIZE = 9_007_199_254_740_991.0

/**
 * The flags of every `open` of [syncFileToStorage]. Never `OsConstants.O_CLOEXEC`: it exists only
 * since API 27, and reading it on API 26 (`minSdkVersion`) throws `NoSuchFieldError` (ADR-0035 §2).
 * `OsConstants` has no `O_DIRECTORY`; the `fstat` check covers it.
 */
private val SYNC_OPEN_FLAGS = OsConstants.O_RDONLY or OsConstants.O_NOFOLLOW

/**
 * Flushes the regular file at [filePath], whose size must be [expectedSize], and every folder
 * from its parent up to and including [topDirectory] to storage (ADR-0035 §2 "Native steps"):
 * 1. open the file with `O_RDONLY | O_NOFOLLOW`, `fstat` it (a regular file of [expectedSize]
 *    bytes), `fsync` it; its descriptor stays open until the folders are done;
 * 2. each folder: open with the same flags, `fstat` (a folder), `fsync`, close.
 *
 * Linux `fsync` also flushes the drive's cache, so there is no step like iOS's `F_FULLFSYNC`.
 * Only `Os.*` and `OsConstants` of API 21; no `FileChannel`, `FileOutputStream` or `java.io.File`.
 * Every error throws, a failed close too; `guarded` turns an `ErrnoException` into its errno name.
 */
private fun syncFileToStorage(filePath: String, topDirectory: String, expectedSize: Double) {
  refuseNul(filePath)
  refuseNul(topDirectory)
  val size = checkedSize(expectedSize)
  val folders = foldersUpTo(filePath, topDirectory)
  withDescriptor(filePath) { file ->
    val info = Os.fstat(file)
    if (!OsConstants.S_ISREG(info.st_mode)) throw FileStatException("NotRegularFile")
    if (info.st_size != size) throw FileStatException("SizeMismatch")
    Os.fsync(file)
    for (folder in folders) {
      withDescriptor(folder) { directory ->
        if (!OsConstants.S_ISDIR(Os.fstat(directory).st_mode)) {
          throw FileStatException("NotDirectory")
        }
        Os.fsync(directory)
      }
    }
  }
}

/**
 * [expectedSize] as a file size: a whole number from 0 to `Number.MAX_SAFE_INTEGER`. `index.ts`
 * refuses anything else first; `NaN` fails every comparison and is refused here too.
 */
private fun checkedSize(expectedSize: Double): Long {
  if (!(expectedSize >= 0.0 && expectedSize <= MAX_SAFE_SIZE && expectedSize == Math.floor(expectedSize))) {
    throw FileStatException("InvalidSize")
  }
  return expectedSize.toLong()
}

/**
 * The folders from the parent of [filePath] up to and including [topDirectory], nearest first.
 * `index.ts` checks first that [filePath] starts with `topDirectory + "/"`; this check keeps the
 * walk bounded whatever arrives: as `filePath[topDirectory.length]` is a `/`, the backward search
 * never ends below it, and the last folder is [topDirectory].
 */
private fun foldersUpTo(filePath: String, topDirectory: String): List<String> {
  if (filePath.length <= topDirectory.length + 1 || !filePath.startsWith("$topDirectory/")) {
    throw FileStatException("OutsideTopDirectory")
  }
  val folders = mutableListOf<String>()
  var end = filePath.length
  while (end > topDirectory.length) {
    end = filePath.lastIndexOf('/', end - 1)
    folders.add(filePath.substring(0, end))
  }
  return folders
}

/**
 * Opens [path] with [SYNC_OPEN_FLAGS], runs [block] on the descriptor and closes it on every way
 * out. A failed close after [block] succeeded throws; after [block] threw, its error is kept and
 * the close is only attempted.
 */
private fun withDescriptor(path: String, block: (FileDescriptor) -> Unit) {
  val descriptor = Os.open(path, SYNC_OPEN_FLAGS, 0)
  var succeeded = false
  try {
    block(descriptor)
    succeeded = true
  } finally {
    if (succeeded) {
      Os.close(descriptor)
    } else {
      closeAfterFailure(descriptor)
    }
  }
}

/** Closes [descriptor] after an earlier error, which is the one reported. */
private fun closeAfterFailure(descriptor: FileDescriptor) {
  try {
    Os.close(descriptor)
  } catch (ignored: ErrnoException) {
    // The earlier error explains the failure; this one would only hide it.
  }
}
