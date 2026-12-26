/**
 * Wiring: the backup screen's delete of a manual backup on the device (`shown-backup-deletion.ts`)
 * over the app's data lock, the database slot and the link-safe file adapter. No screen calls it
 * yet (#513). Importing this file loads no native module of ours; the first file call does.
 */
import { loadStoredFileStat } from '../../modules/stored-file-stat';
import { heldDatabase } from '../database/live-database-slot';
import { reportBackupInDevelopment } from './backup-service';
import { appDataLock } from './data-lock';
import { createExpoLeftoverFiles } from './expo-leftover-files';
import {
  deleteFurtherCopy,
  deleteShownBackup,
  type DeleteFurtherCopyOptions,
  type FurtherCopyDeletion,
  type ShownBackupDeletion,
  type ShownManualBackups,
} from './shown-backup-deletion';

/** Deletes the backup `takenAt` of those the screen showed (`shown`), see `deleteShownBackup`. */
export async function deleteLiveShownBackup(
  takenAt: number,
  shown: ShownManualBackups,
): Promise<ShownBackupDeletion> {
  return deleteShownBackup({ ...liveOptions(), takenAt, shown });
}

/** Deletes the further copy `takenAt`, see `deleteFurtherCopy`. */
export async function deleteLiveFurtherCopy(takenAt: number): Promise<FurtherCopyDeletion> {
  return deleteFurtherCopy({ ...liveOptions(), takenAt });
}

function liveOptions(): Omit<DeleteFurtherCopyOptions, 'takenAt'> {
  return {
    lock: appDataLock(),
    heldStart: () => heldDatabase(),
    files: createExpoLeftoverFiles(loadStoredFileStat),
    report: reportBackupInDevelopment,
  };
}
