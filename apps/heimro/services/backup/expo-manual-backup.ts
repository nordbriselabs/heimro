/**
 * Wiring: the backup screen's service on the device: `createManualBackup` over the app's data lock,
 * the held database start, expo-file-system and the backup steps of `expo-backup-steps.ts`, and
 * sharing a finished backup. Importing this file opens nothing and loads no native module of ours.
 */
import {
  readDeviceId,
  readStoredRestoreNumber,
  recordLastBackupAt,
  type SyncDatabase,
} from '@nordbrise/home-core';

import { i18n } from '../../i18n';
import { format } from '../../i18n/format';
import { loadStoredFileStat } from '../../modules/stored-file-stat';
import { startLiveDatabase } from '../database/live-database';
import { heldDatabase } from '../database/live-database-slot';
import { safeModeMessageKeys } from '../database/safe-mode-message';
import type { StartedDatabase } from '../database/start-database';
import { createDeviceBackupExclusion } from '../files/expo-backup-exclusion';
import { lazyFileStat } from '../files/lazy-file-stat';
import { nameOfError, reportBackupInDevelopment, type BackupSteps } from './backup-service';
import { appDataLock } from './data-lock';
import { createExpoBackupSteps, createExpoManualBackupFiles } from './expo-backup-steps';
import { endLiveBlockedNote } from './expo-restore-blocked-note';
import { shareZip } from './expo-share-zip';
import type { LeftoverCleanupFailedError } from './leftover-cleanup';
import {
  createManualBackup,
  type BackupSource,
  type CreateBackupOutcome,
  type CreateBackupRequest,
  type NoBackupReason,
} from './manual-backup';
import { findShareableManualBackups, type ShareableManualBackup } from './previous-manual-backup';
import { ShareableZip } from './shareable-zip';

/**
 * Set once the check of a copy hung for good (`check-copy.ts`): that backup never settles and holds
 * the data lock until the app is closed, so a new one would wait forever.
 */
let checkIsStuck = false;

/**
 * Every request that has not settled. More than one is open when the user left the screen during a
 * backup and started the next one, which waits for the lock the first one holds.
 */
const openRequests = new Set<CreateBackupRequest>();

/** Refuses every later backup and tells every open request, since none of them can end any more. */
function markCheckStuck(): void {
  checkIsStuck = true;
  const waiting = [...openRequests];
  openRequests.clear();
  for (const request of waiting) request.onStuck();
}

/** Why no backup can be made right now, or null if one can; the screen reads it when it opens. */
export function liveNoBackupReason(): NoBackupReason | null {
  const source = sourceOf(startedDatabase());
  return source.kind === 'none' ? source.reason : null;
}

/** "Backup erstellen" on the device, see `createManualBackup`. */
export async function createLiveManualBackup(
  request: CreateBackupRequest,
): Promise<CreateBackupOutcome> {
  openRequests.add(request);
  try {
    return await runLiveManualBackup(request);
  } finally {
    openRequests.delete(request);
  }
}

function runLiveManualBackup(request: CreateBackupRequest): Promise<CreateBackupOutcome> {
  const started = startedDatabase();
  return createManualBackup(request, {
    lock: appDataLock(),
    heldStart: () => heldDatabase(),
    cleanup: {
      now: () => Date.now(),
      reportError: reportCleanupInDevelopment,
      // As in the start cleanup: the database start, the only writer of these files, has run.
      snapshotWritesSettled: () => heldDatabase() !== undefined,
    },
    files: createExpoManualBackupFiles(),
    source: sourceOf(started),
    steps: endingBlockedNote(
      createExpoBackupSteps({
        liveDatabase: () => connectionIfStillHeld(started),
        onStuck: markCheckStuck,
        signal: request.signal,
      }),
    ),
    readOrigin: () => {
      const live = connectionIfStillHeld(started);
      if (live === null) return null;
      return { deviceId: readDeviceId(live), restoreNumber: readStoredRestoreNumber(live) };
    },
    deviceBackup: {
      fileStat: lazyFileStat(loadStoredFileStat),
      exclusion: createDeviceBackupExclusion(),
    },
    now: () => Date.now(),
    share: shareLiveManualBackup,
    t: i18n.t,
    formatDate: format.dateLong,
    report: reportBackupInDevelopment,
  });
}

/**
 * Decorator: `steps` that end the note of a blocked restore once B7 is through, whatever comes after
 * it: B2 to B7 then read the database and every referenced file (ADR-0052, addendum point 4).
 */
function endingBlockedNote(steps: BackupSteps): BackupSteps {
  return {
    ...steps,
    writeArchive: async (snapshot, partialPath) => {
      const archive = await steps.writeArchive(snapshot, partialPath);
      endLiveBlockedNote();
      return archive;
    },
  };
}

/**
 * Every intact manual backup on the device, newest first, for the ways out of ADR-0012 §9. The
 * safety backups are shared only as a one-time copy (`expo-safety-backup-copy.ts`, ADR-0044).
 */
export function finishedLiveManualBackups(): readonly ShareableManualBackup[] {
  return findShareableManualBackups({
    files: createExpoManualBackupFiles(),
    report: reportBackupInDevelopment,
  });
}

/**
 * Opens the share dialog for the finished manual backup at `zipPath`, after checking it again.
 *
 * @throws {ZipNotShareableError} if it is no finished manual backup (any more).
 * @throws {ShareFailedError} if the dialog could not be opened.
 */
export async function shareLiveManualBackup(zipPath: string): Promise<void> {
  const zip = ShareableZip.ofManualBackup(createExpoManualBackupFiles(), zipPath);
  await shareZip(zip, i18n.t('backup.shareDialogTitle'));
}

/** The held start; runs the first one if none ran yet, so `home.db` is never opened twice. */
function startedDatabase(): StartedDatabase | undefined {
  startLiveDatabase();
  return heldDatabase();
}

/**
 * What a backup of `started` reads. After a failed start a backup is possible exactly where safe
 * mode offers it (`safeModeMessageKeys`): with a connection, enough storage and no restart needed.
 */
function sourceOf(started: StartedDatabase | undefined): BackupSource {
  if (checkIsStuck) return { kind: 'none', reason: 'check-stuck' };
  if (started === undefined) return { kind: 'none', reason: 'not-opened' };
  const { status, connection } = started;
  if (status.kind === 'ready') {
    return {
      kind: 'normal',
      recordLastBackupAt: (backedUpAt) => recordLastBackupAt(status.database, backedUpAt),
    };
  }
  const { reason } = status;
  if (reason === 'data-folder-unexpected' || reason === 'restore-recovery-failed') {
    return { kind: 'none', reason };
  }
  const { actions } = safeModeMessageKeys({ status, hasConnection: connection !== null });
  if (actions.some(({ kind }) => kind === 'create-backup')) return { kind: 'safe' };
  // Before the storage: after a failed ROLLBACK only a restart helps, however much is free.
  if (status.restartRequired) return { kind: 'none', reason: 'restart-required' };
  return { kind: 'none', reason: status.storageFull ? 'storage-full' : 'not-opened' };
}

/**
 * The connection of `started`, or null once the slot holds another start: while the backup waited
 * for the lock, a failed rollback may have closed it, or a retry of safe mode replaced it. The mode
 * was decided for `started`, so the backup then fails instead of running in the wrong mode.
 */
function connectionIfStillHeld(started: StartedDatabase | undefined): SyncDatabase | null {
  if (started === undefined || heldDatabase() !== started) return null;
  return started.connection?.database ?? null;
}

/** Logs the failed step in development builds only, never the cause, which can name a path. */
function reportCleanupInDevelopment(error: LeftoverCleanupFailedError): void {
  reportBackupInDevelopment({ name: nameOfError(error), code: error.code, step: error.step });
}
