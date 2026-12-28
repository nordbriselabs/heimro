/**
 * Wiring: the emptying of `<cache>/document-out/` on the device (ADR-0060 §8), for the places that
 * empty the folder without making a new copy: step 1b of the start cleanup, the purge's file step,
 * the swap of a restore, and leaving the page of a document. On Android each of them first takes back
 * the read access of other apps.
 *
 * Importing this file loads no native module: `FileStat` and the viewer's module are loaded by the
 * first call that needs them.
 */
import { nameOfError } from '../backup/backup-service';
import { appDataLock } from '../backup/data-lock';
import { createExpoSupportDataFiles } from '../backup/expo-support-data';
import {
  removeDocumentCopies,
  removeDocumentCopiesSafely,
  type ReportDocumentCopiesError,
} from './document-copies';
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

/**
 * Deletes the copy when the user leaves the page of a document. It takes the data lock, so it runs
 * after a copy still being made. Never rejects: a failure is logged in development builds, and the
 * next start tries again.
 */
export function discardLiveDocumentCopies(): Promise<void> {
  return appDataLock().runExclusive(
    async () => removeDocumentCopiesSafely(removeLiveDocumentCopies, reportCopiesInDevelopment),
    { blocksWrites: false },
  );
}

/** Logs only the error's name, never its message: it could name a path (ADR-0012 §11). */
export function reportCopiesInDevelopment(error: unknown): void {
  if (__DEV__) console.error('Document copy: an error', { name: nameOfError(error) });
}
