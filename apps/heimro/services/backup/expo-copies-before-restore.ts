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
import {
  judgeCopiesBeforeRestore,
  readCopiesBeforeRestore,
  type CopiesBeforeRestore,
  type JudgedCopies,
  type ReadCopiesBeforeRestoreOptions,
} from './copies-before-restore';
import { readDatabaseHeader } from './expo-check-copy';

/**
 * Every copy in `snapshots/` from before a restore; see `readCopiesBeforeRestore`.
 *
 * @throws if the native module cannot be loaded.
 */
export async function liveCopiesBeforeRestore(): Promise<CopiesBeforeRestore> {
  return readCopiesBeforeRestore(liveOptions());
}

/**
 * Which of the entries `names` in `snapshots/` are from before a restore; see `judgeCopiesBeforeRestore`.
 *
 * @throws if the native module cannot be loaded.
 */
export async function judgeLiveCopiesBeforeRestore(
  names: readonly string[],
): Promise<JudgedCopies> {
  return judgeCopiesBeforeRestore(names, liveOptions());
}

function liveOptions(): ReadCopiesBeforeRestoreOptions {
  return {
    files: {
      documentDirectory: fileUriToPath(Paths.document.uri),
      fileStat: loadStoredFileStat(),
      readHeader: readDatabaseHeader,
    },
    heldStart: () => heldDatabase(),
    report: reportBackupInDevelopment,
  };
}

/**
 * The copies for the list of the backup screen. If another start takes the database slot during a read, the
 * result looks as if there were none, so it reads again with the number of the data open then.
 *
 * @throws as `liveCopiesBeforeRestore` does.
 */
export async function listLiveCopiesBeforeRestore(): Promise<CopiesBeforeRestore> {
  for (;;) {
    const started = heldDatabase();
    const result = await liveCopiesBeforeRestore();
    if (heldDatabase() === started) return result;
  }
}
