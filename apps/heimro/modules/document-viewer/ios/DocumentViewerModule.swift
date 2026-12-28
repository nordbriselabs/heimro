// Shows the one-time copy of a PDF in Quick Look (ADR-0060 §5).
//
// - The path check comes before anything else. It accepts only a regular file of a fixed name in
//   `<cache>/document-out/<32 hex>/` and never follows a link on the way there.
// - Quick Look gets the file URL of that copy; editing stays off.
// - No error holds a path: the only exception thrown is `DocumentViewerException`, with a fixed
//   code, a fixed reason and no cause.
// - Nothing here reads the PDF's bytes or opens a connection. There is no `revokeGrants` on iOS:
//   nothing is granted to another app.

import Darwin
import ExpoModulesCore
import QuickLook

/// The codes of every error this module throws; `index.ts` reads them.
private let cannotPreview = "ERR_DOCUMENT_VIEWER_CANNOT_PREVIEW"
private let refusedPath = "ERR_DOCUMENT_VIEWER_REFUSED_PATH"
private let failed = "ERR_DOCUMENT_VIEWER_FAILED"

/// The folder of the copies in the cache.
private let copiesFolder = "document-out"

/// The fixed names of a PDF copy (ADR-0060 §6). Append-only, the same list as in Kotlin.
private let pdfNames: Set<String> = [
  "Heimro-Angebot.pdf",
  "Heimro-Vertrag.pdf",
  "Heimro-Rechnung.pdf",
  "Heimro-Anleitung.pdf",
  "Heimro-Dokument.pdf",
]

/// The only error this module throws; the parameter is its code.
internal final class DocumentViewerException: GenericException<String>, @unchecked Sendable {
  override var code: String {
    param
  }

  override var reason: String {
    "document viewer failed"
  }
}

/// The local Expo module `DocumentViewer` (ADR-0060 §5). One function, nothing else.
public final class DocumentViewerModule: Module {
  /// The data source of the preview on screen: `QLPreviewController` holds it only weakly. Used on
  /// the main queue only.
  private var source: PdfPreviewSource?

  public func definition() -> ModuleDefinition {
    Name("DocumentViewer")

    // On the main queue, where UIKit must be used, so `assumeIsolated` holds.
    AsyncFunction("openPdf") { (path: String) throws -> Void in
      let cacheDirectory = self.appContext?.config.cacheDirectory
      let presenter = self.appContext?.utilities?.currentViewController()
      try MainActor.assumeIsolated {
        self.source = try showPdf(path, cacheDirectory: cacheDirectory, over: presenter)
      }
    }
    .runOnQueue(.main)
  }
}

/// Checks `path`, presents Quick Look over `presenter` and returns the data source to keep.
@MainActor
private func showPdf(
  _ path: String, cacheDirectory: URL?, over presenter: UIViewController?
) throws -> PdfPreviewSource {
  guard let cacheDirectory else {
    throw DocumentViewerException(failed)
  }
  let copy = try checkedCopy(path, cachePath: cacheDirectory.path)
  // Only over a screen of the app itself: not over a preview that is still open, whose data source
  // this one would replace, and not while another screen is coming or going, when UIKit would drop
  // the call without an error.
  guard let presenter, !(presenter is QLPreviewController),
    !presenter.isBeingPresented, !presenter.isBeingDismissed,
    presenter.presentedViewController == nil, presenter.viewIfLoaded?.window != nil
  else {
    throw DocumentViewerException(failed)
  }
  let item = NSURL(fileURLWithPath: copy, isDirectory: false)
  guard QLPreviewController.canPreview(item) else {
    throw DocumentViewerException(cannotPreview)
  }
  let source = PdfPreviewSource(item)
  let preview = QLPreviewController()
  preview.dataSource = source
  preview.delegate = source
  // Quick Look takes the file by its path, so its type is read once more right before.
  try requireType(S_IFREG, copy)
  presenter.present(preview, animated: true)
  return source
}

/// The one item of the preview, never editable.
@MainActor
private final class PdfPreviewSource: NSObject, QLPreviewControllerDataSource,
  QLPreviewControllerDelegate
{
  private let item: NSURL

  init(_ item: NSURL) {
    self.item = item
    super.init()
  }

  func numberOfPreviewItems(in controller: QLPreviewController) -> Int {
    1
  }

  func previewController(
    _ controller: QLPreviewController, previewItemAt index: Int
  ) -> QLPreviewItem {
    item
  }

  /// The default, stated: Quick Look offers no editing and writes nothing.
  func previewController(
    _ controller: QLPreviewController, editingModeFor previewItem: QLPreviewItem
  ) -> QLPreviewItemEditingMode {
    .disabled
  }
}

/// The real path of the PDF copy at `path`, or throws `refusedPath` (ADR-0060 §5, "The native path
/// check"): `path` is `…/document-out/<32 hex>/<fixed name>`, absolute, without NUL and without an
/// empty, `.` or `..` segment; both folders are folders and no links; the real path of the inner one
/// is `realpath(<cache>)/document-out/<32 hex>`; the file opens without following a link and is
/// regular.
private func checkedCopy(_ path: String, cachePath: String) throws -> String {
  // Split on the byte, not the `Character`: a `/` before a combining mark is another `Character`.
  let bytes = Array(path.utf8)
  let slash = UInt8(ascii: "/")
  guard bytes.first == slash, !bytes.contains(0) else {
    throw DocumentViewerException(refusedPath)
  }
  let segments = bytes.dropFirst()
    .split(separator: slash, omittingEmptySubsequences: false)
    .map { String(decoding: $0, as: UTF8.self) }
  guard segments.count >= 3, !segments.contains(where: { $0.isEmpty || $0 == "." || $0 == ".." })
  else {
    throw DocumentViewerException(refusedPath)
  }
  let fileName = segments[segments.count - 1]
  let folderName = segments[segments.count - 2]
  guard segments[segments.count - 3] == copiesFolder, isCopyFolderName(folderName),
    pdfNames.contains(fileName)
  else {
    throw DocumentViewerException(refusedPath)
  }

  let copies = "/" + segments.dropLast(2).joined(separator: "/")
  let folder = copies + "/" + folderName
  try requireType(S_IFDIR, copies)
  try requireType(S_IFDIR, folder)
  let expectedFolder = try realPath(cachePath) + "/" + copiesFolder + "/" + folderName
  // Byte by byte, never by Swift's canonical string equality.
  guard try realPath(folder).utf8.elementsEqual(expectedFolder.utf8) else {
    throw DocumentViewerException(refusedPath)
  }

  let file = expectedFolder + "/" + fileName
  // Before the open, which would wait for a writer if the entry were a pipe.
  try requireType(S_IFREG, file)
  let descriptor: Int32 = file.withCString { cPath in
    let opened = open(cPath, O_RDONLY | O_NOFOLLOW | O_CLOEXEC)
    return opened
  }
  guard descriptor >= 0 else {
    throw DocumentViewerException(refusedPath)
  }
  defer { close(descriptor) }
  var info = stat()
  guard fstat(descriptor, &info) == 0, info.st_mode & S_IFMT == S_IFREG else {
    throw DocumentViewerException(refusedPath)
  }
  return file
}

/// The random folder name: 32 lower-case hex characters.
private func isCopyFolderName(_ name: String) -> Bool {
  name.utf8.count == 32
    && name.utf8.allSatisfy { byte in
      (UInt8(ascii: "0")...UInt8(ascii: "9")).contains(byte)
        || (UInt8(ascii: "a")...UInt8(ascii: "f")).contains(byte)
    }
}

/// Throws `refusedPath` unless the entry at `path` itself has the file type `type`; a link has its
/// own type and is never followed.
private func requireType(_ type: mode_t, _ path: String) throws {
  var info = stat()
  let result = path.withCString { lstat($0, &info) }
  guard result == 0, info.st_mode & S_IFMT == type else {
    throw DocumentViewerException(refusedPath)
  }
}

/// The canonical absolute path of `path`, every link resolved. Throws `refusedPath` on every error.
private func realPath(_ path: String) throws -> String {
  guard let buffer = path.withCString({ realpath($0, nil) }) else {
    throw DocumentViewerException(refusedPath)
  }
  defer { free(buffer) }
  guard let resolved = String(validatingUTF8: buffer) else {
    throw DocumentViewerException(refusedPath)
  }
  return resolved
}
