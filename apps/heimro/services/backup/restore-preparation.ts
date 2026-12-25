/**
 * R1–R7 of a restore (ADR-0012 §4): check a picked backup and leave it, checked, in
 * `restore-staging/`. Until R9 writes the marker, nothing of a restore changes `data/`: here it is
 * only read, by the space estimate (`lstat` and listings) and by R7 (the live connection).
 *
 * Template Method: `prepareRestore` runs the steps in this fixed order, each only after the one
 * before passed:
 * 1. the estimate of the safety backup, which R1's space check needs (`estimateSafetyBackup`). If
 *    something in `data/` cannot be measured, it is a lower bound: that is reported and the restore
 *    goes on, since R8 decides whether a safety backup is possible (ADR-0030, addendum of #383);
 * 2. **R1–R3** `stageBackup`;
 * 3. **R4–R7** home-core's `checkStagedBackup` on the staged database;
 * 4. deleting the staged files that R6 found no row for, never through a link.
 *
 * **Cancel.** R1 and R2 stop at their next read of the picked file. R4–R7 run to their end, since a
 * check must never be cut short, and the cancel takes effect after them. A cancel is no failure and
 * wins over one that settles after it. Once `prepared` is returned, a cancel is the caller's.
 *
 * **After a failure or cancel** `restore-staging/` is deleted, but only once every check connection
 * is closed (ADR-0012 R9): `checkStagedBackup` settles after the close, and if a close failed, the
 * folder stays and the outcome says `connectionMayBeOpen`. The caller then lets no restore start in
 * this process any more (`restore-to-marker.ts`), since its R0 would set the folder aside under a
 * connection that may be open; the leftover cleanup of the next start does that, and only the user
 * deletes the folder (ADR-0055 §4). A delete that fails is reported, and that folder goes the same
 * way, at the next start or R0.
 *
 * **A check that hangs** (R4 (a)): `onStuck` is called once and the promise stays pending for good,
 * so the caller keeps the data lock until the user closes the app.
 *
 * The caller holds the data lock and ran the leftover cleanup (R0, `runDataOperation`):
 * `restore-to-marker.ts` runs it as its R1–R7; `expo-restore.ts` wires the device.
 *
 * Logs: only `name`, `code` and `step` through `report`; never a `cause`, a `message`, a path or a
 * file name (ADR-0012 §11).
 */
import {
  BackupError,
  checkStagedBackup,
  type BackupErrorDetail,
  type BackupManifest,
  type CheckedStagedBackup,
  type CheckStagedBackupOptions,
  type OpenCheckCopy,
  type RestoreCheckStep,
  type SyncDatabase,
} from '@nordbrise/home-core';

import { joinPath } from '../database/paths';
import { CANCELLED, nameOfError } from './backup-service';
import type { LeftoverFiles } from './leftover-cleanup';
import type { RestoreMarker } from './restore-marker';
import {
  removeRestoreStaging,
  RESTORE_STAGING_CLEANUP_STEP,
  RestoreStagingError,
  stageBackup,
  type RestoreStagingFailedDetail,
  type StageBackupOptions,
  type StageBackupOutcome,
} from './restore-staging';
import { estimateSafetyBackup, type SafetyBackupEstimate } from './safety-backup-estimate';
import { FILES_ENTRY_PREFIX } from './staging-entry-sink';
import type { GapTolerantFiles } from './support-data-gaps';

/** What the check connection tells `prepareRestore` (`OpenCheckCopyDeps`). */
export interface CheckConnectionEvents {
  /** The schema load hangs for good: the open never settles. */
  onStuck(): void;
  /** Closing the connection failed, so it may still be open. */
  onNotClosed(): void;
}

/** What `prepareRestore` needs: that of `stageBackup`, except what it works out itself. */
export interface PrepareRestoreOptions extends Omit<
  StageBackupOptions,
  'safetyBackupBytes' | 'cleanupFiles'
> {
  /** Deletes the staging and single files in it, never through a link (`createExpoLeftoverFiles`). */
  readonly cleanupFiles: Pick<LeftoverFiles, 'kind' | 'removeDirectory' | 'removeFile'>;
  /** Reads the sizes in `data/` for the estimate of the safety backup. */
  readonly dataFiles: GapTolerantFiles;
  /**
   * The live connection, asked for when R4 starts, under the data lock; only read. Null if there is
   * none, because opening it failed (ADR-0012 R0): then R7 carries no rows over.
   */
  readonly liveDatabase: () => SyncDatabase | null;
  readonly readStagedHeader: CheckStagedBackupOptions['readStagedHeader'];
  /** Creates the port that opens the staged copy (`createExpoOpenCheckCopy`). */
  readonly createOpenCheckCopy: (events: CheckConnectionEvents) => OpenCheckCopy;
  readonly openScratchDatabase: CheckStagedBackupOptions['openScratchDatabase'];
  readonly clock: CheckStagedBackupOptions['clock'];
  /**
   * The check of the staged copy hangs and never ends: the app asks the user to close it. The
   * promise of `prepareRestore` stays pending, so the data lock stays held.
   */
  readonly onStuck: () => void;
}

/** Why the preparation failed: every code of R1–R7 (ADR-0012 §9, ADR-0014 §6, ADR-0030). */
export type RestorePreparationFailure = BackupErrorDetail | RestoreStagingFailedDetail;

/** How R1–R7 ended. */
export type RestorePreparationOutcome =
  /**
   * The checked backup is in `restore-staging/`. `files` and `missingFiles` are the marker's: stored
   * paths, without the `files/` prefix of the manifest's entry names, which the marker's reader
   * could not tell from a stored path.
   */
  | ({ readonly status: 'prepared' } & Pick<RestoreMarker, 'files' | 'missingFiles'>)
  /** The user cancelled; the staging is deleted. */
  | ({ readonly status: 'cancelled' } & UnpreparedEnd)
  /** A step failed; the staging is deleted. */
  | ({ readonly status: 'failed'; readonly failure: RestorePreparationFailure } & UnpreparedEnd);

/** What every end but `prepared` says about the staging. */
interface UnpreparedEnd {
  /**
   * True if closing a check connection failed, so it may still be open on the staged database. Then
   * `restore-staging/` was not deleted, and nothing may delete or rename it in this process: only a
   * full restart of the app helps.
   */
  readonly connectionMayBeOpen: boolean;
}

/** Ends before a check connection was opened, or after each one was closed. */
const CLOSED = { connectionMayBeOpen: false } as const;

/** What `stageBackup` returns after R3. */
type VerifiedStaging = Extract<StageBackupOutcome, { readonly status: 'verified' }>;

/** The step reported for a failure of R4–R7 whose detail names none. */
const CHECK_STEPS = 'R4-R7';

/** The report for an estimate that leaves out something in `data/`. */
const ESTIMATE_INCOMPLETE_REPORT = Object.freeze({
  name: 'SafetyBackupEstimateIncomplete',
  code: 'estimate-incomplete',
  step: 'R1',
});

/** The report for a staging that stays because a check connection may still be open. */
const STAGING_KEPT_REPORT = Object.freeze({
  name: 'RestoreStagingKept',
  code: 'check-not-closed',
  step: RESTORE_STAGING_CLEANUP_STEP,
});

/**
 * Runs R1–R7 on the picked file (Template Method, see the module comment). Run every call – a retry
 * included – inside its own `runDataOperation({ kind: 'restore' })`, as `stageBackup` says.
 *
 * @throws only what `report` throws: every failure is in the outcome.
 */
export async function prepareRestore(
  options: PrepareRestoreOptions,
): Promise<RestorePreparationOutcome> {
  if (options.signal.aborted) return { ...CANCELLED, ...CLOSED };
  let staged: StageBackupOutcome;
  try {
    staged = await stageBackup({ ...options, safetyBackupBytes: safetyBackupBytes(options) });
  } catch (error) {
    if (!(error instanceof RestoreStagingError)) throw error;
    return { status: 'failed', failure: error.detail, ...CLOSED };
  }
  if (staged.status === 'failed') return { status: 'failed', failure: staged.failure, ...CLOSED };
  if (staged.status === 'cancelled') return { ...CANCELLED, ...CLOSED };
  return checkStaging(options, staged);
}

/**
 * The bytes of the safety backup for R1's space check; an incomplete estimate is only reported. A
 * `data/` that cannot be confirmed as a folder ends as a failure of R1 that the backup file did not
 * cause (ADR-0030): R11 would refuse to replace it, but only after the marker is written.
 *
 * @throws {RestoreStagingError} if the estimate fails, after reporting it.
 */
function safetyBackupBytes({ stagingFiles, dataFiles, report }: PrepareRestoreOptions): number {
  let estimate: SafetyBackupEstimate;
  try {
    estimate = estimateSafetyBackup(stagingFiles.documentDirectory, dataFiles);
  } catch (error) {
    const failure = new RestoreStagingError('R1', 'internal', error);
    report({ name: failure.name, code: failure.code, step: failure.step });
    throw failure;
  }
  if (estimate.isLowerBound) report(ESTIMATE_INCOMPLETE_REPORT);
  return estimate.bytes;
}

/** R4–R7 and the files without a row; deletes the staging unless it ends `prepared`. */
async function checkStaging(
  options: PrepareRestoreOptions,
  staged: VerifiedStaging,
): Promise<RestorePreparationOutcome> {
  let mayBeOpen = false;
  /** Deletes the staging unless a connection may be open on it, and says which it was. */
  const removeStaging = (): UnpreparedEnd => {
    if (mayBeOpen) options.report(STAGING_KEPT_REPORT);
    else removeRestoreStaging(options.cleanupFiles, staged.stagingDirectory, options.report);
    return { connectionMayBeOpen: mayBeOpen };
  };
  const { manifest } = staged.verdict;
  try {
    const { unreferencedPaths } = await runChecks(options, staged, () => {
      mayBeOpen = true;
    });
    if (!options.signal.aborted) {
      removeUnreferencedFiles(options, staged.stagingDirectory, unreferencedPaths);
      return {
        status: 'prepared',
        files: markerFiles(manifest, new Set(unreferencedPaths)),
        missingFiles: manifest.missingFiles,
      };
    }
  } catch (error) {
    const end = removeStaging();
    if (options.signal.aborted) return { ...CANCELLED, ...end };
    const failure = error instanceof BackupError ? error.detail : checkFailed('R4');
    options.report({
      name: nameOfError(error),
      code: failure.code,
      step: 'step' in failure ? failure.step : CHECK_STEPS,
    });
    return { status: 'failed', failure, ...end };
  }
  return { ...CANCELLED, ...removeStaging() };
}

/** R4–R7 on the staged database. Settles only once its connection is closed or `onNotClosed` ran. */
async function runChecks(
  options: PrepareRestoreOptions,
  staged: VerifiedStaging,
  onNotClosed: () => void,
): Promise<CheckedStagedBackup> {
  return checkStagedBackup({
    stagedPath: staged.databasePath,
    manifest: staged.verdict.manifest,
    live: options.liveDatabase(),
    readStagedHeader: options.readStagedHeader,
    openCheckCopy: options.createOpenCheckCopy({ onStuck: options.onStuck, onNotClosed }),
    openScratchDatabase: options.openScratchDatabase,
    clock: options.clock,
    bytesNeeded: staged.bytesNeeded,
  });
}

/**
 * Deletes the staged files R6 found no row for (ADR-0012 R6). `removeFile` never follows a link.
 *
 * @throws {BackupError} `restore-check-failed` in R6 if one cannot be deleted: the device's failure,
 *   not the file's (ADR-0014 §1). The original error is the hidden `cause`.
 */
function removeUnreferencedFiles(
  { cleanupFiles }: PrepareRestoreOptions,
  stagingDirectory: string,
  unreferencedPaths: readonly string[],
): void {
  try {
    for (const path of unreferencedPaths) {
      cleanupFiles.removeFile(joinPath(stagingDirectory, `${FILES_ENTRY_PREFIX}${path}`));
    }
  } catch (error) {
    throw new BackupError(checkFailed('R6'), { cause: error });
  }
}

/** The staged stored files as the marker lists them: every manifest entry below `files/` but `removed`. */
function markerFiles(
  { entries }: BackupManifest,
  removed: ReadonlySet<string>,
): RestoreMarker['files'] {
  return entries
    .filter((entry) => entry.path.startsWith(FILES_ENTRY_PREFIX))
    .map(({ path, size }) => ({ path: path.slice(FILES_ENTRY_PREFIX.length), size }))
    .filter(({ path }) => !removed.has(path));
}

/** A failure in `step` that neither the backup file nor SQLite caused (ADR-0014 §1). */
function checkFailed(step: RestoreCheckStep): BackupErrorDetail {
  return { code: 'restore-check-failed', step, reason: 'error', resultCode: null };
}
