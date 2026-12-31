/**
 * Wiring: the backups on the device for the backup screen's list (#509), over expo-file-system and the
 * open database, if there is one. It only reads, takes no lock and starts no database.
 *
 * The model needs the files missing on the device only to say whether a protected backup or further copy
 * of other or unconfirmed origin may also hold one of them. Looking for them checks every stored file, so
 * it is done only if there is such a one.
 */
import {
  readDeviceId,
  readReferencedStoredFiles,
  readStoredRestoreNumber,
  type SyncDatabase,
} from '@nordbrise/home-core';
import { Paths } from 'expo-file-system';

import { heldDatabase } from '../database/live-database-slot';
import { fileUriToPath } from '../database/paths';
import { codeOfError, nameOfError, reportBackupInDevelopment } from './backup-service';
import { createExpoBackupSnapshotFiles } from './expo-backup-snapshot-files';
import { createExpoManualBackupFiles } from './expo-backup-steps';
import {
  readKeptManualBackups,
  type KeptManualBackups,
  type KeptManualBackupsOptions,
} from './kept-manual-backups';

/** Every manual backup and further copy on the device; see `readKeptManualBackups`. */
export async function keptLiveManualBackups(): Promise<KeptManualBackups> {
  const started = heldDatabase();
  const live = started?.connection?.database ?? null;
  const options: KeptManualBackupsOptions = {
    files: createExpoManualBackupFiles(),
    currentOrigin: live === null ? null : orNull(() => currentOriginOf(live)),
    missingFiles: 'unknown',
    report: reportBackupInDevelopment,
  };
  const kept = await readKeptManualBackups(options);
  // With one reason only, the missing files change nothing.
  const dependsOnThem =
    kept.status === 'read' &&
    [...kept.backups, ...kept.furtherCopies].some(({ keepReasons }) => keepReasons.length > 1);
  if (live === null || !dependsOnThem) return kept;
  // Another start may have taken the slot during the read, and the connection of this one be closed.
  if (heldDatabase() !== started) return kept;
  const missingFiles = orNull(() => missingFilesOf(live));
  return missingFiles === null ? kept : readKeptManualBackups({ ...options, missingFiles });
}

/**
 * Whether the app has its data open now: only after a start that ended ready. A failed one can hold a
 * connection too (safe mode), but its messages say to keep the app, so nothing may advise otherwise.
 */
export function isLiveDataOpen(): boolean {
  return heldDatabase()?.status.kind === 'ready';
}

function currentOriginOf(live: SyncDatabase): KeptManualBackupsOptions['currentOrigin'] {
  const deviceId = readDeviceId(live);
  const restore = readStoredRestoreNumber(live);
  if (deviceId === null || restore.status === 'invalid') return null;
  return { deviceId, restoreNumber: restore.status === 'number' ? restore.number : null };
}

/** The stored files `live` references that are missing on the device; null if they are not all known. */
function missingFilesOf(live: SyncDatabase): readonly string[] | null {
  const storedPaths = readReferencedStoredFiles(live);
  if (storedPaths === null) return null;
  const files = createExpoBackupSnapshotFiles(fileUriToPath(Paths.document.uri));
  return storedPaths.filter((path) => files.storedFileSize(path) === null);
}

/** What `read` returns, or null if it throws (reported): the list then names a reason too many. */
function orNull<T>(read: () => T | null): T | null {
  try {
    return read();
  } catch (error) {
    const step = 'kept-backups';
    reportBackupInDevelopment({ name: nameOfError(error), code: codeOfError(error), step });
    return null;
  }
}
