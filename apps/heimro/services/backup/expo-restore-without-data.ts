/**
 * Wiring: a restore on the device if the start found `snapshots/` without `data/`
 * (`run-restore-without-data.ts`, ADR-0057), over the same locks, latch, slot and adapters as the normal
 * restore (`expo-restore.ts`). `startLiveRestoreWithoutData` is the entry for the screens.
 *
 * It is a call of its own, never chosen by the state alone: what the user confirms is different here
 * (ADR-0057, "Consequences"). Each of the two refuses the state of the other.
 *
 * **Only the backup screen starts one** (#518; `__tests__/config/restore-not-called.test.ts`). Loading and
 * logs are as in `expo-restore.ts`, except that `liveRestoreWithoutDataIsOffered` loads `StoredFileStat` as
 * well, once the start ended as `data-folder-unexpected`.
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
  heldStartForRestore,
  livePreparation,
  showLiveRestore,
  unlessStuck,
  type LiveRestoreAdapters,
  type LiveRestoreRequest,
  type LiveRestoreResult,
} from './expo-restore';
import { endingDatabaseNote, endLiveBlockedNote } from './expo-restore-blocked-note';
import { createExpoRestoreSwapFiles } from './expo-restore-swap-files';
import { createExpoRestoredDatabase, type RestoredConnection } from './expo-restored-database';
import { isDataMissing } from './missing-data-look';
import type { RestoreRecoveryFiles } from './restore-recovery';
import { databaseStartReport, reportRestoreInDevelopment } from './restore-recovery-log';
import { whyStartRefusesWithoutData } from './restore-start';
import { nameOf, STEP_FAILED_CODE } from './restore-steps';
import {
  runRestoreWithoutData,
  setUpStagedDatabase,
  type RunRestoreWithoutDataOptions,
} from './run-restore-without-data';
import type { RestoreCallerActions, RestoreProgress } from './shown-restore';
import { markCheckStuck } from './stuck-check';

/**
 * Whether the backup screen may offer a restore without existing data now: the start ended as
 * `data-folder-unexpected`, and the device shows exactly the state of ADR-0057 §1 (`isDataMissing`). False
 * in doubt, also if that cannot be read. Only reads; the restore looks again under the data lock.
 */
export function liveRestoreWithoutDataIsOffered(): boolean {
  const held = heldStartForRestore();
  if (held === null || whyStartRefusesWithoutData(held) !== null) return false;
  try {
    return isDataMissing(stateFiles(createLiveRestoreAdapters()), 'none');
  } catch (error) {
    reportRestoreInDevelopment({ name: nameOf(error), code: STEP_FAILED_CODE, step: 'offer-look' });
    return false;
  }
}

/** The file operations of the run, which its looks at the state read through as well. */
function stateFiles({ fileStat, leftoverFiles }: LiveRestoreAdapters): RestoreRecoveryFiles {
  return {
    ...createExpoRestoreSwapFiles(fileStat, leftoverFiles),
    list: (path) => leftoverFiles.list(path),
  };
}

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
    files: stateFiles(adapters),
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
