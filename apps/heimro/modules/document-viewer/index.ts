/**
 * The local Expo module `DocumentViewer` (ADR-0060 §5): hands the one-time copy of a PDF to the
 * system's viewer, Quick Look on iOS and a PDF app on Android. Heimro itself never reads, renders
 * or executes a PDF.
 *
 * The native code (`ios/`, `android/`) checks the path before anything else and accepts only a
 * regular file of a fixed name in `<cache>/document-out/<32 hex>/`. This wrapper refuses a malformed
 * path before any native call, by ADR-0015 §1's rule, and replaces every native error with a fixed
 * code, so no path, URI, native `message` or `cause` leaves it.
 *
 * The native module loads only when a function is called; importing this file loads nothing.
 */
import { requireNativeModule } from 'expo';
import { Platform } from 'react-native';

import { isAcceptedPath } from '../stored-file-stat';

/** The name the Swift and Kotlin modules register under (`Name("DocumentViewer")`). */
const NATIVE_MODULE_NAME = 'DocumentViewer';

/**
 * Why nothing was opened or revoked. `no-viewer`: no app on this Android device opens a PDF.
 * `cannot-preview`: Quick Look does not show the file. `refused-path`: the path is not that of a
 * copy. `failed`: anything else, a build without the module included.
 */
export type DocumentViewerFailure = 'no-viewer' | 'cannot-preview' | 'refused-path' | 'failed';

/** The codes of the native errors. Any other code is `failed`. */
const FAILURES: ReadonlyMap<unknown, DocumentViewerFailure> = new Map([
  ['ERR_DOCUMENT_VIEWER_NO_VIEWER', 'no-viewer'],
  ['ERR_DOCUMENT_VIEWER_CANNOT_PREVIEW', 'cannot-preview'],
  ['ERR_DOCUMENT_VIEWER_REFUSED_PATH', 'refused-path'],
]);

/** What the native module exposes; `revokeGrants` on Android only. */
interface NativeDocumentViewer {
  openPdf(path: string): Promise<unknown>;
  revokeGrants(): unknown;
}

/** The only error of this module: a fixed code, no path, no URI, no `cause`. */
export class DocumentViewerError extends Error {
  override readonly name = 'DocumentViewerError';
  readonly code: DocumentViewerFailure;

  constructor(code: DocumentViewerFailure) {
    super(`document viewer: ${code}`);
    this.code = code;
  }
}

/**
 * Opens the PDF copy at `path`, a plain absolute path. Resolves once the viewer was started, which
 * says nothing about when it is done with the file. On Android the file goes to another app: call it
 * only after the user confirmed that (ADR-0060 §5).
 *
 * @throws {DocumentViewerError} as a rejection, for every failure.
 */
export async function openPdf(path: string): Promise<void> {
  if (!isAcceptedPath(path)) throw new DocumentViewerError('refused-path');
  try {
    await requireNativeModule<NativeDocumentViewer>(NATIVE_MODULE_NAME).openPdf(path);
  } catch (error: unknown) {
    throw new DocumentViewerError(failureOf(error));
  }
}

/**
 * Android: ends the read access of every app to every copy handed over so far, also by an earlier
 * run of the app. An app that already holds a file open keeps it. On iOS, which grants nothing, it
 * does nothing and loads nothing.
 *
 * @throws {DocumentViewerError} for every failure.
 */
export function revokeGrants(): void {
  if (Platform.OS !== 'android') return;
  try {
    requireNativeModule<NativeDocumentViewer>(NATIVE_MODULE_NAME).revokeGrants();
  } catch (error: unknown) {
    throw new DocumentViewerError(failureOf(error));
  }
}

/** The fixed code for a native error; nothing else of it is read or kept. */
function failureOf(error: unknown): DocumentViewerFailure {
  if (typeof error !== 'object' || error === null || !('code' in error)) return 'failed';
  return FAILURES.get(error.code) ?? 'failed';
}
