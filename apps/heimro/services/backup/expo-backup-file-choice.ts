/**
 * Wiring: the choice of a backup file on the device (`backup-file-choice.ts`), over the file dialog
 * and expo-file-system. No screen uses it yet: the button and the confirmation have their own issues.
 * Importing this file loads no native module of `modules/`.
 */
import { File, FileMode } from 'expo-file-system';

import { pathToFileUri } from '../database/paths';
import { pickFile } from '../files/expo-document-picker';
import { createBackupFileChoice, type BackupFileChoice } from './backup-file-choice';

/** A new choice, for one screen from when it appears until it calls `leave`. */
export function createLiveBackupFileChoice(): BackupFileChoice {
  return createBackupFileChoice({
    pickFile,
    openForReading: (path) => new File(pathToFileUri(path)).open(FileMode.ReadOnly),
  });
}
