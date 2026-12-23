/**
 * Wiring: the start repair on the device (ADR-0046 §2), over the app's data lock, the guard file
 * `restore-recovery.started`, the restart latch, the expo adapters of the swap, the marker and the
 * restored database, and the app's database start. The app start calls it
 * (`services/app-start/`); nothing calls the retry yet (#305).
 *
 * **Loading.** Importing this file loads no native module of `modules/`. A run loads
 * `StoredFileStat` only in `loadLatch` and `loadRepair`, both after its guard file was written, so
 * a native crash there is counted.
 *
 * **What the caller has to do** (`app-start.ts`, #305):
 * - Run the repair only if `restoreRecoveryNeed` says `needed`, before anything calls
 *   `startLiveDatabase()`: the run puts its placeholder into the database slot at once.
 * - Read the database status from the slot again after the run.
 * - Request the start cleanup and the housekeeping only after the run, and the start cleanup not at
 *   all if the result says `stoppedByGuard`.
 * - Pass a new `noticeDrawn` for every call. A signal that has settled already lets the repair begin
 *   before the notice of this attempt is drawn.
 */
import { loadRestoreLatch, loadStoredFileStat } from '../../modules/stored-file-stat';
import { createHomeDatabaseStart } from '../database/live-database';
import type { RestoredDatabaseStart } from '../database/start-after-restore';
import { RESTORE_RECOVERY_GUARD_FILE } from './backup-layout';
import type { BackupReport } from './backup-service';
import { appDataLock } from './data-lock';
import { createExpoLeftoverFiles } from './expo-leftover-files';
import { createExpoRestoreMarkerFiles } from './expo-restore-marker-files';
import { createExpoRestoreSwapFiles } from './expo-restore-swap-files';
import {
  asOpenedDatabase,
  createExpoRestoredDatabase,
  type RestoredConnection,
} from './expo-restored-database';
import { createExpoGuardFile, installedBuild } from './expo-start-cleanup';
import { readRestoreMarker } from './restore-marker';
import { databaseStartReport, loggableRecoveryReport } from './restore-recovery-log';
import {
  retryRestoreRecovery,
  runRestoreRecovery,
  type RestoreRecoveryRetryResult,
  type RestoreRecoveryRunResult,
  type RestoreRepair,
  type RunRestoreRecoveryOptions,
} from './run-restore-recovery';

/**
 * The automatic run at app start, once per runtime (`runRestoreRecovery`). The promise never
 * rejects.
 *
 * @param noticeDrawn settles once the notice about the repair is drawn.
 */
export function runLiveRestoreRecovery(
  noticeDrawn: Promise<void>,
): Promise<RestoreRecoveryRunResult> {
  return runRestoreRecovery(liveOptions(noticeDrawn));
}

/**
 * "Erneut versuchen" (`retryRestoreRecovery`). A call during a run joins it. The promise never
 * rejects.
 *
 * @param noticeDrawn settles once the notice of this attempt is drawn; a new promise per call.
 */
export function retryLiveRestoreRecovery(
  noticeDrawn: Promise<void>,
): Promise<RestoreRecoveryRetryResult> {
  return retryRestoreRecovery(liveOptions(noticeDrawn));
}

/** The same dependencies for both ways, so they share lock, database slot and running repair. */
function liveOptions(noticeDrawn: Promise<void>): RunRestoreRecoveryOptions<RestoredConnection> {
  const databaseStart = createHomeDatabaseStart((error) =>
    reportInDevelopment(databaseStartReport(error)),
  );
  return {
    lock: appDataLock(),
    noticeDrawn,
    guardFile: createExpoGuardFile(RESTORE_RECOVERY_GUARD_FILE),
    build: installedBuild,
    loadLatch: loadRestoreLatch,
    loadRepair,
    asOpenedDatabase,
    databaseStart: databaseStart.deps,
    startDatabase: databaseStart.start,
    report: reportInDevelopment,
    scope: globalThis,
  };
}

/** The adapters of one repair over one `FileStat`. Opens and changes nothing itself. */
function loadRepair(setUp: RestoredDatabaseStart['setUp']): RestoreRepair<RestoredConnection> {
  const fileStat = loadStoredFileStat();
  const leftoverFiles = createExpoLeftoverFiles(() => fileStat);
  const markerFiles = createExpoRestoreMarkerFiles(fileStat, leftoverFiles);
  return {
    files: createExpoRestoreSwapFiles(fileStat, leftoverFiles),
    database: createExpoRestoredDatabase({ fileStat, setUp }),
    readMarker: () => readRestoreMarker(markerFiles),
    now: () => Date.now(),
  };
}

/** Logs fixed identifiers in development builds only; release builds log nothing. */
function reportInDevelopment(report: BackupReport): void {
  if (__DEV__) console.warn('Start repair reported', loggableRecoveryReport(report));
}
