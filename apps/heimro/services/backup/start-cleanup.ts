/**
 * The start cleanup run of ADR-0025 §1: under the data lock, after the first screen, behind the
 * crash guard of §5, it empties `<cache>/support/` on every start (step 1, #250), empties
 * `<cache>/photo-pipeline/`, `<cache>/ImagePicker/`, `<cache>/Camera/` and
 * `<cache>/ImageManipulator/` under the capture lock on every start (step 1a, ADR-0027 §8), empties
 * `<cache>/shared-backup/`, `<cache>/document-out/` and `<cache>/DocumentPicker/` on every start
 * (step 1b, ADR-0044, ADR-0060 §8), ends the note that `home.db` cannot be read if this start opened
 * it (step 1c, ADR-0052, addendum point 4), runs the leftover cleanup of ADR-0012 §5 on a normal start
 * (step 2) and keeps the backup folders out of the iOS device backup on every start (step 3, ADR-0039
 * §3). Pure over injected dependencies; `expo-start-cleanup.ts` wires the real ones.
 *
 * The run never blocks the start and never fails it: `startLiveDatabase()` and the first screen
 * never wait for it or read its outcome, and every error ends in its outcome and in `reportError`.
 * Only the photo picker, the camera's shutter and the file dialog wait for its end
 * (`startCleanupEnded`).
 */
import {
  DocumentCopiesCleanupFailedError,
  DocumentGrantsRevokeFailedError,
} from '../documents/document-copies';
import type { ReportDeviceBackup } from '../files/backup-exclusion';
import type { CaptureLock } from '../photos/capture-lock';
import { reportingThatNeverThrows, type ReportError } from '../report-safely';
import { settledWithin } from '../settled-within';
import { RESTORE_STAGING_FOLDER } from './backup-layout';
import type { DataLock } from './data-lock';
import { LeftoverCleanupFailedError, type LeftoverCleanupResult } from './leftover-cleanup';
import { needsInterruptedRestoreNotice, type InterruptedRestoreNotice } from './restore-notice';
import {
  enterGuard,
  leaveGuard,
  StartCleanupGuardError,
  type GuardFile,
} from './start-cleanup-guard';

/**
 * How long the run waits for the first screen after it got the lock (ADR-0025 §1). It holds the
 * lock while it waits, so a backup, restore or support data write still gets it if the signal
 * never comes.
 */
export const FIRST_SCREEN_WAIT_CAP_MS = 5_000;

/**
 * How long the run waits for the look into `restore-staging/` that decides the text of the notice. It
 * reads 100 bytes, but the run holds the lock meanwhile, so a read that hangs must not block backups.
 */
export const STAGING_LOOK_CAP_MS = 2_000;

/** How the start cleanup run ended. */
export type StartCleanupOutcome =
  /**
   * Two runs of this build did not end, or the guard file could not be deleted, written or read
   * back exactly: nothing ran.
   */
  | 'skipped-by-guard'
  /**
   * This start's data-folder check did not return `ready`: a state start-up recovery owns, so the
   * leftover cleanup did not run and nothing was renamed or deleted.
   */
  | 'not-a-normal-start'
  /** The leftover cleanup ran and ended like this (`runLeftoverCleanup`). */
  | LeftoverCleanupResult;

/** What `runStartCleanup` needs. */
export interface StartCleanupOptions {
  readonly lock: DataLock;
  /** Settles once the first screen was shown (`FirstScreenSignal`). */
  readonly firstScreenShown: Promise<void>;
  /** Whether this start's data-folder check returned `ready`. */
  readonly normalStart: () => boolean;
  readonly guardFile: GuardFile;
  /** The identifier of the installed app build, for the guard. */
  readonly build: () => string;
  /**
   * The names in the document directory, read without `FileStat` (expo-file-system's listing),
   * for the notice about an interrupted restore. May throw.
   */
  readonly documentNames: () => readonly string[];
  /**
   * Whether a start repair of this runtime undid a restore (`undoneInRuntime`). The app then tells
   * that result itself, so the notice is not raised (ADR-0046 §6).
   */
  readonly restoreUndone: () => boolean;
  /**
   * Whether `restore-staging/` may hold entries of the user, read without `FileStat`
   * (`stagingMayHoldEntries`). Asked only if that folder is there; it decides the text of the notice,
   * and whether one that counts as shown is raised all the same. Waited for at most
   * `STAGING_LOOK_CAP_MS`.
   */
  readonly stagingMayHoldEntries: () => Promise<boolean>;
  /**
   * Whether the open data may be that of a restore. The notice then says nothing about it: nothing on
   * the device tells whether that restore was before or after the one that left `restore-staging/`
   * (ADR-0055, addendum on #524). Asked only if a notice may be raised. If it throws, that is reported
   * and counts as true.
   */
  readonly openDataMayBeRestored: () => boolean;
  /** Raises the notice about an interrupted restore for the root layout (`restore-notice.ts`). */
  readonly raiseRestoreNotice: (notice: InterruptedRestoreNotice) => void;
  /**
   * Empties `<cache>/support/` with the link-safe removal (`removeSupportData`), which loads
   * `FileStat` on its first use. May throw; the run reports the error and goes on with step 2.
   */
  readonly removeSupportData: () => void;
  /**
   * The app-wide capture lock (ADR-0027 §8): step 1a holds it while it empties
   * `<cache>/photo-pipeline/`, `<cache>/ImagePicker/`, `<cache>/Camera/` and
   * `<cache>/ImageManipulator/`, inside the run's data lock (lock order: data lock first).
   */
  readonly captureLock: CaptureLock;
  /**
   * Empties `<cache>/photo-pipeline/` with the link-safe removal (`emptyPhotoPipelineFolder`),
   * which loads `FileStat` on its first use. May throw; the run reports the error and goes on
   * with step 2.
   */
  readonly emptyPhotoPipeline: () => void;
  /**
   * Empties `<cache>/ImagePicker/` with the link-safe removal (`emptyImagePickerFolder`), which loads
   * `FileStat` on its first use. May throw; the run reports the error and goes on.
   */
  readonly emptyImagePicker: () => void;
  /**
   * Empties `<cache>/Camera/` with the link-safe removal (`emptyCameraFolder`), which loads
   * `FileStat` on its first use. May throw; the run reports the error and goes on.
   */
  readonly emptyCamera: () => void;
  /**
   * Empties `<cache>/ImageManipulator/` with the link-safe removal (`emptyImageManipulatorFolder`),
   * which loads `FileStat` on its first use. May throw; the run reports the error and goes on.
   */
  readonly emptyImageManipulator: () => void;
  /**
   * Empties `<cache>/shared-backup/` with the link-safe removal (`removeSharedBackups`), which loads
   * `FileStat` on its first use. May throw; the run reports the error and goes on with step 2.
   */
  readonly removeSharedBackups: () => void;
  /**
   * Takes back the read access to the document copies and empties `<cache>/document-out/` with the
   * link-safe removal (`removeDocumentCopies`), which loads `FileStat` on its first use. Reports a
   * failed taking back to `reportError`, which never throws. May throw; the run reports the error and
   * goes on.
   */
  readonly removeDocumentCopies: (reportError: ReportError) => void;
  /**
   * Empties `<cache>/DocumentPicker/` with the link-safe removal (`PickedCopies.empty`), which loads
   * `FileStat` on its first use. May throw; the run reports the error and goes on.
   */
  readonly emptyPickedCopies: () => void;
  /**
   * Deletes the note `<cache>/restore-blocked.json` that `data/home.db` cannot be read, if this start
   * opened it and set the connection up (`endLiveDatabaseNote`). Never throws.
   */
  readonly endRestoreBlockedNote: () => void;
  /**
   * Runs the leftover cleanup over the link-safe adapter (#175), which loads `FileStat` on its
   * first use, and reports its errors to `reportError`, which never throws. May throw, for
   * example if the adapter cannot be created.
   */
  readonly runLeftoverCleanup: (reportError: ReportError) => LeftoverCleanupResult;
  /**
   * Step 3 (ADR-0039 §3): sets the device backup attribute on `backups/` and `snapshots/` and
   * clears it on `data/` if it was set (`applyDeviceBackupExclusionAtStart`), loading the native
   * modules on first use. Reports through `report`; may throw, which the run reports. Its outcome
   * never changes the run's.
   */
  readonly excludeFromDeviceBackup: (report: ReportDeviceBackup) => void;
  /** Receives every error, for development logs (`describeStartCleanupError`). */
  readonly reportError: ReportError;
}

/**
 * Requests the data lock at once and, once it holds it, runs the start cleanup:
 * 1. Waits for the first screen, at most `FIRST_SCREEN_WAIT_CAP_MS`.
 * 2. On a normal start only, raises the notice about an interrupted restore if one is owed
 *    (ADR-0025 §4). Before the guard, so a skipped run still raises it, and before step 7 sets
 *    `restore-staging/` aside, since what that folder holds decides the text. If the folder may hold
 *    entries but the notice counts as shown, it is raised after step 9, once the folder is set aside.
 * 3. Enters the crash guard; skips the run if the guard says so.
 * 4. On every start, empties `<cache>/support/` (ADR-0025 §1, step 1). A failure is reported and
 *    does not skip the steps after it.
 * 5. On every start, takes the capture lock, waiting for a running capture phase, and empties
 *    `<cache>/photo-pipeline/`, then `<cache>/ImagePicker/`, `<cache>/Camera/` and
 *    `<cache>/ImageManipulator/` in the same way (ADR-0027 §8 and its addenda on #536 and #542, step
 *    1a). A failure of one is reported and skips neither the others nor the steps after it.
 * 6. On every start, a restore marker or not, empties `<cache>/shared-backup/`, then
 *    `<cache>/document-out/` and `<cache>/DocumentPicker/` (ADR-0044, ADR-0060 §8, step 1b). A failure
 *    of one is reported and skips neither the others nor the steps after it. Then ends the note that
 *    `home.db` cannot be read, if this start opened it (ADR-0052, addendum point 4, step 1c).
 * 7. On a normal start only, runs the leftover cleanup (ADR-0025 §1, step 2).
 * 8. On every start, keeps the backup folders out of the iOS device backup (ADR-0039 §3, step 3),
 *    also when an earlier step failed. A failure is reported and changes no outcome.
 * 9. Deletes the guard file, in every outcome of steps 4 to 8.
 *
 * The lock is requested synchronously, so every backup, restore or support data write asked for
 * later queues behind the run. The run does not block writes: it never touches `data/`'s content
 * (step 3 only clears its device backup attribute if it was set). The returned promise never
 * rejects.
 */
export function runStartCleanup(options: StartCleanupOptions): Promise<StartCleanupOutcome> {
  // A throwing reporter must not turn a caught error into a rejected run: every `catch` of the run
  // and of the guard reports through this wrapper.
  const guarded = { ...options, reportError: reportingThatNeverThrows(options.reportError) };
  return options.lock.runExclusive(() => cleanUpAfterFirstScreen(guarded), {
    blocksWrites: false,
  });
}

async function cleanUpAfterFirstScreen(options: StartCleanupOptions): Promise<StartCleanupOutcome> {
  await settledWithin(options.firstScreenShown, FIRST_SCREEN_WAIT_CAP_MS);
  const heldBack = await raiseRestoreNoticeIfOwed(options);
  try {
    return await cleanUpBehindGuard(options);
  } catch (error) {
    // Only a throwing `build` or `normalStart` gets here; the guard and cleanup catch their own.
    options.reportError(error);
    return 'failed';
  } finally {
    if (heldBack !== null) raiseHeldBackNotice(options, heldBack);
  }
}

async function cleanUpBehindGuard(options: StartCleanupOptions): Promise<StartCleanupOutcome> {
  const { guardFile, reportError } = options;
  if (!enterGuard({ file: guardFile, build: options.build(), reportError })) {
    return 'skipped-by-guard';
  }
  try {
    removeSupportDataSafely(options);
    await emptyPhotoPipelineSafely(options);
    await emptyImagePickerSafely(options);
    await emptyCameraSafely(options);
    await emptyImageManipulatorSafely(options);
    removeSharedBackupsSafely(options);
    removeDocumentCopiesSafely(options);
    emptyPickedCopiesSafely(options);
    options.endRestoreBlockedNote();
    try {
      if (!options.normalStart()) return 'not-a-normal-start';
      return runLeftoverCleanupSafely(options);
    } finally {
      // Whatever step 2 did, also when `normalStart` threw: step 3 runs and changes no outcome.
      excludeFromDeviceBackupSafely(options);
    }
  } finally {
    leaveGuard(guardFile, reportError);
  }
}

/**
 * Raises the notice about an interrupted restore on a normal start that found `restore-staging/`
 * without `restore-interrupted.noticed`, unless a repair of this runtime undid it.
 * Needs no `FileStat`. Never rejects: an error is reported, and the notice is then not raised on this
 * start.
 *
 * @returns the notice that was held back although the folder may hold entries of the user, since
 *   `restore-interrupted.noticed` is there; else null. A power loss can bring that file back from an
 *   earlier restore, so it does not prove that the user was told about this folder
 *   (`raiseHeldBackNotice`).
 */
async function raiseRestoreNoticeIfOwed(
  options: StartCleanupOptions,
): Promise<InterruptedRestoreNotice | null> {
  try {
    if (!options.normalStart() || options.restoreUndone()) return null;
    const names = options.documentNames();
    if (!names.includes(RESTORE_STAGING_FOLDER)) return null;
    const mayHoldEntries = await stagingMayHoldEntriesWithinCap(options);
    const isOwed = needsInterruptedRestoreNotice(names);
    if (!isOwed && !mayHoldEntries) return null;
    const notice = noticeAbout(options, mayHoldEntries);
    if (!isOwed) return notice;
    options.raiseRestoreNotice(notice);
  } catch (error) {
    options.reportError(error);
  }
  return null;
}

/** What the notice may say; `unclear` unless the open data was surely never restored. */
function noticeAbout(
  options: StartCleanupOptions,
  mayHoldEntries: boolean,
): InterruptedRestoreNotice {
  try {
    if (options.openDataMayBeRestored()) return 'unclear';
  } catch (error) {
    options.reportError(error);
    return 'unclear';
  }
  return mayHoldEntries ? 'entries-aside' : 'unchanged';
}

/**
 * Raises a notice that was held back, once the cleanup has set `restore-staging/` aside. While the
 * folder stays, nothing is said, so the notice does not repeat on every start; at worst the user reads
 * it once more when the folder is set aside at last. Never throws: an error is reported.
 */
function raiseHeldBackNotice(options: StartCleanupOptions, notice: InterruptedRestoreNotice): void {
  try {
    if (options.documentNames().includes(RESTORE_STAGING_FOLDER)) return;
    options.raiseRestoreNotice(notice);
  } catch (error) {
    options.reportError(error);
  }
}

/**
 * `stagingMayHoldEntries`, but true if it fails (which is reported) or takes longer than
 * `STAGING_LOOK_CAP_MS`: the notice must not say "unchanged" without knowing it. An answer after that
 * is ignored.
 */
async function stagingMayHoldEntriesWithinCap(options: StartCleanupOptions): Promise<boolean> {
  const answer = { mayHoldEntries: true };
  const look = async (): Promise<void> => {
    try {
      answer.mayHoldEntries = await options.stagingMayHoldEntries();
    } catch (error) {
      options.reportError(error);
    }
  };
  await settledWithin(look(), STAGING_LOOK_CAP_MS);
  return answer.mayHoldEntries;
}

/**
 * Step 1: empties `<cache>/support/` on every start, whatever the data folder's state (ADR-0025
 * §1). Never throws: an error is reported as a `SupportDataAtStartError`, so the leftover cleanup
 * still runs, and the support data stays until a later run or the next support data write.
 */
function removeSupportDataSafely(options: StartCleanupOptions): void {
  try {
    options.removeSupportData();
  } catch (error) {
    options.reportError(new SupportDataAtStartError(error));
  }
}

/**
 * Step 1 of the run, emptying `<cache>/support/`, failed. `message` is fixed and holds no path;
 * the original error is the `cause`, which is never logged (ADR-0025 §6).
 */
export class SupportDataAtStartError extends Error {
  override readonly name = 'SupportDataAtStartError';
  readonly code = 'supportDataAtStartFailed';
  readonly step = 'support-data';

  constructor(cause: unknown) {
    super('removing the support data at start failed', { cause });
  }
}

/**
 * Step 1a: empties `<cache>/photo-pipeline/` on every start, whatever the data folder's state
 * (ADR-0027 §8), while holding the capture lock, so it never deletes a file of a running capture
 * and no capture moves a file in meanwhile. The lock is held only for this bounded step and
 * released when it settles, also on failure. Never rejects: an error is reported as a
 * `PhotoPipelineCleanupFailedError`, so the leftover cleanup still runs, and the files stay until
 * a later run.
 */
async function emptyPhotoPipelineSafely(options: StartCleanupOptions): Promise<void> {
  try {
    await options.captureLock.runExclusive(async () => options.emptyPhotoPipeline());
  } catch (error) {
    options.reportError(new PhotoPipelineCleanupFailedError(error));
  }
}

/**
 * Step 1a of the run, emptying `<cache>/photo-pipeline/`, failed (ADR-0027 §8). `message` is fixed
 * and holds no path or name; the original error is the `cause`, which is never logged (ADR-0025
 * §6).
 */
export class PhotoPipelineCleanupFailedError extends Error {
  override readonly name = 'PhotoPipelineCleanupFailedError';
  readonly code = 'photoPipelineCleanupFailed';
  readonly step = 'photo-pipeline';

  constructor(cause: unknown) {
    super('emptying the photo pipeline folder at start failed', { cause });
  }
}

/**
 * The second folder of step 1a: empties `<cache>/ImagePicker/` on every start (ADR-0027, addendum on
 * #536), also when `<cache>/photo-pipeline/` failed, and under the capture lock like it. That lock
 * does not cover the picker itself, which opens only after the run (`startCleanupEnded`). Never
 * rejects: an error is reported as an `ImagePickerCleanupFailedError`, and the later steps still run.
 */
async function emptyImagePickerSafely(options: StartCleanupOptions): Promise<void> {
  try {
    await options.captureLock.runExclusive(async () => options.emptyImagePicker());
  } catch (error) {
    options.reportError(new ImagePickerCleanupFailedError(error));
  }
}

/**
 * Step 1a of the run, emptying `<cache>/ImagePicker/`, failed (ADR-0027, addendum on #536).
 * `message` is fixed and holds no path or name; the original error is the `cause`, which is never
 * logged (ADR-0025 §6).
 */
export class ImagePickerCleanupFailedError extends Error {
  override readonly name = 'ImagePickerCleanupFailedError';
  readonly code = 'imagePickerCleanupFailed';
  readonly step = 'image-picker';

  constructor(cause: unknown) {
    super('emptying the image picker folder at start failed', { cause });
  }
}

/**
 * The third folder of step 1a: empties `<cache>/Camera/` on every start (ADR-0027, addendum on #542),
 * also when a folder before it failed, and under the capture lock like them. That lock does not cover
 * the camera itself, which shoots only after the run (`startCleanupEnded`). Never rejects: an error
 * is reported as a `CameraCleanupFailedError`, and the later steps still run.
 */
async function emptyCameraSafely(options: StartCleanupOptions): Promise<void> {
  try {
    await options.captureLock.runExclusive(async () => options.emptyCamera());
  } catch (error) {
    options.reportError(new CameraCleanupFailedError(error));
  }
}

/**
 * Step 1a of the run, emptying `<cache>/Camera/`, failed (ADR-0027, addendum on #542). `message` is
 * fixed and holds no path or name; the original error is the `cause`, which is never logged
 * (ADR-0025 §6).
 */
export class CameraCleanupFailedError extends Error {
  override readonly name = 'CameraCleanupFailedError';
  readonly code = 'cameraCleanupFailed';
  readonly step = 'camera';

  constructor(cause: unknown) {
    super('emptying the camera folder at start failed', { cause });
  }
}

/**
 * The fourth folder of step 1a: empties `<cache>/ImageManipulator/` on every start (ADR-0027,
 * addendum on #542), also when a folder before it failed. The library saves there only inside a
 * capture's processing phase, which the capture lock held here keeps out. Never rejects: an error is
 * reported as an `ImageManipulatorCleanupFailedError`, and the later steps still run.
 */
async function emptyImageManipulatorSafely(options: StartCleanupOptions): Promise<void> {
  try {
    await options.captureLock.runExclusive(async () => options.emptyImageManipulator());
  } catch (error) {
    options.reportError(new ImageManipulatorCleanupFailedError(error));
  }
}

/**
 * Step 1a of the run, emptying `<cache>/ImageManipulator/`, failed (ADR-0027, addendum on #542).
 * `message` is fixed and holds no path or name; the original error is the `cause`, which is never
 * logged (ADR-0025 §6).
 */
export class ImageManipulatorCleanupFailedError extends Error {
  override readonly name = 'ImageManipulatorCleanupFailedError';
  readonly code = 'imageManipulatorCleanupFailed';
  readonly step = 'image-manipulator';

  constructor(cause: unknown) {
    super('emptying the image manipulator folder at start failed', { cause });
  }
}

/**
 * Step 1b: empties `<cache>/shared-backup/` on every start, whatever the data folder's state
 * (ADR-0044). Never throws: an error is reported as a `SharedBackupAtStartError`, so the steps after
 * it still run, and the copy stays until a later run or the next copy.
 */
function removeSharedBackupsSafely(options: StartCleanupOptions): void {
  try {
    options.removeSharedBackups();
  } catch (error) {
    options.reportError(new SharedBackupAtStartError(error));
  }
}

/**
 * Step 1b of the run, emptying `<cache>/shared-backup/`, failed. `message` is fixed and holds no
 * path; the original error is the `cause`, which is never logged (ADR-0025 §6).
 */
export class SharedBackupAtStartError extends Error {
  override readonly name = 'SharedBackupAtStartError';
  readonly code = 'sharedBackupAtStartFailed';
  readonly step = 'shared-backup';

  constructor(cause: unknown) {
    super('removing the shared backup copy at start failed', { cause });
  }
}

/**
 * The second folder of step 1b: empties `<cache>/document-out/` on every start, whatever the data
 * folder's state (ADR-0060 §8), also when `<cache>/shared-backup/` failed. Never throws: an error is
 * reported as a `DocumentCopiesCleanupFailedError`, so the steps after it still run, and the copies
 * stay until a later run or the next copy.
 */
function removeDocumentCopiesSafely(options: StartCleanupOptions): void {
  try {
    options.removeDocumentCopies(options.reportError);
  } catch (error) {
    options.reportError(new DocumentCopiesCleanupFailedError({ cause: error }));
  }
}

/**
 * The third folder of step 1b: empties `<cache>/DocumentPicker/` on every start, whatever the data
 * folder's state (ADR-0044), also when a folder before it failed. That includes a copy that was cut
 * off when the system ended the app. Never throws: an error is reported as a
 * `PickedCopiesAtStartError`, so the steps after it still run, and the copies stay until the next pick
 * or a later run.
 */
function emptyPickedCopiesSafely(options: StartCleanupOptions): void {
  try {
    options.emptyPickedCopies();
  } catch (error) {
    options.reportError(new PickedCopiesAtStartError(error));
  }
}

/**
 * Step 1b of the run, emptying `<cache>/DocumentPicker/`, failed. `message` is fixed and holds no
 * path; the original error is the `cause`, which is never logged (ADR-0025 §6).
 */
export class PickedCopiesAtStartError extends Error {
  override readonly name = 'PickedCopiesAtStartError';
  readonly code = 'pickedCopiesAtStartFailed';
  readonly step = 'picked-copies';

  constructor(cause: unknown) {
    super('emptying the folder of picked files at start failed', { cause });
  }
}

function runLeftoverCleanupSafely(options: StartCleanupOptions): LeftoverCleanupResult {
  try {
    return options.runLeftoverCleanup(options.reportError);
  } catch (error) {
    options.reportError(error);
    return 'failed';
  }
}

/**
 * Step 3: keeps the backup folders out of the iOS device backup on every start, whatever the data
 * folder's state (ADR-0039 §3). Never throws: every report becomes a
 * `DeviceBackupExclusionAtStartError`, and so does an error of the step itself.
 */
function excludeFromDeviceBackupSafely(options: StartCleanupOptions): void {
  try {
    options.excludeFromDeviceBackup((report) =>
      options.reportError(new DeviceBackupExclusionAtStartError(report)),
    );
  } catch (error) {
    options.reportError(
      new DeviceBackupExclusionAtStartError({ code: 'error', step: DEVICE_BACKUP_STEP }, error),
    );
  }
}

/** The step of step 3's own failure, which no folder's report names. */
const DEVICE_BACKUP_STEP = 'device-backup-start';

/**
 * Step 3 of the run reported something (ADR-0039 §3): a folder whose attribute could not be set or
 * read, a refused path, or `data/` whose attribute was cleared. `code` and `step` are the fixed
 * identifiers of the report; `message` is fixed and holds no path, and the original error, if any,
 * is the `cause`, which is never logged (ADR-0025 §6).
 */
export class DeviceBackupExclusionAtStartError extends Error {
  override readonly name = 'DeviceBackupExclusionAtStartError';
  readonly code: string;
  readonly step: string;

  constructor(report: { readonly code: string; readonly step: string }, cause?: unknown) {
    super('keeping the backup folders out of the device backup at start reported', { cause });
    this.code = report.code;
    this.step = report.step;
  }
}

/** The "first screen shown" signal of this runtime. */
export interface FirstScreenSignal {
  /** Settles once `markShown` was called. */
  readonly shown: Promise<void>;
  /** Called by the root layout once the screens are mounted. Calling it again does nothing. */
  readonly markShown: () => void;
}

/** The start cleanup state of one runtime, in a `globalThis` slot (see `startCleanupOnce`). */
interface StartCleanupSlot {
  readonly firstScreen: FirstScreenSignal;
  run: Promise<StartCleanupOutcome> | null;
}

/** The `globalThis` property of the slot. Named for the app, so no library can collide with it. */
const SLOT_PROPERTY = '__nordbriseHeimroStartCleanup';

declare global {
  /** The start cleanup of this JavaScript runtime; see `start-cleanup.ts`. */
  var __nordbriseHeimroStartCleanup: StartCleanupSlot | undefined;
}

/** Where the slot lives: `globalThis` in the app, a plain object in tests. */
export type StartCleanupScope = Partial<Pick<typeof globalThis, typeof SLOT_PROPERTY>>;

/**
 * The slot of this runtime, created on first use. In `globalThis`, like the database handle
 * (`live-database-slot.ts`): Fast Refresh re-runs `_layout.tsx` and would reset a module variable.
 */
function startCleanupSlot(scope: StartCleanupScope): StartCleanupSlot {
  const held = scope[SLOT_PROPERTY];
  if (held !== undefined) return held;
  let markShown: () => void = () => undefined;
  const shown = new Promise<void>((resolve) => {
    markShown = resolve;
  });
  const slot: StartCleanupSlot = { firstScreen: { shown, markShown }, run: null };
  scope[SLOT_PROPERTY] = slot;
  return slot;
}

/** The "first screen shown" signal of this runtime; the same one on every call. */
export function firstScreenSignal(scope: StartCleanupScope = globalThis): FirstScreenSignal {
  return startCleanupSlot(scope).firstScreen;
}

/**
 * Calls `start` once per runtime and returns its run; every later call, also from a module that
 * Fast Refresh re-ran, returns the same run without calling `start`.
 */
export function startCleanupOnce(
  start: (firstScreen: FirstScreenSignal) => Promise<StartCleanupOutcome>,
  scope: StartCleanupScope = globalThis,
): Promise<StartCleanupOutcome> {
  const slot = startCleanupSlot(scope);
  slot.run ??= start(slot.firstScreen);
  return slot.run;
}

/**
 * Settles once the run of this runtime has ended, in whatever outcome; never rejects. Every wait
 * inside the run is bounded, so this one ends too. Settles at once if no run was requested, and
 * requests none: the app start leaves it out only when the crash guard stopped the start repair
 * (ADR-0046 §2), and then no data is open that a photo could go to.
 */
export async function startCleanupEnded(scope: StartCleanupScope = globalThis): Promise<void> {
  await scope[SLOT_PROPERTY]?.run;
}

/** The `name` logged for every error that is not one of the run's own step errors. */
const OTHER_ERROR_NAME = 'Error';

/**
 * The loggable kind of an error of the run (ADR-0025 §6): for the app's own step errors, their
 * fixed `name`, `code` and `step`; for any other error, the fixed name `'Error'`, because a
 * foreign or native error can carry any text in its `name`; for a thrown non-error, its `typeof`.
 * Never a path, `message`, `cause`, `stack` or native text.
 */
export function describeStartCleanupError(error: unknown): Readonly<Record<string, string>> {
  if (
    error instanceof LeftoverCleanupFailedError ||
    error instanceof StartCleanupGuardError ||
    error instanceof SupportDataAtStartError ||
    error instanceof PhotoPipelineCleanupFailedError ||
    error instanceof ImagePickerCleanupFailedError ||
    error instanceof CameraCleanupFailedError ||
    error instanceof ImageManipulatorCleanupFailedError ||
    error instanceof SharedBackupAtStartError ||
    error instanceof DocumentCopiesCleanupFailedError ||
    error instanceof DocumentGrantsRevokeFailedError ||
    error instanceof PickedCopiesAtStartError ||
    error instanceof DeviceBackupExclusionAtStartError
  ) {
    return { name: error.name, code: error.code, step: error.step };
  }
  if (error instanceof Error) return { name: OTHER_ERROR_NAME };
  return { name: typeof error };
}
