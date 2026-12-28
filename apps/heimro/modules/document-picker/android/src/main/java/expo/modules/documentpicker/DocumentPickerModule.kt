// Opens the file dialog of the system and copies the picked file into the cache of the app
// (ADR-0044, "Allowed use" and "Fallback").
//
// - One file, no type filter. The copy is `<cache>/DocumentPicker/<uuid>.bin`: the name of the
//   picked file is never asked for, so it cannot choose the path.
// - Another app may answer the dialog. A URI of Heimro's own providers is refused, and a copy stops
//   before the free storage falls below a reserve, so an endless stream cannot fill the device.
// - The read access ends with the activity that got the result; it is not made to last.
// - The dialog belongs to the main thread, the copy runs on a background thread of its own. It is
//   not run on Expo's module queue, where it would block every other module.
// - No error holds a path, URI or file name: the only exception is `DocumentPickerException`, with a
//   fixed code, a fixed message and no cause.
// - Nothing here opens a connection, asks for a permission or writes a log. A file of a cloud
//   provider is downloaded by that provider's app.
package expo.modules.documentpicker

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.ContentResolver
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.system.ErrnoException
import android.system.Os
import android.system.OsConstants
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.FileDescriptor
import java.io.IOException
import java.io.InputStream
import java.util.UUID
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

/** The codes of every error this module throws; `index.ts` reads them. */
private const val NO_PICKER = "ERR_DOCUMENT_PICKER_NO_PICKER"
private const val BUSY = "ERR_DOCUMENT_PICKER_BUSY"
private const val UNREADABLE = "ERR_DOCUMENT_PICKER_UNREADABLE"
private const val STORAGE_FULL = "ERR_DOCUMENT_PICKER_STORAGE_FULL"
private const val FAILED = "ERR_DOCUMENT_PICKER_FAILED"

/** The folder of the copies in the cache, and the fixed ending of their names. The same in Swift. */
private const val COPIES_FOLDER = "DocumentPicker"
private const val COPY_ENDING = ".bin"

/** Marks the result of our dialog. Below 0x10000, where Expo's own request codes begin. */
private const val PICK_REQUEST_CODE = 0x4844

/** The one buffer of a copy: the memory it needs, whatever the size of the file. */
private const val COPY_BUFFER_SIZE = 64 * 1024

/** The free storage a copy leaves at least: `STORAGE_RESERVE_BYTES` of home-core (ADR-0012 §7). */
private const val STORAGE_RESERVE_BYTES = 200_000_000L

/** The only error this module throws. */
internal class DocumentPickerException(code: String) :
  CodedException(code, "document picker failed", null)

/** The local Expo module `DocumentPicker` (ADR-0044). One function, nothing else. */
class DocumentPickerModule : Module() {
  /** The promise of the dialog on screen; read and written on the main thread only. */
  private var openDialog: Promise? = null

  override fun definition() = ModuleDefinition {
    Name("DocumentPicker")

    // Resolves with the path of the copy, or with null if the user cancelled.
    AsyncFunction("pickDocument") { promise: Promise ->
      showDialog(promise)
    }.runOnQueue(Queues.MAIN)

    OnActivityResult { _, result ->
      if (result.requestCode == PICK_REQUEST_CODE) onDialogClosed(result.resultCode, result.data)
    }

    // An activity that the system recreates still gets its result. One that is finished never does,
    // so without this the dialog would count as open until the process ends.
    OnActivityDestroys {
      if (appContext.currentActivity?.isFinishing != false) takeOpenDialog()?.resolve()
    }
  }

  private fun showDialog(promise: Promise) {
    if (openDialog != null) {
      promise.reject(DocumentPickerException(BUSY))
      return
    }
    val activity = appContext.currentActivity
    if (activity == null) {
      promise.reject(DocumentPickerException(FAILED))
      return
    }
    val intent =
      Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*")
    openDialog = promise
    try {
      activity.startActivityForResult(intent, PICK_REQUEST_CODE)
    } catch (error: ActivityNotFoundException) {
      takeOpenDialog()?.reject(DocumentPickerException(NO_PICKER))
    } catch (error: Throwable) {
      takeOpenDialog()?.reject(DocumentPickerException(FAILED))
    }
  }

  /** Returns the promise of the open dialog, which is then no longer open. */
  private fun takeOpenDialog(): Promise? = openDialog.also { openDialog = null }

  /**
   * The dialog is closed, so the next one may open even while this copy runs: a slow provider must
   * not block another screen.
   */
  private fun onDialogClosed(resultCode: Int, data: Intent?) {
    // No promise: the process was restarted meanwhile, and nobody waits.
    val promise = takeOpenDialog() ?: return
    if (resultCode == Activity.RESULT_CANCELED) {
      promise.resolve()
      return
    }
    val uri = data?.data
    val context = appContext.reactContext
    if (uri == null || context == null) {
      promise.reject(DocumentPickerException(FAILED))
      return
    }
    // `Dispatchers.IO`; cancelled when the JavaScript runtime ends.
    appContext.backgroundCoroutineScope.launch {
      try {
        promise.resolve(copyToCache(context, uri) { isActive })
      } catch (error: DocumentPickerException) {
        promise.reject(error)
      } catch (error: Throwable) {
        promise.reject(DocumentPickerException(FAILED))
      }
    }
  }
}

/**
 * Copies the document at [uri] to a new file in `<cache>/DocumentPicker/` and returns its path. On
 * every error, and as soon as [isWanted] is false, the unfinished copy is deleted again. A provider
 * may end its stream early without an error, so whoever uses the copy checks its content.
 */
private fun copyToCache(context: Context, uri: Uri, isWanted: () -> Boolean): String {
  // A `file://` URI would be opened with the rights of this app, not with those of the sender.
  if (uri.scheme != ContentResolver.SCHEME_CONTENT) throw DocumentPickerException(UNREADABLE)
  // So would a file of our own providers, although other apps cannot open it.
  val authority = uri.authority ?: throw DocumentPickerException(UNREADABLE)
  if (isOwnAuthority(context.packageName, authority)) throw DocumentPickerException(UNREADABLE)
  val input = openDocument(context, uri)
  try {
    val folder = "${context.cacheDir.path}/$COPIES_FOLDER"
    val path = "$folder/${UUID.randomUUID()}$COPY_ENDING"
    val output =
      writing {
        createFolder(folder)
        // Exclusive, follows nothing. Never `O_CLOEXEC` of `OsConstants`: it exists only since API
        // 27 (`minSdkVersion` is 26).
        Os.open(
          path,
          OsConstants.O_WRONLY or OsConstants.O_CREAT or OsConstants.O_EXCL or
            OsConstants.O_NOFOLLOW,
          OsConstants.S_IRUSR or OsConstants.S_IWUSR,
        )
      }
    var isOpen = true
    var isComplete = false
    try {
      copyAll(input, output, isWanted)
      isOpen = false
      writing { Os.close(output) }
      if (!isWanted()) throw DocumentPickerException(FAILED)
      isComplete = true
    } finally {
      if (isOpen) ignoringErrno { Os.close(output) }
      if (!isComplete) ignoringErrno { Os.unlink(path) }
    }
    return path
  } finally {
    // Not `use`: its error would report a complete copy as failed, and the copy would stay.
    try {
      input.close()
    } catch (ignored: IOException) {
      // Everything was read, or an earlier error is already on its way out.
    }
  }
}

/**
 * Whether [authority] belongs to a provider of this app. Each of them, also those of the Expo
 * packages, has the package name as its authority, or begins with it and a dot. Android drops a user
 * id in front (`<userId>@`, up to the last `@`) before it looks up the provider; so does this check.
 */
private fun isOwnAuthority(packageName: String, authority: String): Boolean {
  val provider = authority.substringAfterLast('@')
  return provider == packageName || provider.startsWith("$packageName.")
}

/** Opens the document. Throws `UNREADABLE` on every error, for example a cloud file offline. */
private fun openDocument(context: Context, uri: Uri): InputStream =
  try {
    context.contentResolver.openInputStream(uri)
  } catch (error: Throwable) {
    null
  } ?: throw DocumentPickerException(UNREADABLE)

/** Creates the folder at [path] if it is missing. A link or a file in its place throws. */
private fun createFolder(path: String) {
  try {
    Os.mkdir(path, OsConstants.S_IRWXU)
  } catch (error: ErrnoException) {
    if (error.errno != OsConstants.EEXIST) throw error
  }
  if (!OsConstants.S_ISDIR(Os.lstat(path).st_mode)) throw DocumentPickerException(FAILED)
}

/** Copies [input] to its end into [output] through one buffer, as long as [isWanted]. */
private fun copyAll(input: InputStream, output: FileDescriptor, isWanted: () -> Boolean) {
  val buffer = ByteArray(COPY_BUFFER_SIZE)
  while (true) {
    if (!isWanted()) throw DocumentPickerException(FAILED)
    val count =
      try {
        input.read(buffer)
      } catch (error: Throwable) {
        throw DocumentPickerException(UNREADABLE)
      }
    if (count < 0) return
    writing {
      requireFreeSpace(output, count)
      writeAll(output, buffer, count)
    }
  }
}

/**
 * Throws `STORAGE_FULL` if writing [count] more bytes to [output] would leave less than the reserve.
 * Asked before every write, because the size a provider reports proves nothing and its stream may
 * never end.
 */
private fun requireFreeSpace(output: FileDescriptor, count: Int) {
  val space = Os.fstatvfs(output)
  val freeBytes = space.f_bavail * space.f_frsize
  if (freeBytes - count < STORAGE_RESERVE_BYTES) throw DocumentPickerException(STORAGE_FULL)
}

/** Writes the first [count] bytes of [bytes]: continues after a short write, retries on `EINTR`. */
private fun writeAll(output: FileDescriptor, bytes: ByteArray, count: Int) {
  var offset = 0
  while (offset < count) {
    val written =
      try {
        Os.write(output, bytes, offset, count - offset)
      } catch (error: ErrnoException) {
        if (error.errno == OsConstants.EINTR) continue
        throw error
      }
    // Never 0 for a regular file; looping on it would never end.
    if (written <= 0) throw DocumentPickerException(FAILED)
    offset += written
  }
}

/** Runs [block], which writes to the cache, and turns an errno into one of the fixed codes. */
private fun <T> writing(block: () -> T): T =
  try {
    block()
  } catch (error: ErrnoException) {
    val isFull = error.errno == OsConstants.ENOSPC || error.errno == OsConstants.EDQUOT
    throw DocumentPickerException(if (isFull) STORAGE_FULL else FAILED)
  }

/** Runs [block] while another error is already on its way out, which is the one reported. */
private fun ignoringErrno(block: () -> Unit) {
  try {
    block()
  } catch (ignored: ErrnoException) {
    // A copy that could not be deleted stays in the folder that the clean-up empties.
  }
}
