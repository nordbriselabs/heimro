// Hands the one-time copy of a PDF to a PDF app on Android and takes the read access back
// (ADR-0060 §5).
//
// - The path check comes before anything else. It accepts only a regular file of a fixed name in
//   `<cache>/document-out/<32 hex>/` and never follows a link on the way there.
// - The other app gets read access to the one URI of the module's own provider, and nothing more.
//   The module looks up no installed apps.
// - No error holds a path or URI: the only exception thrown is `DocumentViewerException`, with a
//   fixed code, a fixed message and no cause.
// - Nothing here reads the PDF's bytes, opens a connection or asks for a permission.
package expo.modules.documentviewer

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.system.Os
import android.system.OsConstants
import androidx.core.content.FileProvider
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.nio.file.Paths

/** The codes of every error this module throws; `index.ts` reads them. */
private const val NO_VIEWER = "ERR_DOCUMENT_VIEWER_NO_VIEWER"
private const val REFUSED_PATH = "ERR_DOCUMENT_VIEWER_REFUSED_PATH"
private const val FAILED = "ERR_DOCUMENT_VIEWER_FAILED"

private const val PDF_TYPE = "application/pdf"

/** The folder of the copies in the cache, and the `name` of its entry in the paths XML. */
private const val COPIES_FOLDER = "document-out"

/** The random folder name: 32 lower-case hex characters. */
private val COPY_FOLDER_NAME = Regex("[0-9a-f]{32}")

/** The fixed names of a PDF copy (ADR-0060 §6). Append-only, the same list as in Swift. */
private val PDF_NAMES =
  setOf(
    "Heimro-Angebot.pdf",
    "Heimro-Vertrag.pdf",
    "Heimro-Rechnung.pdf",
    "Heimro-Anleitung.pdf",
    "Heimro-Dokument.pdf",
  )

/** The only error this module throws. */
internal class DocumentViewerException(code: String) :
  CodedException(code, "document viewer failed", null)

/** The local Expo module `DocumentViewer` (ADR-0060 §5). Two functions, nothing else. */
class DocumentViewerModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("DocumentViewer")

    AsyncFunction("openPdf") { path: String ->
      failingWith(FAILED) { openPdf(path) }
    }

    Function("revokeGrants") {
      failingWith(FAILED) { revokeGrants() }
    }
  }

  private fun openPdf(path: String) {
    val context = requireContext()
    val copy = failingWith(REFUSED_PATH) { checkedCopy(context, path) }
    // Without an activity nothing is started: the user tapped "open" in one.
    val activity = appContext.currentActivity ?: throw DocumentViewerException(FAILED)
    val uri = FileProvider.getUriForFile(context, authorityOf(context), File(copy))
    val intent =
      Intent(Intent.ACTION_VIEW)
        .setDataAndType(uri, PDF_TYPE)
        .setFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    // The provider opens the file by its path, so its type is read once more right before.
    failingWith(REFUSED_PATH) { requireRegularFile(copy) }
    // Last, so the time in which the app can still go to the background is short.
    if (!isResumed(activity)) throw DocumentViewerException(FAILED)
    try {
      activity.startActivity(intent)
    } catch (error: ActivityNotFoundException) {
      throw DocumentViewerException(NO_VIEWER)
    }
  }

  /**
   * Ends every read access to every copy. The system matches the given URI and all URIs below it,
   * so the root of the provider's one path covers them all, also those of an earlier run.
   */
  private fun revokeGrants() {
    val context = requireContext()
    val root =
      Uri.Builder()
        .scheme("content")
        .authority(authorityOf(context))
        .appendPath(COPIES_FOLDER)
        .build()
    context.revokeUriPermission(root, Intent.FLAG_GRANT_READ_URI_PERMISSION)
  }

  private fun requireContext(): Context =
    appContext.reactContext ?: throw DocumentViewerException(FAILED)
}

/**
 * Whether [activity] is in front. `currentActivity` alone does not say so: it stays set while the app
 * is paused. An activity without a lifecycle counts as not in front.
 */
private fun isResumed(activity: Activity): Boolean =
  (activity as? LifecycleOwner)?.lifecycle?.currentState?.isAtLeast(Lifecycle.State.RESUMED) == true

/** The module's own authority, as its manifest declares it. */
private fun authorityOf(context: Context): String = "${context.packageName}.documentviewer"

/**
 * Runs [block] and lets only a [DocumentViewerException] out: any other throwable becomes one with
 * [code], never its message, which could hold the path or URI.
 */
private fun <T> failingWith(code: String, block: () -> T): T =
  try {
    block()
  } catch (error: DocumentViewerException) {
    throw error
  } catch (error: Throwable) {
    throw DocumentViewerException(code)
  }

private fun refuse(): Nothing = throw DocumentViewerException(REFUSED_PATH)

/**
 * The real path of the PDF copy at [path], or throws (ADR-0060 §5, "The native path check"): [path]
 * is `…/document-out/<32 hex>/<fixed name>`, absolute, without NUL and without an empty, `.` or `..`
 * segment; both folders are folders and no links; the real path of the inner one is
 * `realpath(<cache>)/document-out/<32 hex>`; the file opens without following a link and is regular.
 */
private fun checkedCopy(context: Context, path: String): String {
  if (!path.startsWith('/') || path.contains('\u0000')) refuse()
  val segments = path.substring(1).split('/')
  if (segments.any { it.isEmpty() || it == "." || it == ".." }) refuse()
  if (segments.size < 3) refuse()
  val (copiesFolder, folderName, fileName) = segments.takeLast(3)
  if (copiesFolder != COPIES_FOLDER) refuse()
  if (!COPY_FOLDER_NAME.matches(folderName)) refuse()
  if (fileName !in PDF_NAMES) refuse()

  val folder = path.removeSuffix("/$fileName")
  requireDirectory(folder.removeSuffix("/$folderName"))
  requireDirectory(folder)
  // The cache folder of the context is the one the provider's `<cache-path>` stands for.
  val expectedFolder = "${realPath(context.cacheDir.path)}/$COPIES_FOLDER/$folderName"
  if (realPath(folder) != expectedFolder) refuse()

  val file = "$expectedFolder/$fileName"
  // Before the open, which would wait for a writer if the entry were a pipe.
  requireRegularFile(file)
  // Never `O_CLOEXEC` of `OsConstants`: it exists only since API 27 (`minSdkVersion` is 26).
  val descriptor = Os.open(file, OsConstants.O_RDONLY or OsConstants.O_NOFOLLOW, 0)
  try {
    if (!OsConstants.S_ISREG(Os.fstat(descriptor).st_mode)) refuse()
  } finally {
    Os.close(descriptor)
  }
  return file
}

/** Throws unless the entry at [path] itself is a folder, not a link to one. */
private fun requireDirectory(path: String) {
  if (!OsConstants.S_ISDIR(Os.lstat(path).st_mode)) refuse()
}

/** Throws unless the entry at [path] itself is a regular file, not a link to one. */
private fun requireRegularFile(path: String) {
  if (!OsConstants.S_ISREG(Os.lstat(path).st_mode)) refuse()
}

/** The canonical absolute path of [path], every link resolved. Throws on every error. */
private fun realPath(path: String): String = Paths.get(path).toRealPath().toString()
