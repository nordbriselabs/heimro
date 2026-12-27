// The native side of the `FileTree` port on Android (ADR-0015, sections 2 and 3; ADR-0026 point 5):
// `lstat` without following links, `realpath`, a folder listing with a non-following `lstat` per
// entry, `unlink`, and the delete of an empty folder (#572), as synchronous functions over plain
// absolute paths; and the asynchronous `syncToStorage` of ADR-0035 §2 (`Os.open`, `Os.fstat`,
// `Os.fsync`, `Os.close`) and `copyNewFile` of ADR-0060 §3 (`Os.open`, `Os.fstat`, `Os.read`,
// `Os.write`, `Os.close`).
//
// - java.nio.file (API 26+, `minSdkVersion` 26) and, for `unlink`, `android.system.Os.unlink`: no
//   `java.io.File`, which turns errors into booleans, and no `Files.delete`, `Files.deleteIfExists`
//   or `File.delete`, which also remove an empty folder. An empty folder goes only through
//   `removeEmptyDirectory` (`android.system.Os.remove`).
// - "No entry" is only `NoSuchFileException` (the JDK maps exactly ENOENT to it), and only `lstat`
//   returns null for it. Every other exception, and every exception of `realpath`, `list`, `unlink`
//   and `removeEmptyDirectory`, throws `ERR_FILE_STAT`.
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

/** The diagnostic for a folder to list or remove that `lstat` reports as no folder, a link included. */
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
 * The local Expo module `StoredFileStat` (ADR-0015, extended by ADR-0026 point 5). Five synchronous
 * functions, plus `createDirectory` and the asynchronous `writeNewFile` of ADR-0040, the
 * asynchronous `copyNewFile` of ADR-0060 §3 and `syncToStorage` of ADR-0035 §2; debug builds add
 * the functions of the device self-tests (ADR-0015 §7, #205; ADR-0040 §5).
 */
class StoredFileStatModule : Module() {
  // #351: counts this JavaScript runtime. Not in `OnCreate`: on Android, JavaScript may use the
  // modules before that event is posted.
  init {
    JavaScriptRuntimeCount.add()
  }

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

    Function("removeEmptyDirectory") { path: String ->
      guarded { removeEmptyDirectoryEntry(path) }
    }

    // ADR-0040: the writing functions of the live `StoredFileWrites` port.
    Function("createDirectory") { path: String ->
      guarded { createDirectoryEntry(path) }
    }

    // The `ByteArray` is converted from the JS `Uint8Array` before the call, as a copy in Java
    // memory, so a change of the JS array during the write cannot change what is written.
    AsyncFunction("writeNewFile") { path: String, bytes: ByteArray ->
      guarded { writeNewFileEntry(path, bytes) }
    }

    // ADR-0060 §3: only the two paths and the size cross the bridge, never the file's bytes.
    AsyncFunction("copyNewFile") { sourcePath: String, destinationPath: String, expectedSize: Double ->
      guarded { copyNewFileEntry(sourcePath, destinationPath, expectedSize) }
    }

    // ADR-0035 §2: asynchronous, so the flush to storage runs off the JavaScript thread. Expo
    // resolves a `Unit` result with `null`.
    AsyncFunction("syncToStorage") { filePath: String, topDirectory: String, expectedSize: Double ->
      guarded { syncFileToStorage(filePath, topDirectory, expectedSize) }
    }

    // ADR-0046 §5: the restart latch, in release builds too. No path, no file. Deliberately no
    // `OnDestroy` that resets it: it has to outlive the JavaScript runtime.
    Function("acquireRestoreLatch") {
      RestoreLatch.acquire()
    }

    Function("releaseRestoreLatch") {
      RestoreLatch.release()
    }

    // #351: how many JavaScript runtimes this process has had, this one included.
    Function("countJavaScriptRuntimes") {
      JavaScriptRuntimeCount.current()
    }

    // The device self-test's cases: `src/debug/` defines them, the empty stub in `src/release/`
    // keeps release builds free of them.
    selfTestFunctions { appContext.cacheDirectory }
    writeSelfTestFunctions { appContext.cacheDirectory }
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

/**
 * Removes the empty folder at [path] (ADR-0026 point 5, #572) with `Os.remove`, as
 * `android.system.Os` has no `rmdir`. `remove(3)` is `unlink(2)` and, for a folder, `rmdir(2)`: it
 * never recurses, so a folder with entries fails (`ENOTEMPTY`) and keeps them all, and it never
 * follows a link in the last component.
 *
 * It would remove a file or a link itself too, so a non-following `lstat` refuses anything but a
 * folder first (`ENOTDIR`). What takes the folder's place between the two calls is removed itself if
 * it is a file or a link, but never a link's target. Every error throws.
 */
private fun removeEmptyDirectoryEntry(path: String) {
  refuseNul(path)
  if (!lstatAttributes(Paths.get(path)).isDirectory) {
    throw FileStatException(NOT_A_DIRECTORY_DIAGNOSTIC)
  }
  Os.remove(path)
}

/** The canonical absolute path of [path], every link resolved. Throws on every error. */
private fun canonicalPath(path: String): String {
  refuseNul(path)
  return Paths.get(path).toRealPath().toString()
}

// --- Writing stored files (ADR-0040 §2) ---
//
// Only `android.system.Os` and `OsConstants` of API 21: no `java.io.File`, `FileOutputStream` or
// `FileChannel`, and never `OsConstants.O_CLOEXEC`, which exists from API 27 only (`minSdkVersion`
// is 26). An `ErrnoException` leaves through `guarded` with its errno name (`EEXIST`).

/** rwx for the owner only (`0700`): the mode of a folder `createDirectory` creates. */
private val NEW_DIRECTORY_MODE = OsConstants.S_IRWXU

/** rw for the owner only (`0600`): the mode of a file `writeNewFile` creates. */
private val NEW_FILE_MODE = OsConstants.S_IRUSR or OsConstants.S_IWUSR

/**
 * Exclusive create that follows nothing: with `O_CREAT | O_EXCL` any entry at the path – a file, a
 * folder, a link, a dangling link – fails with `EEXIST`; `O_NOFOLLOW` states the intent once more.
 */
private val NEW_FILE_FLAGS =
  OsConstants.O_WRONLY or OsConstants.O_CREAT or OsConstants.O_EXCL or OsConstants.O_NOFOLLOW

/**
 * Creates the single folder at [path] with `mkdir(2)`, mode `0700`. Not recursive. `mkdir` never
 * follows a link in the last component: any entry at [path] gives `EEXIST`, which throws.
 */
private fun createDirectoryEntry(path: String) {
  refuseNul(path)
  Os.mkdir(path, NEW_DIRECTORY_MODE)
}

/**
 * Creates a new regular file at [path] and writes all of [bytes] to it, on one descriptor that is
 * closed on every way out: exclusive `open` ([NEW_FILE_FLAGS], mode `0600`), every byte written,
 * `fstat` (a regular file of `bytes.size` bytes), `close` (its error throws). No `fsync`:
 * `syncToStorage` makes the file durable. On failure after the `open` the partial file stays; this
 * code never deletes anything.
 */
private fun writeNewFileEntry(path: String, bytes: ByteArray) {
  refuseNul(path)
  val descriptor = Os.open(path, NEW_FILE_FLAGS, NEW_FILE_MODE)
  try {
    writeAll(descriptor, bytes)
    checkWrittenFile(descriptor, bytes.size)
  } catch (error: Throwable) {
    closeAfterFailure(descriptor)
    throw error
  }
  Os.close(descriptor)
}

/**
 * Writes the first [count] bytes of [bytes], by default all, to [descriptor]: continues after a
 * short write and retries on `EINTR`; every other error throws. Zero bytes write nothing.
 */
private fun writeAll(descriptor: FileDescriptor, bytes: ByteArray, count: Int = bytes.size) {
  var offset = 0
  while (offset < count) {
    val written =
      try {
        Os.write(descriptor, bytes, offset, count - offset)
      } catch (error: ErrnoException) {
        if (error.errno == OsConstants.EINTR) continue
        throw error
      }
    // `write` of more than zero bytes to a regular file never returns 0; looping on it would never
    // end.
    if (written <= 0) throw FileStatException("ShortWrite")
    offset += written
  }
}

/** `fstat(2)` of the written descriptor: a regular file of exactly [expectedSize] bytes, or throws. */
private fun checkWrittenFile(descriptor: FileDescriptor, expectedSize: Int) {
  checkRegularFile(descriptor, expectedSize.toLong())
}

/** `fstat(2)` of [descriptor]: a regular file of exactly [expectedSize] bytes, or throws. */
private fun checkRegularFile(descriptor: FileDescriptor, expectedSize: Long) {
  val info = Os.fstat(descriptor)
  if (!OsConstants.S_ISREG(info.st_mode)) throw FileStatException("NotRegularFile")
  if (info.st_size != expectedSize) throw FileStatException("SizeMismatch")
}

/** Closes [descriptor] after an earlier error, which is the one reported; its own error is not. */
private fun closeAfterFailure(descriptor: FileDescriptor) {
  try {
    Os.close(descriptor)
  } catch (ignored: ErrnoException) {
    // The descriptor counts as closed either way; the earlier error says what went wrong.
  }
}

// --- Copying into a stored file (ADR-0060 §3) ---
//
// The calls and limits of "Writing stored files" above, plus `Os.read` (API 21). No
// `FileInputStream`.

/**
 * The one buffer of `copyNewFile`, 64 KiB: the memory a copy needs, whatever the size of the file.
 */
private const val COPY_BUFFER_SIZE = 64 * 1024

/**
 * Creates a new regular file at [destinationPath] and copies the regular file at [sourcePath],
 * whose size must be [expectedSize], into it. Each descriptor is closed on every way out
 * ([withDescriptor]); a failed close throws.
 *
 * 1. The source: `open` with `O_RDONLY | O_NOFOLLOW`, so a link at the path throws (`ELOOP`);
 *    `fstat`: anything but a regular file of [expectedSize] bytes throws, before anything is
 *    created.
 * 2. The destination: `open` as [writeNewFileEntry] does, exclusive and following nothing.
 * 3. The copy ([copyAll]), then `fstat` of the destination: a regular file of [expectedSize]
 *    bytes. A source that ended early shows here.
 *
 * A link in a parent folder of either path is the file service's to rule out (ADR-0040 §2 step 1).
 * No `fsync`: `syncToStorage` makes the file durable. On failure after the second `open` the
 * partial file stays; this code never deletes anything.
 */
private fun copyNewFileEntry(sourcePath: String, destinationPath: String, expectedSize: Double) {
  refuseNul(sourcePath)
  refuseNul(destinationPath)
  val size = checkedSize(expectedSize)
  withDescriptor(sourcePath, READ_FLAGS) { source ->
    checkRegularFile(source, size)
    withDescriptor(destinationPath, NEW_FILE_FLAGS, NEW_FILE_MODE) { destination ->
      copyAll(source, destination, size)
      checkRegularFile(destination, size)
    }
  }
}

/**
 * Copies [source] to its end into [destination] through one buffer: continues after a short read
 * or write and retries on `EINTR`; every other error throws. Reads until `read` reports the end
 * (0 bytes), so a source that grew after its `fstat` is noticed: more than [size] bytes throw, and
 * none of the bytes beyond [size] are written.
 */
private fun copyAll(source: FileDescriptor, destination: FileDescriptor, size: Long) {
  val buffer = ByteArray(COPY_BUFFER_SIZE)
  var remaining = size
  while (true) {
    val count =
      try {
        Os.read(source, buffer, 0, buffer.size)
      } catch (error: ErrnoException) {
        if (error.errno == OsConstants.EINTR) continue
        throw error
      }
    if (count <= 0) return
    if (count > remaining) throw FileStatException("SourceTooLong")
    writeAll(destination, buffer, count)
    remaining -= count
  }
}

// --- Syncing stored files (ADR-0035 §2) ---

/** The largest size a JS number holds exactly (`Number.MAX_SAFE_INTEGER`). */
private const val MAX_SAFE_SIZE = 9_007_199_254_740_991.0

/**
 * The flags of every `open` of [syncFileToStorage] and of the source of [copyNewFileEntry]. Never
 * `OsConstants.O_CLOEXEC`: it exists only since API 27, and reading it on API 26 (`minSdkVersion`)
 * throws `NoSuchFieldError` (ADR-0035 §2). `OsConstants` has no `O_DIRECTORY`; the `fstat` check
 * covers it.
 */
private val READ_FLAGS = OsConstants.O_RDONLY or OsConstants.O_NOFOLLOW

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
 * Opens [path] with [flags], runs [block] on the descriptor and closes it on every way out. A
 * failed close after [block] succeeded throws; after [block] threw, its error is kept and the close
 * is only attempted. [mode] is the mode of a file created with `O_CREAT`; without that flag `open`
 * ignores it.
 */
private fun withDescriptor(
  path: String,
  flags: Int = READ_FLAGS,
  mode: Int = 0,
  block: (FileDescriptor) -> Unit,
) {
  val descriptor = Os.open(path, flags, mode)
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

/**
 * The restart latch (ADR-0046 §5): one boolean in process memory, never stored. An `object`, not
 * part of the module, so a JavaScript reload keeps it and only the end of the process frees it.
 * [held] is read and written only under the object's lock (`@Synchronized`).
 */
private object RestoreLatch {
  private var held = false

  /** Takes the latch. False if it is already held; nothing changes then. */
  @Synchronized
  fun acquire(): Boolean {
    if (held) return false
    held = true
    return true
  }

  /** Releases the latch. Releasing a free latch does nothing. */
  @Synchronized
  fun release() {
    held = false
  }
}
