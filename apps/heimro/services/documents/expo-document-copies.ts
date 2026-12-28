/**
 * Wiring: the emptying of `<cache>/document-out/` on the device (ADR-0060 §8), for the places that
 * empty the folder without making a new copy: step 1b of the start cleanup, the purge's file step and
 * the swap of a restore. On Android each of them first takes back the read access of other apps.
 *
 * Importing this file loads no native module: `FileStat` and the viewer's module are loaded by the
 * first call that needs them.
 */
import { createExpoSupportDataFiles } from '../backup/expo-support-data';
import { removeDocumentCopies, type ReportDocumentCopiesError } from './document-copies';
import { revokeGrants } from './expo-document-viewer';

/**
 * `removeDocumentCopies` over the app's cache directory. Call it under the data lock.
 *
 * @throws as `removeDocumentCopies` does, also if `FileStat` cannot be loaded; then nothing is deleted.
 */
export function removeLiveDocumentCopies(reportError: ReportDocumentCopiesError): void {
  removeDocumentCopies({
    // The support data adapter has exactly the cache access that the link-safe removal needs.
    files: createExpoSupportDataFiles(),
    revokeGrants,
    reportError,
  });
}
