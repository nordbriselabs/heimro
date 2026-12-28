/**
 * Wiring: the emptying of `<cache>/document-out/` on the device (ADR-0060 §8), for the places that
 * empty the folder without making a new copy: step 1b of the start cleanup, the purge's file step and
 * the swap of a restore.
 *
 * Importing this file loads no native module: `FileStat` is loaded by the first call that needs it.
 */
import { createExpoSupportDataFiles } from '../backup/expo-support-data';
import { removeDocumentCopies, type ReportDocumentCopiesError } from './document-copies';

/**
 * `removeDocumentCopies` over the app's cache directory. Call it under the data lock.
 *
 * @throws as `removeDocumentCopies` does, also if `FileStat` cannot be loaded; then nothing is deleted.
 */
export function removeLiveDocumentCopies(reportError: ReportDocumentCopiesError): void {
  removeDocumentCopies({
    // The support data adapter has exactly the cache access that the link-safe removal needs.
    files: createExpoSupportDataFiles(),
    // Empty until the one adapter file of `document-viewer` exists (ADR-0060 §5), which brings the
    // module's `revokeGrants()`. No screen opens a copy in another app before that.
    revokeGrants: () => undefined,
    reportError,
  });
}
