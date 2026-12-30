/**
 * The backup service (ADR-0012 §3 as amended by ADR-0017 and ADR-0020): B1–B9 of a manual backup
 * into `backups/manual/<ms>/<name>.zip`, and B2–B9 on their own for the safety backup a restore
 * makes in R8 (#59).
 *
 * Template Method: `runBackupSteps` runs the steps in their fixed order – the working folder,
 * B2–B4 (`BackupSteps.createSnapshot`), B5–B7 (`writeArchive`), B8's read-back (`readBack`), the
 * protection of the manual backups that may hold missing files (ADR-0048) or other data (ADR-0054),
 * the rename to the final name, the caller's steps after the rename, B9. Each step starts only after
 * the one before has settled, so nothing here cuts a running call short: a cancel is honoured once
 * that call has returned (B2 waits for `VACUUM INTO` and the check copy's close, ADR-0012 B2). On
 * the device B6–B8 return early by failing at their next read (`cancellable-reads.ts`).
 *
 * The rename is the line ADR-0020 draws:
 * - **Before it**, a failure ends the backup with the code of its step and a cancel ends it
 *   without one; B9 then deletes the partial outputs (`<name>.zip.partial`, `backup-work/`), never
 *   a final-named ZIP. A cancel wins over a failure that settles after it. The last check for a
 *   cancel comes before the first `keep.mark` is written (ADR-0048 §3). An earlier backup that
 *   cannot be protected is no such failure: it stays, and the new backup ends with a warning
 *   (ADR-0054, addendum point 4).
 * - **After it**, the backup is done and verified. Each later step still runs, in order, and a
 *   failure there is only a warning; a cancel no longer undoes anything.
 *
 * Failures are mapped by `code` alone: home-core's `snapshot-failed` and `snapshot-damaged` (B2–B4,
 * ADR-0013 §5) and the app's `BackupArchiveError` (B5–B8, ADR-0017, ADR-0020) pass on as their
 * detail; a `resultCode` on a cause chain never changes the outcome. Nothing here reads or sets the
 * database's start status, so no backup failure ever leads into safe mode.
 *
 * Logs: only `name`, `code` and `step` of a failure or warning, through `report`; never a `cause`,
 * a `message`, a path or a file name (ADR-0012 §11, ADR-0020 §1).
 */
import {
  DatabaseError,
  END_RECORDS_MAX_LENGTH,
  hasIntactEndRecord,
  type BackupSnapshot,
  type DatabaseErrorDetail,
  type DeviceId,
  type StoredRestoreNumber,
} from '@nordbrise/home-core';

import { joinPath, nameOf, parentOf } from '../database/paths';
import { excludeFromDeviceBackup, type DeviceBackupPorts } from '../files/backup-exclusion';
import {
  BackupArchiveError,
  type BackupArchiveFailure,
  type ReadableFile,
  type WrittenBackupArchive,
} from './backup-archive';
import {
  BACKUP_WORK_FOLDER,
  BACKUPS_FOLDER,
  isOriginMarkerFile,
  MANUAL_BACKUPS_FOLDER,
  NORMAL_MODE_MARKER_FILE,
  originMarkerFile,
  PARTIAL_SUFFIX,
  WORKING_COPY_FILE,
  ZIP_SUFFIX,
  type MarkedOrigin,
} from './backup-layout';
import {
  runDataOperation,
  type DataOperationOptions,
  type DataOperationOutcome,
} from './data-operation';
import type { DataLock } from './data-lock';
import { EntryMissingError, EntryTypeRefusedError, PathRedirectedError } from './entry-errors';
import {
  EntryNotAFileError,
  type LeftoverCleanupOptions,
  type LeftoverFiles,
} from './leftover-cleanup';
import { isManualBackupFolderName } from './manual-backup-folders';
import {
  planProtection,
  writeKeepMarks,
  type BackupOrigin,
  type ProtectionPlan,
} from './manual-backup-protection';
import { deletePreviousManualBackups, type ReplaceableFolder } from './previous-backup-deletion';

/**
 * Adapter: the file operations of the backup service. The leftover cleanup's (`LeftoverFiles`,
 * which never touch `data/` on the device) plus creating a folder or an empty marker file
 * (`normal-mode.mark`, ADR-0034 §1; `keep.mark`, ADR-0048 §2; `originMarkerFile`, ADR-0054 §1)
 * and opening an earlier backup. Paths are plain absolute paths; each call throws if it fails.
 */
export interface BackupStepFiles extends LeftoverFiles {
  /** Creates the directory `path`, whose parent exists; throws if anything sits at `path`. */
  createDirectory(path: string): void;
  /** Opens the regular file at `path` read-only; the caller closes it. */
  openForReading(path: string): ReadableFile;
  /**
   * Creates the empty regular file `path` in a directory that exists, never over an existing entry
   * and never through a link; throws if anything sits at `path` or the file cannot be created.
   */
  createEmptyFile(path: string): void;
}

/**
 * The steps that read the data and write the archive, bound to the live database and the device
 * by the wiring. Each rejects only with the errors named, or the backup rejects with what it got.
 */
export interface BackupSteps {
  /**
   * B2–B4: home-core's `createBackupSnapshot` on the live database, into `snapshotPath`.
   * Rejects only with a `DatabaseError` `snapshot-failed` (with a step) or `snapshot-damaged`.
   */
  createSnapshot(snapshotPath: string): Promise<BackupSnapshot>;
  /** B5–B7: `writeBackupArchive`. Rejects only with a `BackupArchiveError`. */
  writeArchive(snapshot: BackupSnapshot, partialPath: string): Promise<WrittenBackupArchive>;
  /** B8's read-back: `readBackBackupArchive`. Rejects only with a `BackupArchiveError`. */
  readBack(snapshot: BackupSnapshot, archive: WrittenBackupArchive): Promise<void>;
}

/**
 * Whether the user asked to cancel; an `AbortSignal` fits. Read between steps, and on the device
 * before each read of B6–B8 (`cancellable-reads.ts`).
 */
export interface CancelSignal {
  readonly aborted: boolean;
}

/** B2–B4's failure, as home-core's `DatabaseError` carries it (ADR-0013 §5). */
export type SnapshotStepFailure =
  | Extract<DatabaseErrorDetail, { readonly code: 'snapshot-failed'; readonly step: unknown }>
  | Extract<DatabaseErrorDetail, { readonly code: 'snapshot-damaged' }>;

/** Why a backup ended without a verified ZIP under its final name, discriminated by `code`. */
export type BackupStepsFailure = SnapshotStepFailure | BackupArchiveFailure;

/** A step after the rename (ADR-0020 §3). */
export type AfterRenameStep =
  /** Deleting the previous manual backup's folder. */
  | 'previous-backup'
  /** Writing `last_backup_at`. */
  | 'last-backup-at'
  /** Deleting `backup-work/`. */
  | 'B9';

/**
 * Why nothing shows that the new ZIP is whole under its final name: its end record did not read back
 * intact, or could not be read. The previous manual backups and `last_backup_at` were kept then.
 */
export type UnconfirmedEnd = 'end-record-not-intact' | 'end-record-unreadable';

/**
 * A step after the rename that did not do its work: a warning, never a failure of the backup.
 * In memory only: no support data, and a text only for an `UnconfirmedEnd` (ADR-0020 §3 and addendum).
 */
export interface AfterRenameWarning {
  readonly step: AfterRenameStep;
  /** `error`: the step threw. */
  readonly code: UnconfirmedEnd | 'error';
}

/**
 * An earlier manual backup that could not be judged or protected before the rename: it stays, and the
 * new backup goes on (ADR-0054, addendum point 4). In memory only, one per backup.
 */
export interface NotProtectedWarning {
  readonly step: 'protect-backups';
  readonly code: 'error';
  /** Its `<ms>`, or null if none of them could be judged; then every one stays. */
  readonly takenAt: number | null;
}

/**
 * The live data the backup was made from could not be fully synced (`BackupSnapshot.liveDataSynced`):
 * after a power loss the database may lack entries that an earlier backup holds, or this one. So B8
 * deletes none (ADR-0054, addendum of #425), and the name of this backup's origin marker keeps every
 * later one from replacing it (addendum of #438). In memory only, at most one per backup.
 */
export interface NotSyncedWarning {
  readonly step: 'sync-live-data';
  readonly code: 'error';
}

/** What did not work although the new backup is done. */
export type BackupWarning = AfterRenameWarning | NotProtectedWarning | NotSyncedWarning;

/** How the backup steps ended. */
export type BackupStepsOutcome =
  /**
   * The ZIP is verified under its final name; `warnings` lists the earlier backups that could not be
   * protected, then a failed sync of the live data, then the steps after the rename that failed.
   */
  | {
      readonly status: 'done';
      readonly zipPath: string;
      /** How many referenced files were missing (B4); the user is told how many. */
      readonly missingFiles: number;
      /**
       * The paths of the manual backups found or made protected before the rename (ADR-0048 §3);
       * empty if no file was missing. One named by a `NotProtectedWarning` is not among them.
       */
      readonly protectedFolders: readonly string[];
      /**
       * The paths of the manual backups that stay because nothing shows that they were made from the
       * current database (ADR-0054 §2) while that was fully synced (addendum of #438); if a file was
       * missing, they are in `protectedFolders` too.
       * Always empty for a safety backup, which replaces no manual backup.
       */
      readonly fromOtherData: readonly string[];
      readonly warnings: readonly BackupWarning[];
    }
  /** The user cancelled before the rename; the partial outputs are deleted. */
  | { readonly status: 'cancelled' }
  /** A step up to and including the rename failed; the partial outputs are deleted. */
  | {
      readonly status: 'failed';
      readonly failure: BackupStepsFailure;
    };

/**
 * What a dev log may hold of a failure or warning: the error's `name` (or its type), a code and
 * the step. Never a `cause`, a `message`, a path or a file name.
 */
export interface BackupReport {
  readonly name: string;
  readonly code: string;
  readonly step: string;
}

/** Receives every failure and warning of a backup, for dev logs. */
export type ReportBackup = (report: BackupReport) => void;

/** A step the caller runs after the rename, before B9. */
export interface AfterRenameAction {
  readonly step: AfterRenameStep;
  /**
   * Does the step's work; returns a warning code if it chose not to, and throws if it failed.
   * `replaceable` are the only manual backups B8 may delete, as the plan before the rename found
   * them (ADR-0054, addendum point 3).
   */
  run(replaceable: readonly ReplaceableFolder[]): UnconfirmedEnd | null;
}

/** What `runBackupSteps` needs. */
export interface BackupStepsOptions {
  readonly files: BackupStepFiles;
  readonly steps: BackupSteps;
  /**
   * The final path of the ZIP, in a folder that exists. B7 writes `<zipPath>.partial` beside it;
   * B8 renames that to `zipPath`.
   */
  readonly zipPath: string;
  /** The caller's steps after the rename, in order; B9 follows them. */
  readonly afterRename: readonly AfterRenameAction[];
  /**
   * The database a manual backup is made from: earlier manual backups that do not show the same
   * origin are protected (ADR-0054 §2). Left out for a safety backup, which replaces none.
   */
  readonly origin?: BackupOrigin | undefined;
  /** Keeps `backup-work/` out of the iOS device backup (ADR-0039); a failure never blocks. */
  readonly deviceBackup: DeviceBackupPorts;
  readonly signal: CancelSignal;
  readonly report: ReportBackup;
}

/** The paths of one run. */
interface WorkPaths {
  /** `backups/manual/`. */
  readonly manual: string;
  readonly backupWork: string;
  readonly snapshotPath: string;
  readonly partialPath: string;
}

/** What the plan and its marks said about the earlier manual backups. */
interface EarlierBackups {
  /** All manual backups found or made protected, for either reason (ADR-0048 §3, ADR-0054 §2). */
  readonly protectedFolders: readonly string[];
  /** As in `BackupStepsOutcome`. */
  readonly fromOtherData: readonly string[];
  /** As in `AfterRenameAction.run`. */
  readonly replaceable: readonly ReplaceableFolder[];
  readonly notProtected: readonly NotProtectedWarning[];
}

/** Nothing had to be planned, or nothing could be: B8 then deletes nothing. */
const NO_EARLIER_BACKUPS: EarlierBackups = Object.freeze({
  protectedFolders: [],
  fromOtherData: [],
  replaceable: [],
  notProtected: [],
});

/** How the steps up to the rename ended. */
type UpToRename =
  | {
      readonly status: 'renamed';
      readonly snapshot: BackupSnapshot;
      readonly earlier: EarlierBackups;
    }
  | Extract<BackupStepsOutcome, { readonly status: 'cancelled' | 'failed' }>;

/** A backup the user cancelled before the rename; shared with R8 (`safety-backup.ts`). */
export const CANCELLED = Object.freeze({ status: 'cancelled' } as const);

/**
 * Creating a folder for B2's working copy failed. It prepares B2's `VACUUM INTO`, so it ends the
 * backup as B2 does with any cause but storage or damage (ADR-0012 B2, ADR-0013 §5): a retry and
 * the ways out. Shared with R8 (`safety-backup.ts`).
 */
export const FOLDER_FAILURE: SnapshotStepFailure = Object.freeze({
  code: 'snapshot-failed',
  step: 'B2',
  reason: 'error',
  resultCode: null,
});

/** The `name` reported for a warning that no error caused. */
const WARNING_WITHOUT_ERROR = 'BackupWarning';

/** The rename at the end of B8 failed (ADR-0020 §1). */
const END_OF_B8_FAILURE: BackupArchiveFailure = Object.freeze({
  code: 'archive-failed',
  step: 'B8',
  reason: 'error',
});

/**
 * B2–B9 into `options.zipPath` (Template Method, see the module comment). The caller holds the
 * data lock: R8 calls this inside the restore's lock, never through `runDataOperation`, which is
 * not re-entrant (`data-lock.ts`).
 *
 * @throws whatever a step of `options.steps` throws besides the errors its contract names, after
 *   B9 deleted the partial outputs: a bug in a port, never a mapped failure.
 */
export async function runBackupSteps(options: BackupStepsOptions): Promise<BackupStepsOutcome> {
  const work = workPaths(options);
  let upToRename: UpToRename;
  try {
    upToRename = await stepsUpToRename(options, work);
  } catch (error) {
    deletePartialOutputs(options, work);
    throw error;
  }
  if (upToRename.status !== 'renamed') {
    deletePartialOutputs(options, work);
    return upToRename;
  }
  const { earlier, snapshot } = upToRename;
  const missingFiles = snapshot.missingFiles.length;
  const notSynced = notSyncedWarnings(options, snapshot);
  const replaceable = notSynced.length === 0 ? earlier.replaceable : [];
  return {
    status: 'done',
    zipPath: options.zipPath,
    missingFiles,
    protectedFolders: missingFiles > 0 ? earlier.protectedFolders : [],
    fromOtherData: earlier.fromOtherData,
    warnings: [
      ...earlier.notProtected,
      ...notSynced,
      ...stepsAfterRename(options, work, replaceable),
    ],
  };
}

/**
 * The warning that B8 must delete nothing, reported, or none (ADR-0054, addendum of #425). The new
 * backup itself is complete, so it ends `done`. A safety backup replaces no earlier one: no warning.
 */
function notSyncedWarnings(
  { origin, report }: BackupStepsOptions,
  { liveDataSynced }: BackupSnapshot,
): readonly NotSyncedWarning[] {
  if (origin === undefined || liveDataSynced) return [];
  const warning: NotSyncedWarning = { step: 'sync-live-data', code: 'error' };
  report({ name: WARNING_WITHOUT_ERROR, ...warning });
  return [warning];
}

function workPaths(options: BackupStepsOptions): WorkPaths {
  const { documentDirectory } = options.files;
  const backupWork = joinPath(documentDirectory, BACKUP_WORK_FOLDER);
  return {
    manual: manualFolderPath(documentDirectory),
    backupWork,
    snapshotPath: joinPath(backupWork, WORKING_COPY_FILE),
    partialPath: `${options.zipPath}${PARTIAL_SUFFIX}`,
  };
}

/** `<document>/backups/manual/`. */
function manualFolderPath(documentDirectory: string): string {
  return joinPath(joinPath(documentDirectory, BACKUPS_FOLDER), MANUAL_BACKUPS_FOLDER);
}

/** The working folder, B2–B8 and the rename; cancels are checked between them. */
async function stepsUpToRename(options: BackupStepsOptions, work: WorkPaths): Promise<UpToRename> {
  const { files, steps, signal } = options;
  if (signal.aborted) return CANCELLED;
  try {
    files.createDirectory(work.backupWork);
  } catch (error) {
    return failed(options, { failure: FOLDER_FAILURE, error, phase: 'B2' });
  }
  // Right after the folder is created, before B2 writes the copy into it (ADR-0039 §3).
  excludeFolderFromDeviceBackup(options, BACKUP_WORK_FOLDER);

  const snapshot = await settle(() => steps.createSnapshot(work.snapshotPath));
  if (signal.aborted) return CANCELLED;
  if (!snapshot.ok) {
    const { error } = snapshot;
    return failed(options, { failure: snapshotFailureOf(error), error, phase: 'B2-B4' });
  }

  const archive = await settle(() => steps.writeArchive(snapshot.value, work.partialPath));
  if (signal.aborted) return CANCELLED;
  if (!archive.ok) {
    const { error } = archive;
    return failed(options, { failure: archiveFailureOf(error), error, phase: 'B5-B7' });
  }

  const readBack = await settle(() => steps.readBack(snapshot.value, archive.value));
  if (signal.aborted) return CANCELLED;
  if (!readBack.ok) {
    const { error } = readBack;
    return failed(options, { failure: archiveFailureOf(error), error, phase: 'B8' });
  }

  let earlier = NO_EARLIER_BACKUPS;
  const { missingFiles } = snapshot.value;
  if (missingFiles.length > 0 || options.origin !== undefined) {
    const plan = await settle(() => planBackupProtection(options, work, missingFiles));
    if (signal.aborted) return CANCELLED;
    // No pause from here to the rename, so a renamed ZIP has every mark that could be written.
    earlier = protectEarlierBackups(options, plan);
  }

  try {
    files.rename(work.partialPath, options.zipPath);
  } catch (error) {
    // A cancel that came while the rename ran counts as before it, since the rename did not land.
    if (signal.aborted) return CANCELLED;
    return failed(options, { failure: END_OF_B8_FAILURE, error, phase: 'B8' });
  }
  return { status: 'renamed', snapshot: snapshot.value, earlier };
}

/**
 * Which manual backups to protect because they may hold one of `missingFiles` (ADR-0048 §1) or other
 * data (ADR-0054 §2), and which ones B8 may delete (ADR-0054, addendum point 3).
 */
function planBackupProtection(
  { files, zipPath, origin, report }: BackupStepsOptions,
  work: WorkPaths,
  missingFiles: readonly string[],
): Promise<ProtectionPlan> {
  return planProtection({
    files,
    manualFolder: work.manual,
    newFolder: parentOf(zipPath),
    missingFiles,
    origin,
    reportError: reportNotProtected(report),
  });
}

/**
 * Writes the marks of `plan`. Never throws: what could not be judged or marked is reported and becomes
 * a warning (ADR-0054, addendum point 4). Without a plan nothing is marked and nothing may go.
 */
function protectEarlierBackups(
  { files, report }: Pick<BackupStepsOptions, 'files' | 'report'>,
  plan: Settled<ProtectionPlan>,
): EarlierBackups {
  const reportError = reportNotProtected(report);
  if (!plan.ok) {
    reportError(plan.error);
    return { ...NO_EARLIER_BACKUPS, notProtected: [notProtectedWarning(null)] };
  }
  const { alreadyProtected, toProtect, fromOtherData, replaceable, notProtected } = plan.value;
  const written = writeKeepMarks(files, toProtect, reportError);
  return {
    protectedFolders: [...alreadyProtected, ...written.marked],
    fromOtherData,
    replaceable,
    notProtected: [...notProtected, ...written.notProtected].map(notProtectedWarning),
  };
}

/** What the protection before a restore without a safety backup did. */
export interface ProtectionWithoutSafetyBackup {
  /** The paths of the manual backups found or made protected (ADR-0048 §3). */
  readonly protectedFolders: readonly string[];
  /** The manual backups that could not be protected; they stay all the same. */
  readonly warnings: readonly NotProtectedWarning[];
}

/**
 * Protects every manual backup that may be restorable, for a restore that makes no safety backup
 * (folder fallback, ADR-0048 §1): nothing says which files are missing, so no manifest is read. It only
 * writes `keep.mark` files. A failure is reported and becomes a warning, as in a backup (ADR-0054,
 * addendum point 4).
 *
 * @throws only what `report` throws.
 */
export async function protectWithoutSafetyBackup({
  files,
  report,
}: Pick<BackupStepsOptions, 'files' | 'report'>): Promise<ProtectionWithoutSafetyBackup> {
  const plan = await settle(() =>
    planProtection({
      files,
      manualFolder: manualFolderPath(files.documentDirectory),
      newFolder: null,
      missingFiles: 'unknown',
      reportError: reportNotProtected(report),
    }),
  );
  const { protectedFolders, notProtected } = protectEarlierBackups({ files, report }, plan);
  return { protectedFolders, warnings: notProtected };
}

function notProtectedWarning(takenAt: number | null): NotProtectedWarning {
  return { step: 'protect-backups', code: 'error', takenAt };
}

/** Reports an error the protection of the earlier backups goes on after. */
function reportNotProtected(report: ReportBackup): (error: unknown) => void {
  return (error) =>
    report({ name: nameOfError(error), code: codeOfError(error), step: 'protect-backups' });
}

/** What `excludeFolderFromDeviceBackup` needs; the options of every backup have it. */
export interface DeviceBackupContext {
  readonly files: Pick<BackupStepFiles, 'documentDirectory'>;
  readonly deviceBackup: DeviceBackupPorts;
  readonly report: ReportBackup;
}

/**
 * Sets the device backup attribute on `<document>/<folder>` (ADR-0039 §3). Never throws: a failure
 * is reported, and the backup goes on. Shared with R8 (`safety-backup.ts`).
 */
export function excludeFolderFromDeviceBackup(context: DeviceBackupContext, folder: string): void {
  const { documentDirectory } = context.files;
  excludeFromDeviceBackup(
    { ...context.deviceBackup, documentDirectory },
    joinPath(documentDirectory, folder),
    context.report,
  );
}

/** How a call settled: its value, or the error it threw or rejected with. */
type Settled<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: unknown };

/** Runs `call` and waits until it has settled; the returned promise never rejects. */
async function settle<T>(call: () => Promise<T>): Promise<Settled<T>> {
  try {
    return { ok: true, value: await call() };
  } catch (error) {
    return { ok: false, error };
  }
}

/**
 * The detail of B2–B4's error, by its code. Any other error breaks `createSnapshot`'s contract
 * (ADR-0013 §5) and is thrown on.
 */
function snapshotFailureOf(error: unknown): SnapshotStepFailure {
  if (error instanceof DatabaseError) {
    const { detail } = error;
    if (detail.code === 'snapshot-damaged') return detail;
    if (detail.code === 'snapshot-failed' && detail.step !== undefined) return detail;
  }
  throw error;
}

/** The detail of B5–B8's error. Any other error breaks the port's contract and is thrown on. */
function archiveFailureOf(error: unknown): BackupArchiveFailure {
  if (error instanceof BackupArchiveError) return error.detail;
  throw error;
}

/** A failure, the error behind it and the steps that were running. */
export interface StepFailure {
  readonly failure: BackupStepsFailure;
  readonly error: unknown;
  /** The step reported when `failure` names none (`snapshot-damaged`, B5's storage and caps). */
  readonly phase: 'B2' | 'B2-B4' | 'B5-B7' | 'B8';
}

/** Reports the failure and returns it as the outcome; shared with R8 (`safety-backup.ts`). */
export function failed(
  options: { readonly report: ReportBackup },
  { failure, error, phase }: StepFailure,
): Extract<BackupStepsOutcome, { readonly status: 'failed' }> {
  options.report({
    name: nameOfError(error),
    code: failure.code,
    step: 'step' in failure ? failure.step : phase,
  });
  return { status: 'failed', failure };
}

/**
 * B9 after a failure or cancel: deletes `<name>.zip.partial` and `backup-work/`, never the final
 * name, which a rename that reported a failure may still have reached (ADR-0020 §2). A failed
 * deletion is reported only. The next leftover cleanup then removes what is left, except a finished
 * `<name>.zip.partial` of a manual backup: it gets its final name and stays as a backup (ADR-0054,
 * addendum point 5).
 */
function deletePartialOutputs(options: BackupStepsOptions, work: WorkPaths): void {
  const { files } = options;
  attemptB9(options, () => {
    if (files.kind(work.partialPath) === 'file') files.removeFile(work.partialPath);
  });
  attemptB9(options, () => removeBackupWork(files, work));
}

/** Runs one deletion of B9; a failure is reported, never thrown. */
function attemptB9(options: { readonly report: ReportBackup }, action: () => void): void {
  try {
    action();
  } catch (error) {
    options.report({ name: nameOfError(error), code: 'error', step: 'B9' });
  }
}

function removeBackupWork(files: BackupStepFiles, work: WorkPaths): void {
  if (files.kind(work.backupWork) === 'directory') files.removeDirectory(work.backupWork);
}

/**
 * The caller's steps after the rename, then B9. Each runs even if one before it failed; a failure
 * is a warning (ADR-0020 §3).
 */
function stepsAfterRename(
  options: BackupStepsOptions,
  work: WorkPaths,
  replaceable: readonly ReplaceableFolder[],
): AfterRenameWarning[] {
  const b9: AfterRenameAction = {
    step: 'B9',
    run: () => {
      removeBackupWork(options.files, work);
      return null;
    },
  };
  const warnings: AfterRenameWarning[] = [];
  for (const action of [...options.afterRename, b9]) {
    const warning = runAfterRename(action, replaceable, options.report);
    if (warning !== null) warnings.push(warning);
  }
  return warnings;
}

/** Runs one step after the rename; its failure becomes a reported warning, never an error. */
function runAfterRename(
  action: AfterRenameAction,
  replaceable: readonly ReplaceableFolder[],
  report: ReportBackup,
): AfterRenameWarning | null {
  let warning: AfterRenameWarning;
  let name: string;
  try {
    const code = action.run(replaceable);
    if (code === null) return null;
    warning = { step: action.step, code };
    name = WARNING_WITHOUT_ERROR;
  } catch (error) {
    warning = { step: action.step, code: 'error' };
    name = nameOfError(error);
  }
  report({ name, code: warning.code, step: warning.step });
  return warning;
}

/**
 * The loggable kind of `error`: its `name`, never its `message`, which can name a path. Shared
 * with R8 (`safety-backup.ts`).
 */
export function nameOfError(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}

/**
 * Whether the live database may be written. In safe mode it never is (ADR-0011 points 4 and 7,
 * ADR-0012 B8), so that mode has no write to offer.
 */
export type LiveDataMode =
  | {
      readonly kind: 'normal';
      /** Stores `last_backup_at` (home-core's `recordLastBackupAt` on the live database). */
      recordLastBackupAt(backedUpAt: number): void;
    }
  | { readonly kind: 'safe' };

/** What names the data in the live database (ADR-0054, addendum point 1). */
export interface LiveDataOrigin {
  /** Null if the database holds no valid one. */
  readonly deviceId: DeviceId | null;
  /** The number of the last passed restore. */
  readonly restoreNumber: StoredRestoreNumber;
}

/** What `runManualBackup` needs. */
export interface ManualBackupOptions {
  readonly lock: DataLock;
  /** What the database slot holds; B1 reads it under the lock (`DataOperationOptions.heldStart`). */
  readonly heldStart: DataOperationOptions['heldStart'];
  /** The leftover cleanup of B1; it runs on `files`. */
  readonly cleanup: Omit<LeftoverCleanupOptions, 'files'>;
  readonly files: BackupStepFiles;
  readonly steps: BackupSteps;
  /** The clock in ms UTC, read once after B1: the `<ms>` of the folder and `last_backup_at`. */
  readonly now: () => number;
  /**
   * The ZIP's name, ending in `.zip`: from i18n plus the date, never a property name or address
   * (ADR-0012 §6). Plain ASCII letters, digits, `.`, `_` and `-`, starting with a letter or digit.
   */
  readonly fileName: string;
  readonly mode: LiveDataMode;
  /**
   * The origin of the live database that `steps` read, or null if there is no connection to it. Read
   * once under the lock. If it throws, or one of its parts is missing or invalid, the origin counts
   * as unknown, and every earlier backup stays (ADR-0054 §2 and addendum, point 1).
   */
  readonly readOrigin: () => LiveDataOrigin | null;
  /** Keeps `backups/` and `backup-work/` out of the iOS device backup (ADR-0039). */
  readonly deviceBackup: DeviceBackupPorts;
  readonly signal: CancelSignal;
  readonly report: ReportBackup;
}

/** The longest `fileName` without `.zip`, so the partial file's name stays short. */
const FILE_NAME_BASE_MAX_LENGTH = 96;

const FILE_NAME_BASE = new RegExp(
  `^[A-Za-z0-9][A-Za-z0-9._-]{0,${FILE_NAME_BASE_MAX_LENGTH - 1}}$`,
);

/** `fileName` breaks the rule of `ManualBackupOptions.fileName`. A wiring error; no name in it. */
export class InvalidBackupFileNameError extends Error {
  override readonly name = 'InvalidBackupFileNameError';
  readonly code = 'invalidBackupFileName';

  constructor() {
    super('the backup file name is no plain ASCII name ending in .zip');
  }
}

/** The clock gave no time that names a manual-backup folder. Mapped like a failed folder. */
class InvalidBackupTimeError extends Error {
  override readonly name = 'InvalidBackupTimeError';
  readonly code = 'invalidBackupTime';

  constructor() {
    super('the clock gave no safe integer of ms for the backup folder');
  }
}

/**
 * Facade: a manual backup, B1–B9. B1 is `runDataOperation`: the data lock and the leftover
 * cleanup; a restore marker, `restore-recovery-failed` in the database slot or a failed cleanup
 * starts nothing. Then the folder `backups/manual/<ms>/` and `runBackupSteps` into
 * `<ms>/<fileName>`. After the rename, if the new ZIP's end record reads back intact
 * (`hasIntactEndRecord`), `deletePreviousManualBackups` deletes the previous manual backups that this
 * run confirmed as replaceable (ADR-0054, addendum point 3): made from the current database, without
 * a `keep.mark` and without a file that is missing now. A judged folder with nothing to restore needs
 * no confirmation. Safe mode also keeps every backup from normal mode that may be restorable and every
 * unjudged folder. A folder with a `*.partial` that may be finished always stays (addendum point 5).
 * If B3 could not fully sync the live data, nothing is deleted at all (addendum of #425), and no later
 * backup replaces this one (addendum of #438).
 * Outside safe mode, and also only after an intact end record, `last_backup_at` is set to `<ms>`, so
 * the reminder and the backup screen share one date; then B9. In normal mode the empty marker
 * `normal-mode.mark` goes into `<ms>/` right after the folder is created and before B2 (ADR-0034
 * §1); safe mode never writes it. In both modes the origin marker follows after B4 (ADR-0054 §1). A
 * backup that does not end `done` also deletes its `<ms>/` folder if it holds nothing but these markers
 * (ADR-0034, change 9).
 *
 * The lock is released when the backup settles, also after a warning or an error. The UI shows
 * that a backup waits for the lock with `lock.isBusy()`.
 *
 * @throws {InvalidBackupFileNameError} before the lock is taken, if `fileName` breaks its rule.
 * @throws what `runBackupSteps` throws, after the lock is released.
 */
export async function runManualBackup(
  options: ManualBackupOptions,
): Promise<DataOperationOutcome<BackupStepsOutcome>> {
  if (!isBackupFileName(options.fileName)) throw new InvalidBackupFileNameError();
  return runDataOperation(
    {
      kind: 'backup',
      lock: options.lock,
      heldStart: options.heldStart,
      cleanup: { ...options.cleanup, files: options.files },
    },
    () => backUpManually(options),
  );
}

function isBackupFileName(fileName: string): boolean {
  return (
    fileName.endsWith(ZIP_SUFFIX) && FILE_NAME_BASE.test(fileName.slice(0, -ZIP_SUFFIX.length))
  );
}

/** The paths of one manual backup. */
interface ManualBackupPaths {
  /** `backups/manual/`. */
  readonly manual: string;
  /** `backups/manual/<ms>/`. */
  readonly folder: string;
  readonly zipPath: string;
  readonly takenAt: number;
}

/** B2–B9 of a manual backup, under the lock and after the cleanup. */
async function backUpManually(options: ManualBackupOptions): Promise<BackupStepsOutcome> {
  if (options.signal.aborted) return CANCELLED;
  const takenAt = options.now();
  const manual = manualFolderPath(options.files.documentDirectory);
  const folder = joinPath(manual, String(takenAt));
  const paths: ManualBackupPaths = {
    manual,
    folder,
    zipPath: joinPath(folder, options.fileName),
    takenAt,
  };
  try {
    createManualBackupFolder(options, paths);
  } catch (error) {
    // The folder may belong to another backup with the same <ms>: B9 leaves it alone.
    return failed(options, { failure: FOLDER_FAILURE, error, phase: 'B2' });
  }
  if (options.mode.kind === 'normal') {
    try {
      options.files.createEmptyFile(joinPath(folder, NORMAL_MODE_MARKER_FILE));
    } catch (error) {
      // Fails like the folder (ADR-0034 §1); no previous backup is touched, only the new <ms>/.
      const outcome = failed(options, { failure: FOLDER_FAILURE, error, phase: 'B2' });
      removeUnusedFolder(options, folder);
      return outcome;
    }
  }
  const origin = knownOriginOf(options);

  let outcome: BackupStepsOutcome;
  try {
    outcome = await runBackupSteps({
      files: options.files,
      steps: markingOrigin(options, folder, origin),
      zipPath: paths.zipPath,
      afterRename: manualStepsAfterRename(options, paths),
      origin: {
        mode: options.mode.kind,
        markerFile: origin === null ? null : originMarkerFile({ ...origin, synced: true }),
      },
      deviceBackup: options.deviceBackup,
      signal: options.signal,
      report: options.report,
    });
  } catch (error) {
    removeUnusedFolder(options, folder);
    throw error;
  }
  if (outcome.status !== 'done') removeUnusedFolder(options, folder);
  return outcome;
}

/** An origin whose parts are all known. */
type KnownOrigin = Pick<MarkedOrigin, 'deviceId' | 'restoreNumber'>;

/** The origin of the live database, or null if a part of it is unknown. Never throws: it reports. */
function knownOriginOf(options: ManualBackupOptions): KnownOrigin | null {
  let origin: LiveDataOrigin | null;
  try {
    origin = options.readOrigin();
  } catch (error) {
    reportOriginMark(options, error);
    return null;
  }
  if (origin === null || origin.deviceId === null) return null;
  const { deviceId, restoreNumber } = origin;
  switch (restoreNumber.status) {
    case 'number':
      return { deviceId, restoreNumber: restoreNumber.number };
    case 'none':
      return { deviceId, restoreNumber: null };
    case 'invalid':
      return null;
  }
}

/**
 * Decorator: the steps of `options`, whose `createSnapshot` also writes the marker of `origin` into the
 * new `folder` (ADR-0054 §1), unless the origin is unknown. Only then it is known whether the live data
 * was fully synced, which the name says (addendum of #438). It is written before the archive, so a ZIP
 * the app could not rename any more has it too. A failure is only reported: without the marker a later
 * backup keeps this one, which costs storage but no data.
 */
function markingOrigin(
  options: ManualBackupOptions,
  folder: string,
  origin: KnownOrigin | null,
): BackupSteps {
  const { files, steps } = options;
  if (origin === null) return steps;
  return {
    ...steps,
    createSnapshot: async (snapshotPath) => {
      const snapshot = await steps.createSnapshot(snapshotPath);
      try {
        const markerFile = originMarkerFile({ ...origin, synced: snapshot.liveDataSynced });
        files.createEmptyFile(joinPath(folder, markerFile));
      } catch (error) {
        reportOriginMark(options, error);
      }
      return snapshot;
    },
  };
}

/** Reports that the origin could not be read or marked; the backup goes on. */
function reportOriginMark({ report }: ManualBackupOptions, error: unknown): void {
  report({ name: nameOfError(error), code: codeOfError(error), step: 'origin-mark' });
}

/**
 * Creates `backups/` and `backups/manual/` if missing, sets the device backup attribute on
 * `backups/` (ADR-0039 §3; a failure is only reported), then creates `<ms>/`, which must be new: a
 * folder that is there already belongs to another backup.
 *
 * @throws {InvalidBackupTimeError} if `<ms>` is no manual-backup folder name.
 * @throws whatever `createDirectory` throws.
 */
function createManualBackupFolder(options: ManualBackupOptions, paths: ManualBackupPaths): void {
  const { files } = options;
  if (!isManualBackupFolderName(nameOf(paths.folder))) throw new InvalidBackupTimeError();
  ensureFolders(files, [joinPath(files.documentDirectory, BACKUPS_FOLDER), paths.manual]);
  excludeFolderFromDeviceBackup(options, BACKUPS_FOLDER);
  files.createDirectory(paths.folder);
}

/**
 * Creates each of `folders` that is not a folder yet, in the given order (parents first). Shared
 * with R8 (`safety-backup.ts`).
 *
 * @throws whatever `kind` or `createDirectory` throws; the folders before it stay.
 */
export function ensureFolders(files: BackupStepFiles, folders: readonly string[]): void {
  for (const folder of folders) {
    if (files.kind(folder) !== 'directory') files.createDirectory(folder);
  }
}

/**
 * Deleting the previous backup, then – outside safe mode – `last_backup_at` (ADR-0012 B8). Both only
 * once the new ZIP's end record reads back intact: without `fsync` a final name alone does not prove
 * the file is whole (ADR-0012 §5). The first step reads the end and warns if nothing confirms it;
 * the second only follows its result, so one doubt gives one warning (ADR-0020, addendum of #667).
 */
function manualStepsAfterRename(
  options: ManualBackupOptions,
  paths: ManualBackupPaths,
): AfterRenameAction[] {
  const reportError = (error: unknown): void =>
    options.report({ name: nameOfError(error), code: codeOfError(error), step: 'previous-backup' });
  let endConfirmed = false;
  const previousBackup: AfterRenameAction = {
    step: 'previous-backup',
    run: (replaceable) => {
      const unconfirmed = unconfirmedEndOf(options.files, paths.zipPath, reportError);
      if (unconfirmed !== null) return unconfirmed;
      // Before the deletion, whose failure says nothing against the new backup.
      endConfirmed = true;
      deletePreviousBackups(options, paths, { replaceable, reportError });
      return null;
    },
  };
  const { mode } = options;
  if (mode.kind === 'safe') return [previousBackup];
  return [
    previousBackup,
    {
      step: 'last-backup-at',
      run: () => {
        if (endConfirmed) mode.recordLastBackupAt(paths.takenAt);
        return null;
      },
    },
  ];
}

/**
 * B8's deletion of the previous manual backups; the caller has confirmed the new ZIP's end record.
 * Only folders in `replaceable` go (`deletePreviousManualBackups`); every error it goes on after is
 * passed to `reportError`, and only a folder it could not delete or clear makes it throw.
 */
function deletePreviousBackups(
  options: ManualBackupOptions,
  paths: ManualBackupPaths,
  {
    replaceable,
    reportError,
  }: {
    readonly replaceable: readonly ReplaceableFolder[];
    readonly reportError: (error: unknown) => void;
  },
): void {
  deletePreviousManualBackups({
    files: options.files,
    manualFolder: paths.manual,
    newFolder: paths.folder,
    mode: options.mode.kind,
    replaceable,
    reportError,
  });
}

/**
 * Null if the end record of the ZIP at `zipPath` reads back intact, else why that is not known. A
 * failed read is reported and is no `error` of the step: only then is the new backup in doubt.
 */
function unconfirmedEndOf(
  files: Pick<BackupStepFiles, 'readEnd'>,
  zipPath: string,
  reportError: (error: unknown) => void,
): UnconfirmedEnd | null {
  try {
    const { size, tail } = files.readEnd(zipPath, END_RECORDS_MAX_LENGTH);
    return hasIntactEndRecord(tail, size) ? null : 'end-record-not-intact';
  } catch (error) {
    reportError(error);
    return 'end-record-unreadable';
  }
}

/** The errors of this app whose `code` is fixed and holds no path, so a report may carry it. */
const ERRORS_WITH_SAFE_CODE = [
  EntryTypeRefusedError,
  EntryNotAFileError,
  PathRedirectedError,
  EntryMissingError,
] as const;

/**
 * The loggable code of `error`: its own `code` if it is one of the app's errors with a fixed code,
 * else `error`. An error of the platform may carry anything in its `code`, so it is never passed on.
 */
export function codeOfError(error: unknown): string {
  for (const errorClass of ERRORS_WITH_SAFE_CODE) {
    if (error instanceof errorClass) return error.code;
  }
  return 'error';
}

/**
 * B9 of a manual backup that did not end `done` (ADR-0034, change 9): deletes its `<ms>/` folder
 * if it is empty or holds nothing but its markers as regular files. A ZIP that a failed rename
 * still moved there stays (ADR-0020 §2); the cleanup judges it. A marker whose `kind` throws (a
 * link or another entry type) keeps the folder and is reported, so B9 never follows a link.
 */
function removeUnusedFolder(options: ManualBackupOptions, folder: string): void {
  attemptB9(options, () => {
    const { files } = options;
    if (files.kind(folder) === 'directory' && holdsNothingButMarkers(files, folder)) {
      files.removeDirectory(folder);
    }
  });
}

/**
 * Whether every entry of `folder` is `normal-mode.mark` or an origin marker, as a regular file.
 *
 * @throws whatever `list` or `kind` throws.
 */
function holdsNothingButMarkers(files: BackupStepFiles, folder: string): boolean {
  const names = files.list(folder);
  return names.every(
    (name) =>
      (name === NORMAL_MODE_MARKER_FILE || isOriginMarkerFile(name)) &&
      files.kind(joinPath(folder, name)) === 'file',
  );
}

/**
 * The `ReportBackup` of the app: logs a report in development builds only. A report holds no
 * cause, message or path, so nothing else could leak; release builds log nothing all the same.
 */
export function reportBackupInDevelopment(report: BackupReport): void {
  if (__DEV__) console.warn('Backup step reported', report);
}
