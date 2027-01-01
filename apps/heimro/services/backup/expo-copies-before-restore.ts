/**
 * Wiring: the copies from before a restore on the device (ADR-0061 §1, `copies-before-restore.ts`), over the
 * database slot and the native file calls. It only reads, takes no lock and starts no database. Importing
 * this file loads no native module of ours; the first call does.
 */
import { Paths } from 'expo-file-system';

import { loadStoredFileStat } from '../../modules/stored-file-stat';
import { heldDatabase } from '../database/live-database-slot';
import { fileUriToPath } from '../database/paths';
import { reportBackupInDevelopment } from './backup-service';
import { readCopiesBeforeRestore, type CopiesBeforeRestore } from './copies-before-restore';
import { readDatabaseHeader } from './expo-check-copy';

/**
 * Every copy in `snapshots/` from before a restore; see `readCopiesBeforeRestore`.
 *
 * @throws if the native module cannot be loaded.
 */
export async function liveCopiesBeforeRestore(): Promise<CopiesBeforeRestore> {
  return readCopiesBeforeRestore({
    files: {
      documentDirectory: fileUriToPath(Paths.document.uri),
      fileStat: loadStoredFileStat(),
      readHeader: readDatabaseHeader,
    },
    heldStart: () => heldDatabase(),
    report: reportBackupInDevelopment,
  });
}
