/**
 * Wiring: "Endgültig löschen" on the device (#178), `purgeTrashGroupUnderLock` over the app's data
 * lock, the held database start, the app's clock, the names in the document directory (restore
 * markers), the session's checkpoint miss counter, the close after `rollback-failed`, and the file
 * step of #188 (`createLivePurgedFilesStep`), which deletes only files no row references any more.
 *
 * Importing this file loads no native module: the file step loads its `FileTree` only when a purge
 * freed a file. Errors are logged in development builds only, as fixed identifiers (no path, no
 * ID, no message, no `cause`).
 */
import { DatabaseError, type TrashGroupSummary } from '@nordbrise/home-core';
import { Paths } from 'expo-file-system';

import { appDataLock } from '../backup/data-lock';
import {
  closeLiveDatabaseAfterRollbackFailed,
  liveSyncDeps,
  startLiveDatabase,
} from '../database/live-database';
import { createLivePurgedFilesStep } from '../housekeeping/expo-purged-files-step';
import { sessionKeptPurgedFiles } from '../housekeeping/kept-purged-files';
import { sessionWalCheckpointMisses } from '../housekeeping/wal-checkpoint-misses';
import {
  ManualPurgeStepFailedError,
  purgeTrashGroupUnderLock,
  type ManualPurgeOutcome,
} from './manual-purge';

/** Deletes the group `confirmed` names for good, on the device. Never rejects. */
export function purgeTrashGroupLive(confirmed: TrashGroupSummary): Promise<ManualPurgeOutcome> {
  return purgeTrashGroupUnderLock(confirmed, {
    lock: appDataLock(),
    databaseStatus: startLiveDatabase,
    clock: liveSyncDeps.clock,
    documentNames: () => Paths.document.list().map((entry) => entry.name),
    deletePurgedFiles: createLivePurgedFilesStep(),
    checkpointMisses: sessionWalCheckpointMisses,
    keptFiles: sessionKeptPurgedFiles,
    onRollbackFailed: closeLiveDatabaseAfterRollbackFailed,
    reportError: reportInDevelopment,
  });
}

/** Fixed identifiers of an error of the manual purge: its step and codes, nothing else. */
export function describeManualPurgeError(error: unknown): Readonly<Record<string, string>> {
  if (error instanceof ManualPurgeStepFailedError) {
    const description = { name: error.name, code: error.code, step: error.step };
    const { cause } = error;
    if (!(cause instanceof DatabaseError)) return description;
    return { ...description, causeCode: cause.detail.code };
  }
  if (error instanceof Error) return { name: 'Error' };
  return { name: typeof error };
}

function reportInDevelopment(error: unknown): void {
  if (__DEV__) console.error('Manual purge reported an error', describeManualPurgeError(error));
}
