/**
 * Wiring: the user's delete of the copies from before a restore on the device (ADR-0061 §2,
 * `copies-before-restore-deletion.ts`) over the app's data lock, the database slot and the native file
 * calls. It starts no leftover cleanup. Importing this file loads no native module of ours; the first call
 * does.
 */
import { Paths } from 'expo-file-system';

import { loadStoredFileStat } from '../../modules/stored-file-stat';
import { heldDatabase } from '../database/live-database-slot';
import { fileUriToPath } from '../database/paths';
import { reportBackupInDevelopment, type CancelSignal } from './backup-service';
import {
  deleteCopiesBeforeRestore,
  type CopiesBeforeRestoreDeletion,
  type ShownCopyBeforeRestore,
} from './copies-before-restore-deletion';
import { appDataLock } from './data-lock';
import { liveCopiesBeforeRestore } from './expo-copies-before-restore';
import { checkIsStuck, unlessStuck, type CheckStuck } from './stuck-check';

/** One delete the user confirmed. */
export interface CopiesBeforeRestoreDeleteRequest {
  /** All the copies the user saw, in the order of `liveCopiesBeforeRestore`. */
  readonly shown: readonly ShownCopyBeforeRestore[];
  /** Calls the delete off while it has not begun. */
  readonly signal: CancelSignal;
}

/** How it ended, see `CopiesBeforeRestoreDeletion`. */
export type LiveCopiesBeforeRestoreDeletion = CopiesBeforeRestoreDeletion | CheckStuck;

/**
 * Deletes the copies `shown`, see `deleteCopiesBeforeRestore`. Once it has the lock, it reads the list again
 * and deletes nothing if that is not exactly what was shown.
 */
export async function deleteLiveCopiesBeforeRestore({
  shown,
  signal,
}: CopiesBeforeRestoreDeleteRequest): Promise<LiveCopiesBeforeRestoreDeletion> {
  return unlessStuck(async () =>
    deleteCopiesBeforeRestore({
      lock: appDataLock(),
      tree: loadStoredFileStat(),
      documentDirectory: fileUriToPath(Paths.document.uri),
      heldStart: () => heldDatabase(),
      readCopies: liveCopiesBeforeRestore,
      shown,
      isCancelled: () => signal.aborted || checkIsStuck(),
      report: reportBackupInDevelopment,
    }),
  );
}
