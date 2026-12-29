/**
 * Facade: "Backup erstellen" of the backup screen, from the tap to the finished ZIP, over injected
 * dependencies (the device's are in `expo-manual-backup.ts`). It decides the mode from the held
 * database start, asks in safe mode before a previous backup is replaced
 * (`runConfirmedSafeModeBackup`), runs B1–B9 (`runManualBackup`) and tells the screen whether the
 * backup still waits for the data lock or works.
 *
 * The user can leave the screen at any time: `signal` is then aborted, every later dialog counts
 * as dismissed, and the backup ends as cancelled at its next step.
 */
import type { TFunction } from 'i18next';

import { nameOf, parentOf } from '../database/paths';
import type { AskDialog } from '../dialog';
import type { DeviceBackupPorts } from '../files/backup-exclusion';
import { ZIP_SUFFIX } from './backup-layout';
import {
  CANCELLED,
  nameOfError,
  runManualBackup,
  type BackupStepFiles,
  type BackupSteps,
  type BackupStepsFailure,
  type BackupStepsOutcome,
  type BackupWarning,
  type CancelSignal,
  type LiveDataMode,
  type LiveDataOrigin,
  type ReportBackup,
} from './backup-service';
import type { DataLock } from './data-lock';
import type { DataOperationOptions, DataOperationOutcome } from './data-operation';
import type { LeftoverCleanupOptions } from './leftover-cleanup';
import { findPreviousManualBackup, findShareableManualBackups } from './previous-manual-backup';
import { runConfirmedSafeModeBackup } from './safe-mode-backup-confirmation';

/** Why no backup can be made now. */
export type NoBackupReason =
  /** The database did not start because the storage is full; a backup needs storage as well. */
  | 'storage-full'
  /** The database did not start and there is no connection a backup could read. */
  | 'not-opened'
  /**
   * The start refused the data folder: `data/` may be lost, so the screen offers what is left on
   * the device instead (ADR-0051).
   */
  | 'data-folder-unexpected'
  /**
   * An interrupted restore could not be repaired. The screen offers what is left here too:
   * `pending.zip` may be the only copy of the old data (ADR-0012 §9).
   */
  | 'restore-recovery-failed'
  /** A ROLLBACK failed, at the start or later: only a full restart opens the database again. */
  | 'restart-required'
  /** An earlier backup or restore hangs and holds the data lock until the app is closed. */
  | 'check-stuck';

/** What a backup would read: the live database in its mode, or nothing. */
export type BackupSource =
  LiveDataMode | { readonly kind: 'none'; readonly reason: NoBackupReason };

/** Whether the backup waits for another data operation or runs. */
export type BackupPhase = 'waiting' | 'working';

/** What the screen passes with a tap on "Backup erstellen". */
export interface CreateBackupRequest {
  /** Aborted when the user cancels or leaves the screen. */
  readonly signal: CancelSignal;
  readonly onPhase: (phase: BackupPhase) => void;
  /**
   * This backup, or a restore or backup it waits for, hangs for good: `createManualBackup` then never
   * settles.
   */
  readonly onStuck: () => void;
  readonly ask: AskDialog;
}

/** A backup that passed the read-back and has its final name, as the screen shows it. */
export interface CreatedBackup {
  readonly zipPath: string;
  /**
   * Whether the end of the ZIP also read back intact under its final name. If not, the file may be
   * unusable (#665): the screen never calls it checked or complete and does not share it, and no
   * previous backup was replaced.
   */
  readonly endIntact: boolean;
  /** Its `<ms>` folder name (ADR-0012 §6), never `last_backup_at`. */
  readonly takenAt: number;
  /** The size of the ZIP in bytes, or null if it could not be read. */
  readonly size: number | null;
  /** How many photos and documents were missing on the device (B4). */
  readonly missingFiles: number;
  /** The previous backups kept because they may hold missing files, or null if there is none. */
  readonly protectedBackups: ProtectedBackups | null;
  /**
   * The previous backups that stay because nothing shows that they were made from the current
   * database while that was fully synced (ADR-0054 §2, addendum of #438), or null if there is none.
   * They may be the last copy of some data. One can be in `protectedBackups` or `unprotectedBackups`
   * too.
   */
  readonly otherDataBackups: ProtectedBackups | null;
  /**
   * The previous backups that could not be checked or protected and stay for that (ADR-0054, addendum
   * point 4): `all` if none of them could be checked, or null if there is none. A later backup may
   * replace them once it can check them. `not-synced` if every one stays because the live data could
   * not be fully synced (addendum of #425), whatever else is true of them. The new one then stays too
   * (addendum of #438).
   */
  readonly unprotectedBackups: ProtectedBackups | 'all' | 'not-synced' | null;
}

/** The backups that stay for one of the reasons (ADR-0048 §5, ADR-0054 §2 and addendum point 4). */
export interface ProtectedBackups {
  readonly count: number;
  /** The `<ms>` of the newest one. */
  readonly takenAt: number;
  /** The ZIP of the newest one, or null if it did not read back intact. */
  readonly shareablePath: string | null;
}

/** Why the backup did not start under the data lock. */
export type BlockedBackup = Exclude<
  DataOperationOutcome<unknown>,
  { readonly status: 'done'; readonly value: unknown }
>;

/** How "Backup erstellen" ended. */
export type CreateBackupOutcome =
  | { readonly status: 'created'; readonly backup: CreatedBackup }
  | { readonly status: 'cancelled' }
  | { readonly status: 'failed'; readonly failure: BackupStepsFailure }
  | BlockedBackup
  | { readonly status: 'unavailable'; readonly reason: NoBackupReason };

/** What `createManualBackup` needs from the device. */
export interface CreateBackupDeps {
  readonly lock: DataLock;
  /** What the database slot holds; read again under the lock, unlike `source`. */
  readonly heldStart: DataOperationOptions['heldStart'];
  readonly cleanup: Omit<LeftoverCleanupOptions, 'files'>;
  readonly files: BackupStepFiles;
  /** What this backup reads, decided once, when the user tapped. */
  readonly source: BackupSource;
  readonly steps: BackupSteps;
  /** The origin of the database `steps` read (`ManualBackupOptions.readOrigin`). */
  readonly readOrigin: () => LiveDataOrigin | null;
  readonly deviceBackup: DeviceBackupPorts;
  readonly now: () => number;
  /** Shares a previous manual backup from the safe-mode confirmation. */
  readonly share: (zipPath: string) => Promise<void>;
  readonly t: TFunction;
  /** `format.dateLong`. */
  readonly formatDate: (takenAt: number) => string;
  readonly report: ReportBackup;
}

/**
 * The ZIP's name: the text `backup.fileName` plus the device's local date, e.g.
 * `Heimro-Backup-2026-12-22.zip`, never a name or address from the data (ADR-0012 §6). Digits by
 * hand instead of `format`: a file name needs plain ASCII, and nothing parses it.
 */
export function backupFileName(baseName: string, now: number): string {
  const date = new Date(now);
  const twoDigits = (value: number): string => String(value).padStart(2, '0');
  const day = [date.getFullYear(), twoDigits(date.getMonth() + 1), twoDigits(date.getDate())].join(
    '-',
  );
  return `${baseName}-${day}${ZIP_SUFFIX}`;
}

/**
 * Creates a manual backup. In normal mode it starts at once. In safe mode it first asks if the new
 * backup would replace a previous one, and never writes to the live database.
 *
 * @throws what `runManualBackup` throws: a bug in a port or in the wiring, after the partial files
 *   were deleted and the lock was released.
 */
export async function createManualBackup(
  request: CreateBackupRequest,
  deps: CreateBackupDeps,
): Promise<CreateBackupOutcome> {
  const { source } = deps;
  if (source.kind === 'none') return { status: 'unavailable', reason: source.reason };
  if (source.kind === 'normal') return outcomeOf(await runInMode(source, request, deps), deps);

  const confirmed = await runConfirmedSafeModeBackup({
    findPrevious: () => findPreviousManualBackup({ files: deps.files, report: deps.report }),
    ask: askUnlessAborted(request),
    share: deps.share,
    startBackup: () => runInMode(source, request, deps),
    texts: { t: deps.t, formatDate: deps.formatDate },
    report: deps.report,
  });
  return confirmed.kind === 'cancelled' ? CANCELLED : outcomeOf(confirmed.result, deps);
}

/** B1–B9 in `mode`. */
function runInMode(
  mode: LiveDataMode,
  { signal, onPhase }: CreateBackupRequest,
  deps: CreateBackupDeps,
): Promise<DataOperationOutcome<BackupStepsOutcome>> {
  if (deps.lock.isBusy()) onPhase('waiting');
  return runManualBackup({
    lock: announcingStart(deps.lock, () => onPhase('working')),
    heldStart: deps.heldStart,
    cleanup: deps.cleanup,
    files: deps.files,
    steps: deps.steps,
    now: deps.now,
    fileName: backupFileName(deps.t('backup.fileName'), deps.now()),
    mode,
    readOrigin: deps.readOrigin,
    deviceBackup: deps.deviceBackup,
    signal,
    report: deps.report,
  });
}

/** Decorator: `lock`, calling `onStart` when an operation gets it. */
function announcingStart(lock: DataLock, onStart: () => void): DataLock {
  return {
    ...lock,
    runExclusive: (operation, options) =>
      lock.runExclusive(() => {
        onStart();
        return operation();
      }, options),
  };
}

/** Once the user left the screen, a dialog is not shown, or its answer no longer counts. */
function askUnlessAborted({ ask, signal }: CreateBackupRequest): AskDialog {
  return async (dialog) => {
    if (signal.aborted) return dialog.dismissChoice;
    const choice = await ask(dialog);
    return signal.aborted ? dialog.dismissChoice : choice;
  };
}

function outcomeOf(
  outcome: DataOperationOutcome<BackupStepsOutcome>,
  deps: CreateBackupDeps,
): CreateBackupOutcome {
  if (outcome.status !== 'done') return outcome;
  const { value } = outcome;
  if (value.status !== 'done') return value;
  const { zipPath, missingFiles, protectedFolders, fromOtherData, warnings } = value;
  return {
    status: 'created',
    backup: {
      zipPath,
      // Every other warning has the code `error` and is not about the new ZIP.
      endIntact: warnings.every(({ code }) => code === 'error'),
      takenAt: takenAtOf(parentOf(zipPath)),
      size: sizeOf(zipPath, deps),
      missingFiles,
      protectedBackups: backupsTakenAt(protectedFolders.map(takenAtOf), deps),
      otherDataBackups: backupsTakenAt(fromOtherData.map(takenAtOf), deps),
      unprotectedBackups: unprotectedBackupsOf(warnings, deps),
    },
  };
}

/** The `<ms>` of a manual backup's folder. */
function takenAtOf(folder: string): number {
  return Number(nameOf(folder));
}

function backupsTakenAt(times: readonly number[], deps: CreateBackupDeps): ProtectedBackups | null {
  if (times.length === 0) return null;
  const takenAt = Math.max(...times);
  const newest = findShareableManualBackups(deps).find((backup) => backup.takenAt === takenAt);
  return { count: times.length, takenAt, shareablePath: newest?.shareablePath ?? null };
}

function unprotectedBackupsOf(
  warnings: readonly BackupWarning[],
  deps: CreateBackupDeps,
): CreatedBackup['unprotectedBackups'] {
  if (warnings.some(({ step }) => step === 'sync-live-data')) return 'not-synced';
  const times: number[] = [];
  for (const warning of warnings) {
    if (warning.step !== 'protect-backups') continue;
    if (warning.takenAt === null) return 'all';
    times.push(warning.takenAt);
  }
  return backupsTakenAt(times, deps);
}

/** The ZIP's size; a failed read is reported and never turns the finished backup into a failure. */
function sizeOf(zipPath: string, { files, report }: CreateBackupDeps): number | null {
  try {
    return files.readEnd(zipPath, 0).size;
  } catch (error) {
    report({ name: nameOfError(error), code: 'error', step: 'backup-size' });
    return null;
  }
}
