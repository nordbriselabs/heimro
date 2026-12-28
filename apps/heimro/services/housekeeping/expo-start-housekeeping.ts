/**
 * Wiring: the housekeeping round at app start on the device (#192; `start-housekeeping.ts`), over
 * the app's data lock, the held database start, the app's clock, the names in the document
 * directory (restore markers), the session's counters, the close after `rollback-failed`, the file
 * step of #188 and the checkpoint retry (ADR-0028 §2). The orphan cleanup stays a no-op until #50.
 * The app start (`services/app-start/`) calls `requestStartHousekeeping` right after
 * `requestStartCleanup`, both at module scope or after the start repair; on a normal start it reads the newest stored time on the live database
 * right then, before the first screen, for the purge's clock guard (`start-housekeeping.ts`).
 *
 * The files the file step left are counted in `sessionKeptPurgedFiles` (its pending count), which
 * the trash and the More tab take for the calm note (#167).
 *
 * Importing this file loads no native module: the file step does so only when a purge freed a
 * file or named a document. Errors are logged in development builds only, through
 * `describeHousekeepingError`: fixed identifiers, never a path, message or `cause`.
 */
import {
  createInMemoryPurgeSkipCounter,
  readNewestStoredTime,
  type PurgeSkipCounter,
} from '@nordbrise/home-core';

import { appDataLock } from '../backup/data-lock';
import { listDocumentNames } from '../database/expo-database-files';
import {
  closeLiveDatabaseAfterRollbackFailed,
  liveSyncDeps,
  startLiveDatabase,
} from '../database/live-database';
import { heldDatabase } from '../database/live-database-slot';
import { createLivePurgedFilesStep } from './expo-purged-files-step';
import {
  createCheckpointRetry,
  describeHousekeepingError,
  PLACEHOLDER_SLOTS,
  runHousekeeping,
} from './housekeeping-run';
import { sessionKeptPurgedFiles } from './kept-purged-files';
import {
  runHousekeepingAtStart,
  startHousekeepingOnce,
  type StartHousekeepingOutcome,
} from './start-housekeeping';
import { sessionWalCheckpointMisses } from './wal-checkpoint-misses';

/**
 * Where the clock guard counts its skips this session (ADR-0026 §3: device-local, in memory).
 * The support data does not read it yet. Kept after a restore; why is in `replaced-data-counters.ts`.
 */
export const sessionPurgeSkips: PurgeSkipCounter = createInMemoryPurgeSkipCounter();

/**
 * Requests the round once per runtime; a Fast Refresh re-run of the root layout gets the same run.
 * Never throws, and the returned promise never rejects; nothing at start waits for it.
 */
export function requestStartHousekeeping(): Promise<StartHousekeepingOutcome> {
  return startHousekeepingOnce(() =>
    runHousekeepingAtStart({
      heldStart: () => heldDatabase(),
      documentNames: listDocumentNames,
      readNewestStoredTime,
      run: (newestStoredTimeAtStart) =>
        runHousekeeping({
          newestStoredTimeAtStart,
          lock: appDataLock(),
          databaseStatus: startLiveDatabase,
          clock: liveSyncDeps.clock,
          documentNames: listDocumentNames,
          toleratedMarkers: () => heldDatabase()?.toleratedMarkers ?? [],
          skipCounter: sessionPurgeSkips,
          checkpointMisses: sessionWalCheckpointMisses,
          keptFiles: sessionKeptPurgedFiles,
          slots: {
            deletePurgedFiles: createLivePurgedFilesStep(reportInDevelopment),
            retryCheckpoint: createCheckpointRetry(sessionWalCheckpointMisses),
            cleanUpOrphans: PLACEHOLDER_SLOTS.cleanUpOrphans,
          },
          onRollbackFailed: closeLiveDatabaseAfterRollbackFailed,
          reportError: reportInDevelopment,
        }),
      reportError: reportInDevelopment,
    }),
  );
}

/** Logs fixed identifiers of an error of the round, in development builds only. */
export function reportInDevelopment(error: unknown): void {
  if (__DEV__) console.error('Housekeeping reported an error', describeHousekeepingError(error));
}
