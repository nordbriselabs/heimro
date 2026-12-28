// Opens the file dialog of the system and puts the picked file into the cache of the app (ADR-0044,
// "Allowed use" and "Fallback").
//
// - One file, no type filter. The dialog runs in import mode (`asCopy: true`): the system makes a
//   temporary copy inside the app's own `tmp/` and hands over only that. This module moves it to
//   `<cache>/DocumentPicker/<uuid>.bin`, so normally no second copy stays behind, and deletes it after
//   every error. It never moves or deletes anything outside `tmp/`, so never the user's own file.
// - The system's copy stays in `tmp/` if the app ends before the move or if deleting it fails.
//   Nothing cleans that up yet: which folder in `tmp/` the system uses is not proven, and nothing
//   there is deleted on a guess (ADR-0044, "Addition of 2026-12-28 (#635)"; device check in #59).
// - The name of the picked file is never used: the new name is a random UUID with a fixed ending.
// - No lasting access to the user's file is asked for or stored.
// - The dialog runs on the main queue, the move on a queue of its own.
// - No error holds a path, URL or file name: the only exception is `DocumentPickerException`, with a
//   fixed code, a fixed reason and no cause. Nothing here opens a connection or writes a log.

import ExpoModulesCore
import UIKit
import UniformTypeIdentifiers

/// The codes of every error this module throws; `index.ts` reads them.
private let busy = "ERR_DOCUMENT_PICKER_BUSY"
private let unreadable = "ERR_DOCUMENT_PICKER_UNREADABLE"
private let storageFull = "ERR_DOCUMENT_PICKER_STORAGE_FULL"
private let failed = "ERR_DOCUMENT_PICKER_FAILED"

/// The folder of the copies in the cache, and the fixed ending of their names. The same in Kotlin.
private let copiesFolder = "DocumentPicker"
private let copyEnding = ".bin"

/// Takes over the picked files, off the main thread and off the queue of the other Expo modules.
private let copyQueue = DispatchQueue(
  label: "expo.modules.documentpicker.copy", qos: .userInitiated)

/// The address is the key under which a dialog holds its handler.
private var handlerKey: UInt8 = 0

/// The only error this module throws; the parameter is its code.
internal final class DocumentPickerException: GenericException<String>, @unchecked Sendable {
  override var code: String {
    param
  }

  override var reason: String {
    "document picker failed"
  }
}

/// The local Expo module `DocumentPicker` (ADR-0044). One function, nothing else.
public final class DocumentPickerModule: Module {
  public func definition() -> ModuleDefinition {
    Name("DocumentPicker")

    // Resolves with the path of the copy, or with null if the user cancelled. On the main queue,
    // where UIKit must be used, so `assumeIsolated` holds.
    AsyncFunction("pickDocument") { (promise: Promise) -> Void in
      let cacheDirectory = self.appContext?.config.cacheDirectory
      let presenter = self.appContext?.utilities?.currentViewController()
      MainActor.assumeIsolated {
        showDialog(cacheDirectory: cacheDirectory, over: presenter, promise: promise)
      }
    }
    .runOnQueue(.main)
  }
}

/// Presents the file dialog over `presenter`, or rejects `promise`.
@MainActor
private func showDialog(cacheDirectory: URL?, over presenter: UIViewController?, promise: Promise) {
  guard let cacheDirectory, let presenter, presenter.viewIfLoaded?.window != nil else {
    promise.reject(DocumentPickerException(failed))
    return
  }
  // A dialog that is open is itself the top screen; one that is still closing hangs below it. UIKit
  // would drop the call without an error in the second case.
  guard !(presenter is UIDocumentPickerViewController), presenter.presentedViewController == nil
  else {
    promise.reject(DocumentPickerException(busy))
    return
  }
  let dialog = UIDocumentPickerViewController(forOpeningContentTypes: [.item], asCopy: true)
  dialog.allowsMultipleSelection = false
  let handler = DialogHandler(promise: promise, cacheDirectory: cacheDirectory)
  dialog.delegate = handler
  dialog.presentationController?.delegate = handler
  // Both delegates are weak. The dialog itself keeps the handler, not the module, so a picked copy
  // is still taken over if the JavaScript runtime ends while the dialog is open.
  objc_setAssociatedObject(dialog, &handlerKey, handler, .OBJC_ASSOCIATION_RETAIN_NONATOMIC)
  presenter.present(dialog, animated: true)
}

/// Settles the promise of one dialog, exactly once.
@MainActor
private final class DialogHandler: NSObject, UIDocumentPickerDelegate,
  UIAdaptivePresentationControllerDelegate
{
  private let promise: Promise
  private let cacheDirectory: URL
  private var isSettled = false

  init(promise: Promise, cacheDirectory: URL) {
    self.promise = promise
    self.cacheDirectory = cacheDirectory
    super.init()
  }

  /// The dialog went away without telling anyone, for example with the screen below it.
  deinit {
    if !isSettled {
      promise.resolve()
    }
  }

  func documentPicker(
    _ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]
  ) {
    if isSettled {
      // Nobody waits any more, but the system's copy exists.
      copyQueue.async {
        removeSystemCopies(urls)
      }
      return
    }
    isSettled = true
    copyQueue.async { [promise, cacheDirectory] in
      do {
        let path = try takeOver(urls, cacheDirectory: cacheDirectory)
        promise.resolve(path)
      } catch let error as DocumentPickerException {
        promise.reject(error)
      } catch {
        promise.reject(DocumentPickerException(failed))
      }
    }
  }

  func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
    cancel()
  }

  /// The user swiped the dialog away.
  func presentationControllerDidDismiss(_ presentationController: UIPresentationController) {
    cancel()
  }

  private func cancel() {
    if !isSettled {
      isSettled = true
      promise.resolve()
    }
  }
}

/// Moves the system's copy into `<cache>/DocumentPicker/` and returns the new path. When it returns
/// or throws, it has tried to delete every system copy of `urls` that is left.
private func takeOver(_ urls: [URL], cacheDirectory: URL) throws -> String {
  defer { removeSystemCopies(urls) }
  // Anything but a regular file, such as a package folder or a link, is no document.
  guard let source = urls.first,
    let values = try? source.resourceValues(forKeys: [.isRegularFileKey]),
    values.isRegularFile == true
  else {
    throw DocumentPickerException(unreadable)
  }
  let folder = try copiesFolderURL(cacheDirectory)
  let copy = folder.appendingPathComponent(
    UUID().uuidString.lowercased() + copyEnding, isDirectory: false)
  do {
    if isSystemCopy(source) {
      try FileManager.default.moveItem(at: source, to: copy)
    } else {
      // Import mode always gives a copy in `tmp/`. Should a system ever hand over a file elsewhere,
      // it could be the user's original: it is only read.
      try FileManager.default.copyItem(at: source, to: copy)
    }
  } catch {
    try? FileManager.default.removeItem(at: copy)
    let isFull = (error as? CocoaError)?.code == .fileWriteOutOfSpace
    throw DocumentPickerException(isFull ? storageFull : failed)
  }
  return copy.path
}

/// `<cache>/DocumentPicker/`, created if missing. A link or a file in its place throws.
private func copiesFolderURL(_ cacheDirectory: URL) throws -> URL {
  // Without a trailing slash, which would follow a link.
  let folder = cacheDirectory.appendingPathComponent(copiesFolder, isDirectory: false)
  do {
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    let values = try folder.resourceValues(forKeys: [.isDirectoryKey, .isSymbolicLinkKey])
    if values.isDirectory == true && values.isSymbolicLink != true {
      return folder
    }
  } catch {
    let isFull = (error as? CocoaError)?.code == .fileWriteOutOfSpace
    throw DocumentPickerException(isFull ? storageFull : failed)
  }
  throw DocumentPickerException(failed)
}

/// Deletes what is left of the system's copies. After a successful move nothing is.
private func removeSystemCopies(_ urls: [URL]) {
  for url in urls where isSystemCopy(url) {
    try? FileManager.default.removeItem(at: url)
  }
}

/// Whether `url` lies in the app's own temporary folder, where import mode puts its copies. Only the
/// folder of `url` is resolved, never a link at `url` itself.
private func isSystemCopy(_ url: URL) -> Bool {
  let folder = url.standardizedFileURL.deletingLastPathComponent().resolvingSymlinksInPath().path
  let temporary = FileManager.default.temporaryDirectory.resolvingSymlinksInPath().path
  return (folder + "/").hasPrefix(temporary + "/")
}
