/**
 * Wiring: the one-time copy of a safety backup on the device (ADR-0044), over the file access of
 * support data, expo-crypto and the app's data lock. Sharing it is in `expo-share-safety-backup.ts`,
 * apart on purpose: the start cleanup imports this file and must not load `expo-sharing`.
 */
import * as Crypto from 'expo-crypto';
import { Paths } from 'expo-file-system';

import { i18n } from '../../i18n';
import { loadStoredFileStat } from '../../modules/stored-file-stat';
import { fileUriToPath } from '../database/paths';
import { nameOfError, reportBackupInDevelopment, type CancelSignal } from './backup-service';
import { appDataLock } from './data-lock';
import { createExpoLeftoverFiles } from './expo-leftover-files';
import { createExpoSupportDataFiles } from './expo-support-data';
import {
  copySafetyBackup,
  discardSharedBackups,
  findSafetyBackups,
  removeSharedBackups,
  type SafetyBackup,
} from './safety-backup-copy';
import { createNobleSha256 } from './sha256';

/** The intact safety backups on the device, for the ways out of ADR-0012 §9; never throws. */
export function finishedLiveSafetyBackups(): readonly SafetyBackup[] {
  return findSafetyBackups(createExpoLeftoverFiles(loadStoredFileStat), reportBackupInDevelopment);
}

/**
 * Makes a verified copy of the safety backup `backup` and returns its path, or null if `signal` was
 * aborted before.
 *
 * @throws {SafetyBackupCopyError} as `copySafetyBackup` does.
 */
export function copyLiveSafetyBackup(
  backup: SafetyBackup,
  signal: CancelSignal,
): Promise<string | null> {
  return copySafetyBackup({
    documentDirectory: fileUriToPath(Paths.document.uri),
    files: createExpoSupportDataFiles(),
    lock: appDataLock(),
    backup,
    signal,
    randomValues: (array) => {
      Crypto.getRandomValues(array);
    },
    createSha256: createNobleSha256,
    fileBaseName: fileBaseNameOf(backup),
    report: reportBackupInDevelopment,
  });
}

function fileBaseNameOf(backup: SafetyBackup): string {
  if (backup === 'pending') return i18n.t('backup.safety.pendingFileName');
  return backup === 'safety'
    ? i18n.t('backup.safety.fileName')
    : i18n.t('backup.safety.keptFileName');
}

/**
 * Deletes the copy when the user leaves the screen, after one still being made. Never rejects: a
 * failure is logged in development builds, and the next start tries again.
 */
export async function discardLiveSafetyBackupCopy(): Promise<void> {
  try {
    await discardSharedBackups(createExpoSupportDataFiles(), appDataLock());
  } catch (error) {
    reportBackupInDevelopment({
      name: nameOfError(error),
      code: 'error',
      step: 'safety-backup-discard',
    });
  }
}

/**
 * Step 1b of the start cleanup run (ADR-0044): deletes copies left from an earlier run. The run
 * already holds the data lock, so this does not take it again.
 *
 * @throws as `removeSharedBackups` does; the run reports it.
 */
export function discardSafetyBackupCopyAtStart(): void {
  removeSharedBackups(createExpoSupportDataFiles());
}
