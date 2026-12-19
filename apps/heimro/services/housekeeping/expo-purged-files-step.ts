/**
 * Wiring: the purge's file step (`purged-files-step.ts`, #188) on the device, over the app's
 * document directory (expo-file-system), the `stored-file-stat` module and the expo-sqlite scratch
 * database. Pass it as `deletePurgedFiles` to the housekeeping round and to "Endgültig löschen".
 *
 * Importing this file loads no native module: the `FileTree` is loaded only when a purge freed a
 * file, inside the step.
 */
import { Paths } from 'expo-file-system';

import { loadStoredFileStat } from '../../modules/stored-file-stat';
import { openExpoScratchDatabase } from '../backup/expo-check-copy';
import { DATA_FOLDER, fileUriToPath, joinPath } from '../database/paths';
import { createPurgedFilesStep } from './purged-files-step';

/** The file step with the real dependencies of the device. */
export function createLivePurgedFilesStep(): ReturnType<typeof createPurgedFilesStep> {
  return createPurgedFilesStep({
    openScratchDatabase: openExpoScratchDatabase,
    dataFolder: () => joinPath(fileUriToPath(Paths.document.uri), DATA_FOLDER),
    loadFileTree: loadStoredFileStat,
  });
}
