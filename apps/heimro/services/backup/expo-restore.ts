/**
 * Wiring: a restore in the running app on the device (`run-restore.ts`), over the app's data lock, its
 * open-save guard, the restart latch, the database slot and the expo adapters of R0 to R12. The start
 * repair after a restore that was cut off is `expo-restore-recovery.ts`. `startLiveRestore` is the entry
 * for the screens: it shows the restore over the whole app (`shown-restore.ts`).
 *
 * **Only the backup screen starts one**, and only through `startLiveRestore` (#516;
 * `__tests__/config/restore-not-called.test.ts`).
 *
 * **Loading.** Importing this file opens nothing and loads no native module of `modules/`. A run loads
 * `StoredFileStat` only under the data lock, after the database slot let the restore start, so a module
 * that does not load only refuses the restore, before anything was changed.
 *
 * **Logs.** Everything a run reports goes through `reportRestoreInDevelopment`: fixed names only, since
 * the `name` of a foreign error can carry a path, and only in development builds.
 */
import { systemClock } from '@nordbrise/home-core';
import { Paths } from 'expo-file-system';

import { loadRestoreLatch, loadStoredFileStat } from '../../modules/stored-file-stat';
import { loadRuntimeCount } from '../../modules/stored-file-stat/runtime-count';
import {
  appStartPhase,
  forgetRepairResult,
  noteRestoreStarted,
  repairProblem,
} from '../app-start/app-start';
import { renewLiveDataAccess } from '../data-access/live-data-access';
import { createHomeDatabaseStart } from '../database/live-database';
import { heldDatabase } from '../database/live-database-slot';
import type { StartedDatabase } from '../database/start-database';
import { removeLiveDocumentCopies } from '../documents/expo-document-copies';
import type { BackupExclusion } from '../files/backup-exclusion';
import {
  createDeviceBackupExclusion,
  isBackupExclusionUnavailable,
} from '../files/expo-backup-exclusion';
import { appFileSaveGuard } from '../files/file-save-guard';
import type { FileStat } from '../files/file-stat';
import { lazyFileStat } from '../files/lazy-file-stat';
import { resetCountersOfReplacedData } from '../housekeeping/replaced-data-counters';
import type { CancelSignal } from './backup-service';
import { appDataLock } from './data-lock';
import { createExpoManualBackupFiles } from './expo-backup-steps';
import {
  createExpoOpenCheckCopy,
  openExpoScratchDatabase,
  readDatabaseHeader,
} from './expo-check-copy';
import { createExpoLeftoverFiles } from './expo-leftover-files';
import { createLiveBlockedNote, endingDatabaseNote } from './expo-restore-blocked-note';
import { createExpoRestoreMarkerFiles } from './expo-restore-marker-files';
import { runLiveRestoreSafetyBackup } from './expo-restore-safety-backup';
import { createExpoRestoreSwapFiles } from './expo-restore-swap-files';
import {
  asOpenedDatabase,
  createExpoRestoredDatabase,
  type RestoredConnection,
} from './expo-restored-database';
import { createExpoStagingFiles } from './expo-staging-files';
import { installedBuild } from './expo-start-cleanup';
import { createExpoSupportDataFiles } from './expo-support-data';
import type { LeftoverFiles } from './leftover-cleanup';
import { keepNoticeTrueAfterRestore } from './restore-notice';
import { prepareRestore } from './restore-preparation';
import { databaseStartReport, reportRestoreInDevelopment } from './restore-recovery-log';
import type { PickedBackupFile, StageBackupOptions } from './restore-staging';
import { whyStartRefuses, type BeginRestoreOptions } from './restore-start';
import type { RestoreSource } from './restore-swap';
import type { RestoreToMarkerOptions } from './restore-to-marker';
import { runRestore, type RestoreOutcome, type RunRestoreOptions } from './run-restore';
import { createNobleSha256 } from './sha256';
import {
  runShownRestore,
  type RestoreCallerActions,
  type RestoreProgress,
  type ShownRestoreOptions,
} from './shown-restore';
import { checkIsStuck, markCheckStuck, toldIfStuck } from './stuck-check';

/** What a restore needs besides the device (#516). */
export interface LiveRestoreRequest {
  /**
   * The copy of the picked file, which stays the screen's to delete (ADR-0044), or a backup of the lists
   * (`listed-backup.ts`), which is only read.
   */
  readonly picked: PickedBackupFile;
  /** What the user restores from: `safety-zip` for the app's own safety backup. */
  readonly source: RestoreSource;
  /** Cancels the restore until `onCommitting`, also while it waits. */
  readonly signal: BeginRestoreOptions['signal'];
  /** The second confirmation of the folder fallback, asked while the data lock is held. */
  readonly questions: RestoreToMarkerOptions<never>['questions'];
  /** See `BeginRestoreOptions.onWaitingForSave`. */
  readonly onWaitingForSave: () => void;
  /** The bytes copied so far and their total, see `StageBackupOptions.onProgress`. */
  readonly onProgress: NonNullable<StageBackupOptions['onProgress']>;
  /** See `RestoreToMarkerOptions.onCommitting`: from now on a cancel does nothing. */
  readonly onCommitting: () => void;
  /**
   * This restore, or a backup or restore it waits for, hangs for good: `runLiveRestore` then never
   * settles, and only closing the app completely helps. Called at most once.
   */
  readonly onStuck: () => void;
}

/** What a screen passes to `startLiveRestore`; the view of the running restore adds the rest. */
export interface StartLiveRestoreRequest extends Pick<LiveRestoreRequest, 'picked' | 'source'> {
  /**
   * Makes the questions once the restore starts, since only then its signal exists
   * (`liveFolderFallbackQuestions`). After a cancel no further dialog may come: the data lock is held
   * until the question settles.
   */
  readonly questions: (signal: CancelSignal) => LiveRestoreRequest['questions'];
}

/** How a restore on the device ended. */
export interface LiveRestoreResult {
  readonly outcome:
    | RestoreOutcome
    /** An earlier backup or restore hangs and holds the data lock until the app is closed. */
    | { readonly status: 'refused'; readonly reason: 'check-stuck' };
  /**
   * What the database slot holds now, whatever the outcome. The screen shows this and never what it
   * knew before: R8 can have closed the connection of the start although the restore then ended.
   */
  readonly database: StartedDatabase | undefined;
}

/**
 * Whether the backup screen may offer a restore now. False while every one would be refused until the app
 * was closed or the start repair is done: after `restore-recovery-failed`, with `data-folder-unexpected`,
 * once only a restart helps, and while a backup or restore hangs. A restore can still be refused later.
 * With `data-folder-unexpected`, `liveRestoreWithoutDataIsOffered` may offer the other one.
 */
export function liveRestoreIsOffered(): boolean {
  const held = heldStartForRestore();
  return held !== null && whyStartRefuses(held) === null;
}

/** What the database slot holds, or null while no restore of either kind may be offered over it. */
export function heldStartForRestore(): StartedDatabase | null {
  const held = heldDatabase();
  if (held === undefined || checkIsStuck() || repairProblem(held.status) !== null) return null;
  return held;
}

/**
 * Restores the picked backup on the device, see `runRestore`.
 *
 * @throws {InvalidFileUriError} if the document directory is no `file://` URI, and what else
 *   `runRestore` throws for a wiring error, before anything was changed. Its text may hold a path: show
 *   and log only a fixed one.
 */
export function runLiveRestore(request: LiveRestoreRequest): Promise<LiveRestoreResult> {
  return unlessStuck(request, () => runRestore(liveOptions(request)));
}

/**
 * Runs `restore` unless an earlier backup or restore hangs; `onStuck` is told if one hangs now. Shared
 * with the restore without existing data (`expo-restore-without-data.ts`).
 */
export async function unlessStuck(
  { onStuck }: Pick<LiveRestoreRequest, 'onStuck'>,
  restore: () => Promise<RestoreOutcome>,
): Promise<LiveRestoreResult> {
  const outcome = checkIsStuck()
    ? ({ status: 'refused', reason: 'check-stuck' } as const)
    : await toldIfStuck(() => onStuck(), restore);
  return { outcome, database: heldDatabase() };
}

/**
 * Restores the picked backup like `runLiveRestore` and shows it over all screens from this call until
 * the user confirmed the result (#367). The promise never rejects. The caller's screen may be built
 * anew before it settles, so it is only for work that needs no screen. The user cancels it there too.
 *
 * @param actions what the buttons of the result do, as far as the view cannot do it itself.
 * @returns null if nothing was started: another restore or its result is still shown, or the start
 *   repair runs behind its notice. The two never lie over each other.
 */
export function startLiveRestore(
  { picked, source, questions }: StartLiveRestoreRequest,
  actions: RestoreCallerActions,
): Promise<LiveRestoreResult | null> | null {
  return showLiveRestore(
    (progress) =>
      runLiveRestore({ ...progress, picked, source, questions: questions(progress.signal) }),
    { withoutData: false, actions },
  );
}

/** Shows `run` as `startLiveRestore` says. */
export function showLiveRestore(
  run: (progress: RestoreProgress) => Promise<LiveRestoreResult>,
  options: Omit<ShownRestoreOptions, 'onError'>,
): Promise<LiveRestoreResult | null> | null {
  if (appStartPhase().kind === 'repairing') return null;
  return runShownRestore(
    (progress) => {
      noteRestoreStarted();
      return run(progress);
    },
    {
      ...options,
      onError: () =>
        reportRestoreInDevelopment({
          name: 'RestoreStepUnexpectedError',
          code: 'restoreStepUnexpected',
          step: 'start',
        }),
    },
  );
}

/**
 * Drops what speaks of the replaced data: an untold result of the start repair, a waiting notice about
 * an interrupted restore, and the counters. Entries set aside are still told.
 */
export function forgetReplacedData(): void {
  keepNoticeTrueAfterRestore();
  forgetRepairResult();
  resetCountersOfReplacedData();
}

/** The adapters that every step of one restore shares. */
export interface LiveRestoreAdapters {
  readonly fileStat: FileStat;
  readonly leftoverFiles: LeftoverFiles;
  /**
   * One instance for R2 and R9: it remembers whether the native module could be loaded, so a staging
   * that R2 excluded from the device backup can never become `data/` unnoticed (ADR-0039 §3).
   */
  readonly backupExclusion: BackupExclusion;
}

/** The adapters of one restore. Loads no native module itself. */
export function createLiveRestoreAdapters(): LiveRestoreAdapters {
  return {
    fileStat: lazyFileStat(loadStoredFileStat),
    leftoverFiles: createExpoLeftoverFiles(loadStoredFileStat),
    backupExclusion: createDeviceBackupExclusion(),
  };
}

/** R1–R7 on the device. */
export function livePreparation(
  { picked, onProgress }: Pick<LiveRestoreRequest, 'picked' | 'onProgress'>,
  { fileStat, leftoverFiles, backupExclusion }: LiveRestoreAdapters,
): RestoreToMarkerOptions<never>['prepare'] {
  return (step) =>
    prepareRestore({
      ...step,
      picked,
      stagingFiles: createExpoStagingFiles(fileStat),
      cleanupFiles: leftoverFiles,
      dataFiles: createExpoSupportDataFiles(),
      createSha256: createNobleSha256,
      availableDiskSpace: () => Paths.availableDiskSpace,
      onProgress,
      backupExclusion,
      liveDatabase: () => heldDatabase()?.connection?.database ?? null,
      readStagedHeader: readDatabaseHeader,
      createOpenCheckCopy: createExpoOpenCheckCopy,
      openScratchDatabase: openExpoScratchDatabase,
      clock: systemClock,
      report: reportRestoreInDevelopment,
    });
}

/** The dependencies of one restore. Loads, opens and changes nothing itself. */
function liveOptions(request: LiveRestoreRequest): RunRestoreOptions<RestoredConnection> {
  const report = reportRestoreInDevelopment;
  const adapters = createLiveRestoreAdapters();
  const { fileStat, leftoverFiles, backupExclusion } = adapters;
  const onStuck = (): void => markCheckStuck();
  const homeStart = createHomeDatabaseStart((error) => report(databaseStartReport(error)));
  return {
    start: {
      guard: appFileSaveGuard(),
      lock: appDataLock(),
      cleanup: {
        files: leftoverFiles,
        now: () => Date.now(),
        reportError: ({ name, code, step }) => report({ name, code, step }),
        // As in the start cleanup: the database start, the only writer of these files, has run.
        snapshotWritesSettled: () => heldDatabase() !== undefined,
      },
      loadRuntimeCount,
      loadLatch: loadRestoreLatch,
      onWaitingForSave: request.onWaitingForSave,
    },
    prepare: livePreparation(request, adapters),
    safetyBackup: runLiveRestoreSafetyBackup,
    questions: request.questions,
    blockedNote: createLiveBlockedNote(installedBuild()),
    commit: {
      now: () => Date.now(),
      backupExclusion,
      isExclusionUnavailable: isBackupExclusionUnavailable,
      loadLatch: loadRestoreLatch,
      markerFiles: createExpoRestoreMarkerFiles(fileStat, leftoverFiles),
    },
    files: createExpoManualBackupFiles(),
    signal: request.signal,
    onStuck,
    onCommitting: request.onCommitting,
    report,
    swap: {
      files: createExpoRestoreSwapFiles(fileStat, leftoverFiles),
      source: request.source,
      removeDocumentCopies: removeLiveDocumentCopies,
      createDatabase: (setUp) => createExpoRestoredDatabase({ fileStat, setUp, onStuck }),
      asOpenedDatabase,
      startDeps: homeStart.deps,
      // As after the start repair: this start comes after the start cleanup, which ends that note.
      startDatabase: endingDatabaseNote(() => homeStart.start()),
    },
    resetCountersOfReplacedData: forgetReplacedData,
    renewDataAccess: () => void renewLiveDataAccess(),
  };
}
