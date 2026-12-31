/**
 * Wiring: a restore on the device if the start found `snapshots/` without `data/`
 * (`run-restore-without-data.ts`, ADR-0057), over the same locks, latch, slot and adapters as the normal
 * restore (`expo-restore.ts`). `startLiveRestoreWithoutData` is the entry for the screens.
 *
 * It is a call of its own, never chosen by the state alone: what the user confirms is different here
 * (ADR-0057, "Consequences"). Each of the two refuses the state of the other.
 *
 * **Nothing in `app/` or `features/` may call it yet**: the button, the confirmation and the texts come
 * with #518. Loading and logs are as in `expo-restore.ts`.
 */
import { loadRestoreLatch } from '../../modules/stored-file-stat';
import { loadRuntimeCount } from '../../modules/stored-file-stat/runtime-count';
import { renewLiveDataAccess } from '../data-access/live-data-access';
import { createHomeDatabaseStart } from '../database/live-database';
import { isBackupExclusionUnavailable } from '../files/expo-backup-exclusion';
import { appFileSaveGuard } from '../files/file-save-guard';
import { RESTORE_STAGING_FOLDER } from './backup-layout';
import { appDataLock } from './data-lock';
import {
  createLiveRestoreAdapters,
  forgetReplacedData,
  livePreparation,
  showLiveRestore,
  unlessStuck,
  type LiveRestoreRequest,
  type LiveRestoreResult,
} from './expo-restore';
import { endingDatabaseNote, endLiveBlockedNote } from './expo-restore-blocked-note';
import { createExpoRestoreSwapFiles } from './expo-restore-swap-files';
import { createExpoRestoredDatabase, type RestoredConnection } from './expo-restored-database';
import { databaseStartReport, reportRestoreInDevelopment } from './restore-recovery-log';
import {
  runRestoreWithoutData,
  setUpStagedDatabase,
  type RunRestoreWithoutDataOptions,
} from './run-restore-without-data';
import type { RestoreCallerActions, RestoreProgress } from './shown-restore';
import { markCheckStuck } from './stuck-check';

/** A `LiveRestoreRequest` without what only a restore with existing data asks for. */
export type LiveRestoreWithoutDataRequest = Omit<LiveRestoreRequest, 'source' | 'questions'>;

/**
 * Restores the picked backup where there is no data, see `runRestoreWithoutData`.
 *
 * @throws as `runLiveRestore`.
 */
export function runLiveRestoreWithoutData(
  request: LiveRestoreWithoutDataRequest,
): Promise<LiveRestoreResult> {
  return unlessStuck(request, () => runRestoreWithoutData(liveOptions(request)));
}

/**
 * `runLiveRestoreWithoutData`, shown over the whole app as `startLiveRestore` does. Marked as such, since
 * most of its ends need texts of their own (`restore-result-message.ts`).
 */
export function startLiveRestoreWithoutData(
  request: Omit<LiveRestoreWithoutDataRequest, keyof RestoreProgress>,
  actions: RestoreCallerActions,
): Promise<LiveRestoreResult | null> | null {
  return showLiveRestore((progress) => runLiveRestoreWithoutData({ ...request, ...progress }), {
    withoutData: true,
    actions,
  });
}

/** The dependencies of one restore. Loads, opens and changes nothing itself. */
function liveOptions(
  request: LiveRestoreWithoutDataRequest,
): RunRestoreWithoutDataOptions<RestoredConnection> {
  const report = reportRestoreInDevelopment;
  const adapters = createLiveRestoreAdapters();
  const { fileStat, leftoverFiles, backupExclusion } = adapters;
  const onStuck = (): void => markCheckStuck();
  const homeStart = createHomeDatabaseStart((error) => report(databaseStartReport(error)));
  return {
    start: {
      guard: appFileSaveGuard(),
      lock: appDataLock(),
      loadRuntimeCount,
      loadLatch: loadRestoreLatch,
      onWaitingForSave: request.onWaitingForSave,
    },
    prepare: livePreparation(request, adapters),
    files: {
      ...createExpoRestoreSwapFiles(fileStat, leftoverFiles),
      list: (path) => leftoverFiles.list(path),
    },
    cleanupFiles: leftoverFiles,
    backupExclusion,
    isExclusionUnavailable: isBackupExclusionUnavailable,
    loadLatch: loadRestoreLatch,
    now: () => Date.now(),
    database: createExpoRestoredDatabase({
      fileStat,
      folder: RESTORE_STAGING_FOLDER,
      setUp: setUpStagedDatabase,
      onStuck,
    }),
    startDatabase: endingDatabaseNote(() => homeStart.start()),
    endBlockedNote: endLiveBlockedNote,
    resetCountersOfReplacedData: forgetReplacedData,
    renewDataAccess: () => void renewLiveDataAccess(),
    signal: request.signal,
    onStuck,
    onCommitting: request.onCommitting,
    report,
  };
}
