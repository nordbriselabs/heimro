/**
 * The iOS device backup exclusion of the app (ADR-0039): the `BackupExclusion` port and the rules
 * for where it may be used. Services get the port injected, so their tests use a fake and never
 * load the native module (`modules/backup-exclusion`); `expo-backup-exclusion.ts` picks the iOS
 * module or the Android no-op.
 *
 * The attribute is set to `true` only on the four folders `backups/`, `backup-work/`,
 * `restore-staging/` and `snapshots/` directly in the document directory, and only when `lstat`
 * reports a folder there – never on `data/`, a `data.*` folder, the document directory, a file or
 * through a link. Because R11 renames `restore-staging/` to `data/`, R9 clears it on
 * `restore-staging/` first (`includeStagingInDeviceBackup`), and the start cleanup run clears it on
 * `data/` if it was ever set there (`applyDeviceBackupExclusionAtStart`).
 *
 * Setting the attribute never blocks: a failure is reported with `name`, `code` and `step` only,
 * never a path (ADR-0012 §11), and the flow goes on. A folder that stays included is the state of
 * the builds before ADR-0039, not a loss of data.
 */
import {
  BACKUP_WORK_FOLDER,
  BACKUPS_FOLDER,
  RESTORE_STAGING_FOLDER,
} from '../backup/backup-layout';
import { DATA_FOLDER, joinPath, SNAPSHOTS_FOLDER } from '../database/paths';
import type { FileStat } from './file-stat';

/**
 * Port: the device backup attribute of a folder (`isExcludedFromBackup` on iOS). Each call is one
 * synchronous system call; every error throws, and no error holds the path.
 */
export interface BackupExclusion {
  /** Sets the attribute of the folder at `path`. */
  setExcluded(path: string, excluded: boolean): void;
  /** Reads the attribute of the folder at `path`, never a cached value. */
  isExcluded(path: string): boolean;
}

/** The ports a service needs to exclude a folder: `lstat` to judge the entry, and the attribute. */
export interface DeviceBackupPorts {
  readonly fileStat: FileStat;
  readonly exclusion: BackupExclusion;
}

/** `DeviceBackupPorts` plus the document directory the four folders live in. */
export interface DeviceBackupDeps extends DeviceBackupPorts {
  /** The app's document directory, a plain absolute path without trailing `/`. */
  readonly documentDirectory: string;
}

/** What a report may hold: the error's `name` (or its type), a fixed code and a fixed step. */
export interface DeviceBackupReport {
  readonly name: string;
  readonly code: string;
  readonly step: string;
}

/** Receives every report of the helpers here; `ReportBackup` of the backup services fits. */
export type ReportDeviceBackup = (report: DeviceBackupReport) => void;

/** The folders directly in the document directory that are kept out of the device backup. */
export const EXCLUDED_FOLDERS: readonly string[] = Object.freeze([
  BACKUPS_FOLDER,
  BACKUP_WORK_FOLDER,
  RESTORE_STAGING_FOLDER,
  SNAPSHOTS_FOLDER,
]);

/** The prefix of every step reported here; a folder's step is `<prefix>-<folder>`. */
const STEP_PREFIX = 'device-backup';

/** The step of a refused path: one that is none of the four folders. */
const REFUSED_STEP = `${STEP_PREFIX}-refused`;

/** The step of R9's clear of `restore-staging/`, apart from R2's set on the same folder. */
const STAGING_INCLUSION_STEP = `${STEP_PREFIX}-include-restore-staging`;

/** The step of the start cleanup's check of `data/`. */
const DATA_STEP = `${STEP_PREFIX}-data`;

/** The `name` of a report that no error caused. */
const REPORT_NAME = 'DeviceBackupExclusion';

/** Report codes; fixed identifiers, never an error's own text. */
const CODE_ERROR = 'error';
const CODE_PATH_REFUSED = 'path-refused';
const CODE_DATA_CLEARED = 'data-exclusion-cleared';

/** The step reported for a folder of the four. */
function stepOf(folder: string): string {
  return `${STEP_PREFIX}-${folder}`;
}

/**
 * Sets the attribute to `true` on `path`, if it is one of the four folders directly in the
 * document directory and `lstat` reports a folder there; a missing entry, a file, a link or another
 * entry type is left alone. Never throws: a refused path and every error are reported, and the
 * caller goes on.
 */
export function excludeFromDeviceBackup(
  deps: DeviceBackupDeps,
  path: string,
  report: ReportDeviceBackup,
): void {
  // Compared with each allowed path as built here, so no path is parsed and nothing can throw.
  const folder = EXCLUDED_FOLDERS.find((name) => joinPath(deps.documentDirectory, name) === path);
  if (folder === undefined) {
    report({ name: REPORT_NAME, code: CODE_PATH_REFUSED, step: REFUSED_STEP });
    return;
  }
  try {
    if (deps.fileStat.lstat(path)?.type !== 'directory') return;
    deps.exclusion.setExcluded(path, true);
  } catch (error) {
    report({ name: nameOfError(error), code: CODE_ERROR, step: stepOf(folder) });
  }
}

/** What `includeStagingInDeviceBackup` needs; no `lstat`, R2 created the folder in this run. */
export type StagingInclusionDeps = Pick<DeviceBackupDeps, 'documentDirectory' | 'exclusion'>;

/** How R9's clear of `restore-staging/` ended. */
export type StagingInclusion =
  /** The attribute reads `false`: R9 may write the marker. */
  | 'cleared'
  /** The native module could not be loaded in this run, so R2 could not have set it either. */
  | 'skipped';

/** Why `restore-staging/` could not be confirmed as included; a fixed identifier. */
export type StagingInclusionFailure =
  /** Reading the attribute back threw, so its state is unknown. */
  | 'error'
  /** The attribute still reads `true` after the clear. */
  | 'still-excluded';

/**
 * R9's clear failed (ADR-0039 §3): the restore ends before the marker, as a failed marker write
 * would. Internal to the restore: never stored, exported or shown. `message` holds no path; the
 * original error, if any, is the hidden `cause`, never serialized or logged.
 */
export class StagingInclusionError extends Error {
  override readonly name = 'StagingInclusionError';
  readonly code = 'stagingInclusionFailed';
  readonly reason: StagingInclusionFailure;

  constructor(reason: StagingInclusionFailure, cause?: unknown) {
    super(`restore-staging could not be included in the device backup: ${reason}`);
    this.reason = reason;
    // Non-enumerable, so serialising the error leaves the cause out (as `RestoreStagingError`).
    Object.defineProperty(this, 'cause', { value: cause, writable: true, configurable: true });
  }
}

/** Which errors of the port mean "the native module could not be loaded". */
export type IsUnavailable = (error: unknown) => boolean;

/**
 * R9, amended by ADR-0039 §3: decides on the attribute of `restore-staging/` as it reads right
 * before the marker, not on what R2 reported, so the data R11 makes `data/` carries no exclusion.
 *
 * 1. Sets the attribute to `false`. If that throws because the module could not be loaded in this
 *    run (`isUnavailable`), the step is skipped: R2 could not have set it either. Any other error
 *    is reported (`name`, `code`, `step` only) and the read-back still decides.
 * 2. Reads the attribute back: `false` clears the way for the marker, also when step 1 threw.
 *
 * R2 and R9 must use **one `BackupExclusion` instance** per restore, whose loader keeps the result
 * of its first load (`createDeviceBackupExclusion` does): with a fresh instance, a load that worked
 * in R2 but fails here would read as "not loaded, skip" and let an excluded `restore-staging/`
 * become `data/`. The call site is the restore service (#2).
 *
 * @throws {StagingInclusionError} `still-excluded` if the read-back is `true`, `error` if the
 *   read-back throws. The restore then ends before R9, as a failed marker write would.
 */
export function includeStagingInDeviceBackup(
  deps: StagingInclusionDeps,
  isUnavailable: IsUnavailable,
  report: ReportDeviceBackup,
): StagingInclusion {
  const staging = joinPath(deps.documentDirectory, RESTORE_STAGING_FOLDER);
  try {
    deps.exclusion.setExcluded(staging, false);
  } catch (error) {
    if (isUnavailable(error)) return 'skipped';
    report({ name: nameOfError(error), code: CODE_ERROR, step: STAGING_INCLUSION_STEP });
  }
  let excluded: boolean;
  try {
    excluded = deps.exclusion.isExcluded(staging);
  } catch (error) {
    throw new StagingInclusionError('error', error);
  }
  if (excluded) throw new StagingInclusionError('still-excluded');
  return 'cleared';
}

/**
 * Step 3 of the start cleanup run (ADR-0039 §3, amending ADR-0025 §1): sets the attribute on
 * `backups/` and `snapshots/` where each is a folder, then, as a second layer behind R9, reads
 * `data/` (if a folder) and sets it to `false` if it reads `true`, reporting that it did. Never sets
 * `true` on `data/`. Never throws: every error is reported, and one folder's failure does not stop
 * the next.
 */
export function applyDeviceBackupExclusionAtStart(
  deps: DeviceBackupDeps,
  report: ReportDeviceBackup,
): void {
  excludeFromDeviceBackup(deps, joinPath(deps.documentDirectory, BACKUPS_FOLDER), report);
  excludeFromDeviceBackup(deps, joinPath(deps.documentDirectory, SNAPSHOTS_FOLDER), report);
  includeDataInDeviceBackup(deps, report);
}

/** Clears the attribute on `data/` if it is set; never sets it. Never throws. */
function includeDataInDeviceBackup(deps: DeviceBackupDeps, report: ReportDeviceBackup): void {
  const data = joinPath(deps.documentDirectory, DATA_FOLDER);
  try {
    if (deps.fileStat.lstat(data)?.type !== 'directory') return;
    if (!deps.exclusion.isExcluded(data)) return;
    deps.exclusion.setExcluded(data, false);
    report({ name: REPORT_NAME, code: CODE_DATA_CLEARED, step: DATA_STEP });
  } catch (error) {
    report({ name: nameOfError(error), code: CODE_ERROR, step: DATA_STEP });
  }
}

/** What the development check found for one folder. */
export type DeviceBackupState = 'missing' | 'not-a-folder' | 'excluded' | 'included' | 'error';

/** One line of the development check. */
export interface DeviceBackupStateEntry {
  readonly folder: string;
  readonly state: DeviceBackupState;
}

/**
 * The development check of ADR-0039 §4: the state of the four folders and of `data/`, read through
 * the port (never a cached value). An error is the state `error`; nothing throws.
 */
export function readDeviceBackupStates(deps: DeviceBackupDeps): readonly DeviceBackupStateEntry[] {
  return [...EXCLUDED_FOLDERS, DATA_FOLDER].map((folder) => ({
    folder,
    state: stateOf(deps, joinPath(deps.documentDirectory, folder)),
  }));
}

function stateOf(deps: DeviceBackupDeps, path: string): DeviceBackupState {
  try {
    const entry = deps.fileStat.lstat(path);
    if (entry === null) return 'missing';
    if (entry.type !== 'directory') return 'not-a-folder';
    return deps.exclusion.isExcluded(path) ? 'excluded' : 'included';
  } catch {
    // The check only shows a state; the error itself may carry a path, so it is not kept.
    return 'error';
  }
}

/** The loggable kind of `error`: its `name`, never its `message`, which can name a path. */
function nameOfError(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}
