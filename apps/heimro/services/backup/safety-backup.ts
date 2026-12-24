/**
 * R8 of a restore: the safety backup of the current data into `backups/safety/pending.zip`
 * (ADR-0012 R8 and §6, as replaced by ADR-0013 §6). It runs B2–B9 through `runBackupSteps`, the
 * same pipeline as the manual backup, and adds what ADR-0013 §6 asks of a restore. Before all of it
 * R8 checks that `pending.zip` and `pending.zip.partial` are free, and otherwise ends as `failed`
 * (`target-exists`) without opening, writing or offering anything (ADR-0055 §4).
 *
 * 0. **No handle on `data/home.db`** (R0 lets a restore start then): `reopen` opens it again,
 *    with ADR-0011's connection setup and no migration. If SQLite says twice that it cannot read the
 *    file, the outcome offers the folder fallback, which the app confirms a second time. Every other
 *    failure to open ends as `failed` (ADR-0052).
 * 1. B2–B9 into `pending.zip`. If files are missing, the manual backups that may hold them are
 *    protected before the rename, so before R9 (ADR-0048 §1); a failure there stops the restore.
 *    No step after the rename: the old `safety.zip` is never deleted or
 *    overwritten here (P2 replaces it once the restore passed), and `last_backup_at` is a manual
 *    backup's.
 * 2. **`snapshot-damaged` on the first copy:** wait until `createBackupSnapshot` settled (its copy's
 *    connection is closed), delete `backup-work/`, and call it once more on a fresh copy
 *    (`rerunningOnDamage`). A rerun that passes goes on with B5–B9 as usual.
 * 3. **Damage on both copies** ends as `failed` with `snapshot-damaged`. ADR-0013 ("Work") allows
 *    the folder fallback after damage only once #127 is fixed and a device test on iOS and Android
 *    showed that B2 and B3 pass on intact data (#115, open). Until then a restore never sets data
 *    aside after damage; it stops with the ways out. Issue #57 is where the fallback after damage
 *    gets turned on.
 * 4. Every other failure, of the first copy or the rerun, ends as `failed`: the restore stops
 *    with a retry. Lack of space and a B3 timeout among them, so neither ever leads to the folder
 *    fallback, also not lack of space while `reopen` opens the database (point 0).
 *
 * Crash safety. R8 only writes `backups/`, `backups/safety/`, `backup-work/`,
 * `pending.zip(.partial)` and an empty `keep.mark` in the folder of a manual backup; `data/` is
 * only read, under the restore's data lock. `pending.zip` appears only by B8's rename after the
 * read-back, so its name always means complete and verified. Every leftover of a crash or failure
 * (`backup-work/`, `pending.zip(.partial)`) is one the leftover cleanup of the next start or R0
 * deletes or keeps under another name; `safety.zip` and the manual backup stay. Until R9 writes the
 * marker, a crash anywhere leaves `data/` as it was.
 *
 * The caller holds the data lock and ran R0–R7; it writes the marker (R9) with `safety` `zip` after
 * `done`, or `folder` after a confirmed fallback. If the restore ends before R9 (ADR-0012 R9), it
 * deletes `pending.zip` only after `done`: after any other end nothing shows that this R8 wrote the
 * file, so it stays for the leftover cleanup (ADR-0055 §4). `restore-safety-backup.ts` runs it for a
 * restore: it picks the source and closes the handle `reopen` opened unless R8 ended `done`.
 *
 * Logs: only `name`, `code` and `step` through `report`, as `runBackupSteps` does.
 */
import { DatabaseError } from '@nordbrise/home-core';

import { joinPath } from '../database/paths';
import type { DeviceBackupPorts } from '../files/backup-exclusion';
import {
  BACKUP_WORK_FOLDER,
  BACKUPS_FOLDER,
  PARTIAL_SUFFIX,
  PENDING_ZIP,
  SAFETY_BACKUPS_FOLDER,
} from './backup-layout';
import {
  CANCELLED,
  ensureFolders,
  excludeFolderFromDeviceBackup,
  failed,
  FOLDER_FAILURE,
  runBackupSteps,
  type BackupStepFiles,
  type BackupSteps,
  type BackupStepsFailure,
  type BackupWarning,
  type CancelSignal,
  type ProtectingFailed,
  type ReportBackup,
  type SnapshotStepFailure,
} from './backup-service';

/** A failure of R8 before B2 starts: always `snapshot-failed` in step B2. */
type PreparationFailure = Extract<SnapshotStepFailure, { readonly code: 'snapshot-failed' }>;

/** How opening `data/home.db` again ended (ADR-0052). Whoever opened it reported a failure. */
export type ReopenResult =
  /** The steps bound to the new handle. */
  | { readonly status: 'opened'; readonly steps: BackupSteps }
  /**
   * SQLite said on two connections, one after the other, that it cannot read the file: R8 offers the
   * folder fallback. A passing read error can look the same, so once is not enough and twice is
   * still no proof (ADR-0052, addendum).
   */
  | { readonly status: 'unreadable' }
  /** Anything else, full storage included. It says nothing about the data: R8 ends with it. */
  | { readonly status: 'failed'; readonly failure: PreparationFailure };

/**
 * How R8 reaches the live database. Its steps are bound to it by the wiring, as for the manual
 * backup (`BackupSteps`).
 */
export type SafetyBackupSource =
  /** The restore holds the app's one handle on `data/home.db`. */
  | { readonly kind: 'handle'; readonly steps: BackupSteps }
  /**
   * There is no handle: opening the database failed at the start (R0), or R8 closed the one whose
   * connection setup had failed (ADR-0052, addendum point 5).
   */
  | {
      readonly kind: 'no-handle';
      /**
       * Opens `data/home.db` again through ADR-0011 point 5, without a migration. A failure to
       * open is a result. It rejects, which ends R8 with that error, if what opening needs could
       * not be loaded, if a failed opening left a connection that could not be shown closed, or
       * for a bug.
       *
       * The handle it opens belongs to the caller (the restore service); `runSafetyBackup` never
       * closes it. It is never given to repositories and does not count as a second handle for
       * R0: the app stays in its no-handle start state. If R8 ends `done`, the restore closes it
       * in R10 like a live handle. If R8 ends any other way – `cancelled` included, also a cancel
       * right after `reopen`, where this module drops the steps unused – or the restore ends
       * before R10, the caller closes it.
       */
      reopen(): Promise<ReopenResult>;
    };

/** What `runSafetyBackup` needs. */
export interface SafetyBackupOptions {
  readonly files: BackupStepFiles;
  readonly source: SafetyBackupSource;
  /** Keeps `backups/` and `backup-work/` out of the iOS device backup (ADR-0039). */
  readonly deviceBackup: DeviceBackupPorts;
  readonly signal: CancelSignal;
  readonly report: ReportBackup;
}

/** How R8 ended. */
export type SafetyBackupOutcome =
  /** `pending.zip` is complete and verified; the marker gets `safety` `zip`. */
  | {
      readonly status: 'done';
      readonly zipPath: string;
      /** How many referenced files were missing (B4); the user is told how many. */
      readonly missingFiles: number;
      /** The manual backups protected before R9, as in `BackupStepsOutcome` (ADR-0048 §3). */
      readonly protectedFolders: readonly string[];
      /** Steps after the rename (only B9 here) that did not do their work. */
      readonly warnings: readonly BackupWarning[];
    }
  /**
   * No handle on `data/home.db`, even after `reopen`, because SQLite cannot read it: nothing was
   * written, and nothing sits at `pending.zip` or `pending.zip.partial`. The app asks a
   * second time; if confirmed, the marker gets `safety` `folder` and P1 keeps the old data as
   * `data.damaged-<created_at>/` (ADR-0013 §6, point 0, as amended by ADR-0052). Otherwise the
   * restore ends.
   */
  | { readonly status: 'folder-fallback-offered'; readonly reason: 'no-handle' }
  /** The user cancelled before the rename; the partial outputs are deleted. */
  | { readonly status: 'cancelled' }
  /**
   * The safety backup failed; the restore stops with a retry (ADR-0013 §6, point 4). A
   * `snapshot-damaged` here means the damage came back on the fresh copy (point 3).
   */
  | {
      readonly status: 'failed';
      readonly failure: BackupStepsFailure;
      /** A manual backup could not be protected, as in `BackupStepsOutcome` (ADR-0048 §3). */
      readonly protectingFailed?: ProtectingFailed;
    };

type FailedOutcome = Extract<SafetyBackupOutcome, { readonly status: 'failed' }>;

const NO_HANDLE = Object.freeze({
  status: 'folder-fallback-offered',
  reason: 'no-handle',
} as const);

/**
 * Something already sits at `pending.zip` or `pending.zip.partial`. R0's leftover cleanup frees
 * both names, so either that failed, which it only reports, or there is a bug. R8 neither runs a
 * backup that the final rename would refuse, nor deletes what it did not write, nor offers the
 * folder fallback (`refuseTakenNames`). The partial file can be a finished backup whose rename a
 * power loss undid (ADR-0055 §4), and `runBackupSteps` would overwrite or delete it.
 *
 * `target-exists` is reused here although home-core describes it for B2's working copy path
 * (`DatabaseErrorDetail`): the meaning – an entry sits where the backup must write, nothing was
 * written – is the same, and it maps to the same message and retry. No new code is stored or
 * exported for it; it lives only in this outcome. A retry works once the restore's R0 cleanup
 * can free both names.
 */
const PENDING_EXISTS_FAILURE: PreparationFailure = Object.freeze({
  code: 'snapshot-failed',
  step: 'B2',
  reason: 'target-exists',
});

/** The `name` reported for the refused entry, which no error caused. */
const FAILURE_NAME = 'SafetyBackupFailure';

/** The step reported for the first copy's damage and for clearing `backup-work/` before a rerun. */
const RERUN_STEP = 'R8-rerun';

/**
 * Facade: R8, the safety backup of a restore (see the module comment for the steps).
 *
 * @throws what `runBackupSteps` throws (a step that broke its contract), what `reopen` rejects
 *   with, and what `report` throws; after `runBackupSteps` deleted its partial outputs.
 */
export async function runSafetyBackup(options: SafetyBackupOptions): Promise<SafetyBackupOutcome> {
  if (options.signal.aborted) return CANCELLED;
  const zipPath = pendingZipPath(options.files.documentDirectory);
  const refused = refuseTakenNames(options);
  if (refused !== null) return refused;

  const source = await openSource(options.source);
  // A handle `reopen` opened stays the caller's to close (`SafetyBackupSource`), so dropping the
  // steps here leaves nothing open that the caller does not know about.
  if (options.signal.aborted) return CANCELLED;
  if (source.status === 'unreadable') return NO_HANDLE;
  if (source.status === 'failed') return source;

  const prepared = prepareSafetyFolder(options);
  if (prepared !== null) return prepared;

  return runBackupSteps({
    files: options.files,
    steps: rerunningOnDamage(source.steps, options),
    zipPath,
    afterRename: [],
    deviceBackup: options.deviceBackup,
    signal: options.signal,
    report: options.report,
  });
}

/** The live database's steps: given, or from opening `data/home.db` once more (point 0). */
async function openSource(source: SafetyBackupSource): Promise<ReopenResult> {
  if (source.kind === 'handle') return { status: 'opened', steps: source.steps };
  return source.reopen();
}

/** `<document>/backups/safety/pending.zip`. */
function pendingZipPath(documentDirectory: string): string {
  return joinPath(safetyFolderPath(documentDirectory), PENDING_ZIP);
}

function safetyFolderPath(documentDirectory: string): string {
  return joinPath(joinPath(documentDirectory, BACKUPS_FOLDER), SAFETY_BACKUPS_FOLDER);
}

/**
 * Whether nothing sits at `pending.zip` or `pending.zip.partial`.
 *
 * @throws what `kind` throws if a name cannot be checked.
 */
export function arePendingNamesFree(
  files: Pick<BackupStepFiles, 'documentDirectory' | 'kind'>,
): boolean {
  const zipPath = pendingZipPath(files.documentDirectory);
  return [zipPath, `${zipPath}${PARTIAL_SUFFIX}`].every((path) => files.kind(path) === 'missing');
}

/**
 * Refuses an entry at `pending.zip` or `pending.zip.partial`, and a name that cannot be checked.
 * Returns the failure, or null if both names are free. Changes nothing.
 *
 * It runs once, before anything else, so no way to the folder fallback leads past it, and it never
 * meets a partial file of this run. Next to an entry of someone else the fallback would not be
 * safe: with `safety` `folder` in the marker, a start could delete the entry, or replace the older
 * `safety.zip` with it. The chosen folder way comes after a backup that failed and may have left its
 * partial file, so `restore-chosen-folder.ts` looks at both names again right before the marker.
 */
function refuseTakenNames(options: SafetyBackupOptions): FailedOutcome | null {
  try {
    if (arePendingNamesFree(options.files)) return null;
  } catch (error) {
    return failed(options, { failure: FOLDER_FAILURE, error, phase: 'B2' });
  }
  // Reported like a step's failure, with a name of its own, since no error caused it.
  const { code, step } = PENDING_EXISTS_FAILURE;
  options.report({ name: FAILURE_NAME, code, step });
  return { status: 'failed', failure: PENDING_EXISTS_FAILURE };
}

/**
 * Creates `backups/` and `backups/safety/` if missing and sets the device backup attribute on
 * `backups/` (ADR-0039 §3; a failure is only reported). Returns the failure, or null when R8 may
 * write. Never touches `safety.zip`.
 */
function prepareSafetyFolder(options: SafetyBackupOptions): FailedOutcome | null {
  const { files } = options;
  const backups = joinPath(files.documentDirectory, BACKUPS_FOLDER);
  try {
    ensureFolders(files, [backups, safetyFolderPath(files.documentDirectory)]);
  } catch (error) {
    return failed(options, { failure: FOLDER_FAILURE, error, phase: 'B2' });
  }
  excludeFolderFromDeviceBackup(options, BACKUPS_FOLDER);
  return null;
}

/**
 * Decorator: `steps` whose `createSnapshot` runs once more on a fresh copy after
 * `snapshot-damaged` (ADR-0013 §6, point 2). The first call has settled before anything else
 * happens, so its copy's connection is closed; then `backup-work/` is deleted and created anew
 * (B9), and the second call's result, whatever it is, is what `runBackupSteps` maps. A cancel
 * before the rerun ends R8 without it; any other failure of the first call passes on unchanged.
 */
function rerunningOnDamage(steps: BackupSteps, options: SafetyBackupOptions): BackupSteps {
  return {
    ...steps,
    createSnapshot: async (snapshotPath) => {
      try {
        return await steps.createSnapshot(snapshotPath);
      } catch (error) {
        if (!isSnapshotDamaged(error) || options.signal.aborted) throw error;
        options.report({ name: error.name, code: error.detail.code, step: RERUN_STEP });
        freshBackupWork(options);
        return steps.createSnapshot(snapshotPath);
      }
    },
  };
}

function isSnapshotDamaged(error: unknown): error is DatabaseError {
  return error instanceof DatabaseError && error.detail.code === 'snapshot-damaged';
}

/**
 * Deletes `backup-work/` with the first copy, creates it empty again for the rerun and sets the
 * device backup attribute on the new folder before the rerun writes into it (ADR-0039 §3; a
 * failure is only reported).
 *
 * @throws {DatabaseError} `snapshot-failed` with step `B2` and reason `error`, the file error as
 *   hidden `cause`, if that fails: the rerun cannot start, and the first damage must not pass on
 *   as if the fresh copy had shown it too.
 */
function freshBackupWork(options: SafetyBackupOptions): void {
  const { files } = options;
  const backupWork = joinPath(files.documentDirectory, BACKUP_WORK_FOLDER);
  try {
    if (files.kind(backupWork) === 'directory') files.removeDirectory(backupWork);
    files.createDirectory(backupWork);
  } catch (error) {
    throw new DatabaseError(FOLDER_FAILURE, { cause: error });
  }
  excludeFolderFromDeviceBackup(options, BACKUP_WORK_FOLDER);
}
