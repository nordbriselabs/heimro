/**
 * Wiring: "Endgültig löschen" on the device (#178), `purgeTrashGroupUnderLock` over the app's data
 * lock, the held database start, the app's clock, the names in the document directory (restore
 * markers), the session's checkpoint miss counter, the close after `rollback-failed`, and the file
 * step of #188 (`createLivePurgedFilesStep`), which deletes only files no row references any more.
 * "Papierkorb leeren" (#166, `emptyTrashUnderLock`) gets the same wiring.
 *
 * Importing this file loads no native module: the file step does so only when a purge freed a
 * file or named a document. Errors are logged in development builds only, as fixed identifiers (no path, no
 * ID, no message, no `cause`).
 */
import {
  DatabaseError,
  type EmptyTrashProgress,
  type TrashGroupSummary,
} from '@nordbrise/home-core';

import { appDataLock } from '../backup/data-lock';
import type { DataAccess } from '../data-access/data-access';
import { isDatabaseOfHeldAccess } from '../data-access/data-access-slot';
import { listDocumentNames } from '../database/expo-database-files';
import {
  closeLiveDatabaseAfterRollbackFailed,
  liveSyncDeps,
  startLiveDatabase,
} from '../database/live-database';
import { heldDatabase } from '../database/live-database-slot';
import { isDocumentCopiesError } from '../documents/document-copies';
import { createLivePurgedFilesStep } from '../housekeeping/expo-purged-files-step';
import { sessionKeptPurgedFiles } from '../housekeeping/kept-purged-files';
import { sessionWalCheckpointMisses } from '../housekeeping/wal-checkpoint-misses';
import { emptyTrashUnderLock, type EmptyTrashOutcome } from './empty-trash';
import {
  ManualPurgeStepFailedError,
  purgeTrashGroupUnderLock,
  type ManualPurgeOutcome,
} from './manual-purge';

/**
 * Deletes the group `confirmed` names for good, on the device. `readFrom` is the data access
 * `confirmed` was read through: the purge runs only in its database, and ends as `data-replaced` if
 * the app holds another one once it has the lock (#354). Never rejects.
 */
export function purgeTrashGroupLive(
  confirmed: TrashGroupSummary,
  readFrom: DataAccess,
): Promise<ManualPurgeOutcome> {
  return purgeTrashGroupUnderLock(confirmed, {
    lock: appDataLock(),
    databaseStatus: startLiveDatabase,
    isConfirmedDatabase: (database) => isDatabaseOfHeldAccess(readFrom, database),
    clock: liveSyncDeps.clock,
    documentNames: listDocumentNames,
    toleratedMarkers: () => heldDatabase()?.toleratedMarkers ?? [],
    deletePurgedFiles: createLivePurgedFilesStep(reportInDevelopment),
    checkpointMisses: sessionWalCheckpointMisses,
    keptFiles: sessionKeptPurgedFiles,
    onRollbackFailed: closeLiveDatabaseAfterRollbackFailed,
    reportError: reportInDevelopment,
  });
}

/**
 * "Papierkorb leeren" on the device (#166), with the same wiring as `purgeTrashGroupLive`, for the
 * groups `confirmed` names, each as confirmed and only in the database of `readFrom`;
 * `onProgress` gets the progress after each group. Never rejects.
 */
export function emptyTrashLive(
  confirmed: readonly TrashGroupSummary[],
  readFrom: DataAccess,
  onProgress?: (progress: EmptyTrashProgress) => void | Promise<void>,
): Promise<EmptyTrashOutcome> {
  return emptyTrashUnderLock({
    confirmed,
    lock: appDataLock(),
    databaseStatus: startLiveDatabase,
    isConfirmedDatabase: (database) => isDatabaseOfHeldAccess(readFrom, database),
    clock: liveSyncDeps.clock,
    documentNames: listDocumentNames,
    toleratedMarkers: () => heldDatabase()?.toleratedMarkers ?? [],
    deletePurgedFiles: createLivePurgedFilesStep(reportInDevelopment),
    checkpointMisses: sessionWalCheckpointMisses,
    keptFiles: sessionKeptPurgedFiles,
    onRollbackFailed: closeLiveDatabaseAfterRollbackFailed,
    reportError: reportInDevelopment,
    ...(onProgress === undefined ? {} : { onProgress }),
  });
}

/**
 * Fixed identifiers of an error of the manual purge, or of the emptying of `document-out/` in its file
 * step: its step and codes, nothing else.
 */
export function describeManualPurgeError(error: unknown): Readonly<Record<string, string>> {
  if (error instanceof ManualPurgeStepFailedError) {
    const description = { name: error.name, code: error.code, step: error.step };
    const { cause } = error;
    if (!(cause instanceof DatabaseError)) return description;
    return { ...description, causeCode: cause.detail.code };
  }
  if (isDocumentCopiesError(error)) {
    return { name: error.name, code: error.code, step: error.step };
  }
  if (error instanceof Error) return { name: 'Error' };
  return { name: typeof error };
}

function reportInDevelopment(error: unknown): void {
  if (__DEV__) console.error('Manual purge reported an error', describeManualPurgeError(error));
}
