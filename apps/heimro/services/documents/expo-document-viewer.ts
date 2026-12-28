/**
 * Adapter: the system's viewer for PDFs over the local module `document-viewer`, the only file that
 * imports the module (ADR-0060 §5, guard 6; `__tests__/config/document-viewer-module.test.ts`).
 *
 * Only a `DocumentCopy` of a PDF is handed over, never the stored file, and on Android only after the
 * user confirmed it. Nothing but fixed codes leaves this file: no path, URI, native text or `cause`.
 * Importing it loads no native module.
 */
import { Platform } from 'react-native';

import {
  DocumentViewerError,
  openPdf,
  type DocumentViewerFailure,
} from '../../modules/document-viewer';
import { takeOpenConfirmation, type DocumentOpenConfirmation } from './document-open-confirmation';
import { isDocumentCopy, type DocumentCopy } from './make-document-copy';

/**
 * Android: takes back the read access of every app to every copy, the port of `removeDocumentCopies`.
 * On iOS, which grants none, it does nothing. Throws only a `DocumentViewerError`, a fixed code.
 */
export { revokeGrants } from '../../modules/document-viewer';

/**
 * The outcome of `openPdfCopy`.
 * - `no-viewer` (Android), `cannot-preview` (iOS): nothing on the device shows the PDF.
 * - `refused-path`: it is no copy of a PDF, or the copy is gone.
 * - `failed`: anything else, a missing, used or wrong confirmation on Android included.
 */
export type OpenPdfResult =
  { readonly ok: true } | { readonly ok: false; readonly code: DocumentViewerFailure };

/**
 * Hands `copy`, the copy of a PDF, to Quick Look on iOS and to a PDF app on Android. Never rejects.
 * It resolves when the viewer was started, which says nothing about whether it has read the file, so
 * nobody may delete the copy then (ADR-0060 §8).
 *
 * @param confirmation what `confirmOpeningDocument` gave for the document of `copy`; every call uses
 *   it up, whatever the outcome. `null` on iOS, where the copy goes to no other app.
 */
export async function openPdfCopy(
  copy: DocumentCopy,
  confirmation: DocumentOpenConfirmation | null,
): Promise<OpenPdfResult> {
  // First and before any `await`, so no second call can use the same one.
  const confirmedId = takeOpenConfirmation(confirmation);
  // The type already asks for a copy; this also stops a value forced past the type check.
  if (!isDocumentCopy(copy) || copy.fileType !== 'pdf') return { ok: false, code: 'refused-path' };
  const mayOpen = Platform.OS === 'ios' || confirmedId === copy.documentId;
  if (!mayOpen) return { ok: false, code: 'failed' };
  try {
    await openPdf(copy.path);
    return { ok: true };
  } catch (error) {
    return { ok: false, code: error instanceof DocumentViewerError ? error.code : 'failed' };
  }
}
