/**
 * Wiring: the backups on the device for the backup screen's list (#509), over expo-file-system and the
 * open database, if there is one. It only reads, takes no lock and starts no database.
 *
 * The model needs the files missing on the device only to say whether a backup or further copy may hold
 * one of them. Looking for them checks every stored file, so it is done only if the answer depends on it:
 * for each one that may hold a backup, except a protected one that has only one reason anyway. That is the
 * usual case, so the search pauses in between (`missing-files.ts`).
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
import {
  codeOfError,
  nameOfError,
  reportBackupInDevelopment,
  type CancelSignal,
} from './backup-service';
import { createExpoBackupSnapshotFiles } from './expo-backup-snapshot-files';
import { createExpoManualBackupFiles } from './expo-backup-steps';
import {
  readKeptManualBackups,
  type KeptManualBackups,
  type KeptManualBackupsOptions,
} from './kept-manual-backups';
import { findMissingFiles } from './missing-files';

/**
 * Every manual backup and further copy on the device; see `readKeptManualBackups`. `search` calls off the
 * search for missing files. Called off, or with `no-search`, they count as unknown, never as none: then
 * every copy that may hold a backup may also hold one.
 */
export async function keptLiveManualBackups(
  search: CancelSignal | 'no-search',
): Promise<KeptManualBackups> {
  const started = heldDatabase();
  const live = started?.connection?.database ?? null;
  const options: KeptManualBackupsOptions = {
    files: createExpoManualBackupFiles(),
    currentOrigin: live === null ? null : orNull(() => currentOriginOf(live)),
    missingFiles: 'unknown',
    // As `sourceOf` in `expo-manual-backup.ts`. Where no backup is possible, the screen says nothing of one.
    nextBackupMode: started?.status.kind === 'ready' ? 'normal' : 'safe',
    report: reportBackupInDevelopment,
  };
  const kept = await readKeptManualBackups(options);
  if (search === 'no-search' || search.aborted) return kept;
  // With one reason only, the missing files change nothing.
  const dependsOnThem =
    kept.status === 'read' &&
    [...kept.backups, ...kept.furtherCopies].some(
      ({ mayHoldMissingFiles, keepReasons }) => mayHoldMissingFiles && keepReasons.length !== 1,
    );
  if (live === null || !dependsOnThem) return kept;
  // Another start may have taken the slot in the meantime, and the connection of this one be closed.
  const isStillHeld = (): boolean => heldDatabase() === started;
  const missingFiles = await missingFilesOf(live, isStillHeld, search);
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

/**
 * The stored files `live` references that are missing on the device; null if they are not all known, if
 * `signal` called the search off, or if `isStillHeld` says that `live` may be closed. Never rejects; an
 * error is reported.
 */
async function missingFilesOf(
  live: SyncDatabase,
  isStillHeld: () => boolean,
  signal: CancelSignal,
): Promise<readonly string[] | null> {
  const referenced = (): readonly string[] | null =>
    isStillHeld() ? orNull(() => readReferencedStoredFiles(live)) : null;
  const storedPaths = referenced();
  if (storedPaths === null) return null;
  let missing: readonly string[] | null;
  try {
    const files = createExpoBackupSnapshotFiles(fileUriToPath(Paths.document.uri));
    missing = await findMissingFiles({
      storedPaths,
      signal,
      isMissing: (path) => files.storedFileSize(path) === null,
      now: () => Date.now(),
      pause: () => new Promise((resolve) => setTimeout(resolve, 0)),
    });
  } catch (error) {
    reportError(error);
    return null;
  }
  if (missing === null) return null;
  // During a pause, the user or the trash can have deleted an entry with its file for good.
  const stillReferenced = referenced();
  if (stillReferenced === null) return null;
  const counted = new Set(stillReferenced);
  return missing.filter((path) => counted.has(path));
}

/** What `read` returns, or null if it throws (reported): the list then names a reason too many. */
function orNull<T>(read: () => T | null): T | null {
  try {
    return read();
  } catch (error) {
    reportError(error);
    return null;
  }
}

function reportError(error: unknown): void {
  const step = 'kept-backups';
  reportBackupInDevelopment({ name: nameOfError(error), code: codeOfError(error), step });
}
