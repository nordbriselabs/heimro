/**
 * The local Expo module `DocumentPicker` (ADR-0044, "Fallback"): opens the file dialog of the system
 * and gives back a copy of the picked file in `<cache>/DocumentPicker/`. One file, no type filter:
 * what the file is, its content decides, never its name or type. Both are not even read.
 *
 * The native code (`ios/`, `android/`) names the copy `<uuid>.bin` and deletes an unfinished one,
 * and on iOS the extra copy the system makes. This wrapper replaces every native error with a fixed
 * code, so no path, URI, file name, native `message` or `cause` leaves it.
 *
 * Only one adapter may import this file (`__tests__/config/document-picker-module.test.ts`). It has
 * to delete the copy when nobody needs it any more, also one that arrives late. The native module
 * loads only when the function is called; importing this file loads nothing.
 */
import { requireNativeModule } from 'expo';

import { isAcceptedPath } from '../stored-file-stat';

/** The name the Swift and Kotlin modules register under (`Name("DocumentPicker")`). */
const NATIVE_MODULE_NAME = 'DocumentPicker';

/** The end of the path of every copy. */
const COPY_PATH =
  /\/DocumentPicker\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.bin$/;

/**
 * Why there is no file.
 * - `no-picker`: this Android device has no file dialog.
 * - `busy`: a dialog is already open, or on iOS still closing. A copy still being made is no reason.
 * - `unreadable`: the file could not be fetched, for example from a cloud provider without a
 *   network, it is no regular file, or on Android it came from a provider of Heimro itself.
 * - `storage-full`: there is not enough space for the copy. On Android it has to leave 200 MB free
 *   (`STORAGE_RESERVE_BYTES`); a file whose stream never ends ends here, too.
 * - `failed`: anything else, a build without the module included.
 */
export type DocumentPickerFailure = 'no-picker' | 'busy' | 'unreadable' | 'storage-full' | 'failed';

/** The codes of the native errors. Any other code is `failed`. */
const FAILURES: ReadonlyMap<unknown, DocumentPickerFailure> = new Map([
  ['ERR_DOCUMENT_PICKER_NO_PICKER', 'no-picker'],
  ['ERR_DOCUMENT_PICKER_BUSY', 'busy'],
  ['ERR_DOCUMENT_PICKER_UNREADABLE', 'unreadable'],
  ['ERR_DOCUMENT_PICKER_STORAGE_FULL', 'storage-full'],
]);

/** What the native module exposes. */
interface NativeDocumentPicker {
  pickDocument(): Promise<unknown>;
}

/** How a dialog ended without an error. Cancelling is an outcome of its own, not an error. */
export type PickDocumentResult =
  | { readonly kind: 'cancelled' }
  | {
      readonly kind: 'picked';
      /**
       * The copy, a plain absolute path. Treat the file as crafted: its content is unchecked, and it
       * may be cut off if its provider stopped early.
       */
      readonly path: string;
    };

/** The only error of this module: a fixed code, no path, no URI, no `cause`. */
export class DocumentPickerError extends Error {
  override readonly name = 'DocumentPickerError';
  readonly code: DocumentPickerFailure;

  constructor(code: DocumentPickerFailure) {
    super(`document picker: ${code}`);
    this.code = code;
  }
}

/**
 * Opens the file dialog. Resolves once the user cancelled or the picked file is copied, which can
 * take long for a large file or one a cloud provider has to download first.
 *
 * @throws {DocumentPickerError} as a rejection, for every failure.
 */
export async function pickDocument(): Promise<PickDocumentResult> {
  let path: unknown;
  try {
    path = await requireNativeModule<NativeDocumentPicker>(NATIVE_MODULE_NAME).pickDocument();
  } catch (error: unknown) {
    throw new DocumentPickerError(failureOf(error));
  }
  if (path === null || path === undefined) return { kind: 'cancelled' };
  if (typeof path !== 'string' || !isAcceptedPath(path) || !COPY_PATH.test(path)) {
    throw new DocumentPickerError('failed');
  }
  return { kind: 'picked', path };
}

/** The fixed code for a native error; nothing else of it is read or kept. */
function failureOf(error: unknown): DocumentPickerFailure {
  if (typeof error !== 'object' || error === null || !('code' in error)) return 'failed';
  return FAILURES.get(error.code) ?? 'failed';
}
