/**
 * Wiring: the purge's file step (`purged-files-step.ts`, #188) on the device, over the app's
 * document directory (expo-file-system), the `stored-file-stat` module, the expo-sqlite scratch
 * database and the emptying of `<cache>/document-out/` (ADR-0060 §8). Pass it as `deletePurgedFiles`
 * to the housekeeping round and to "Endgültig löschen".
 *
 * Importing this file loads no native module: that happens only when a purge freed a file or named a
 * document, inside the step.
 */
import { Paths } from 'expo-file-system';

import { loadStoredFileStat } from '../../modules/stored-file-stat';
import { openExpoScratchDatabase } from '../backup/expo-check-copy';
import { DATA_FOLDER, fileUriToPath, joinPath } from '../database/paths';
import type { ReportDocumentCopiesError } from '../documents/document-copies';
import { removeLiveDocumentCopies } from '../documents/expo-document-copies';
import { createPurgedFilesStep } from './purged-files-step';

/**
 * The file step with the real dependencies of the device. `reportError` receives only what went wrong
 * while the document copies were deleted; every other error the step throws.
 */
export function createLivePurgedFilesStep(
  reportError: ReportDocumentCopiesError,
): ReturnType<typeof createPurgedFilesStep> {
  return createPurgedFilesStep({
    openScratchDatabase: openExpoScratchDatabase,
    dataFolder: () => joinPath(fileUriToPath(Paths.document.uri), DATA_FOLDER),
    loadFileTree: loadStoredFileStat,
    removeDocumentCopies: removeLiveDocumentCopies,
    reportError,
  });
}
