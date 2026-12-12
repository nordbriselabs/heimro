// The native side of the `FileStat` port on Android (ADR-0015, sections 2 and 3): `lstat` without
// following links and `realpath`, as synchronous functions over plain absolute paths.
//
// - java.nio.file only (API 26+, `minSdkVersion` 26): no `java.io.File`, which turns errors into
//   booleans.
// - "No entry" is only `NoSuchFileException` (the JDK maps exactly ENOENT to it), and only `lstat`
//   returns null for it. Every other exception, and every exception of `realpath`, throws
//   `ERR_FILE_STAT`.
// - No error holds the path: JDK exceptions carry it as their message, so the only exception
//   thrown is `FileStatException`, with a fixed message, the exception's class name as diagnostic
//   and no cause.
package expo.modules.storedfilestat

import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.nio.file.Files
import java.nio.file.LinkOption
import java.nio.file.NoSuchFileException
import java.nio.file.Paths
import java.nio.file.attribute.BasicFileAttributes

/** The code of every error this module throws; `index.ts` reads it. */
private const val ERROR_CODE = "ERR_FILE_STAT"

/** The diagnostic for a class without a simple name (an anonymous class). */
private const val ANONYMOUS_DIAGNOSTIC = "AnonymousThrowable"

/**
 * The only error this module throws. Its message is fixed apart from the diagnostic, a class name
 * such as `AccessDeniedException`; `index.ts` reads it from the `[diagnostic: …]` marker.
 */
internal class FileStatException(diagnostic: String) :
  CodedException(ERROR_CODE, "file stat failed [diagnostic: $diagnostic]", null)

/**
 * The local Expo module `StoredFileStat` (ADR-0015). Two synchronous functions, nothing else; debug
 * builds add the two functions of the device self-test (ADR-0015 §7, #205).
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
  } catch (error: Throwable) {
    throw FileStatException(error.javaClass.simpleName.ifEmpty { ANONYMOUS_DIAGNOSTIC })
  }

/** `index.ts` refuses a NUL first; this is the second layer, as a native path would cut at it. */
private fun refuseNul(path: String) {
  if (path.contains('\u0000')) throw FileStatException("NUL")
}

/** The entry at [path] itself as `{ type, size? }`, or null only for `NoSuchFileException`. */
private fun lstatEntry(path: String): Map<String, Any>? {
  refuseNul(path)
  val attributes =
    try {
      Files.readAttributes(
        Paths.get(path),
        BasicFileAttributes::class.java,
        LinkOption.NOFOLLOW_LINKS,
      )
    } catch (error: NoSuchFileException) {
      return null
    }
  return when {
    // A JS number holds every size up to 2^53 exactly; home-core rejects anything else.
    attributes.isRegularFile -> mapOf("type" to "file", "size" to attributes.size().toDouble())
    attributes.isDirectory -> mapOf("type" to "directory")
    attributes.isSymbolicLink -> mapOf("type" to "symlink")
    else -> mapOf("type" to "other")
  }
}

/** The canonical absolute path of [path], every link resolved. Throws on every error. */
private fun canonicalPath(path: String): String {
  refuseNul(path)
  return Paths.get(path).toRealPath().toString()
}
