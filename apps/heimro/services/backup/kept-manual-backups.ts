/**
 * The model of the manual backups and further copies on the device, for the backup screen (ADR-0034
 * §4, ADR-0048 §5, ADR-0054 addendum of #402, point 6). Backups are unencrypted full copies, so every
 * one the app keeps is here, or `mayHideCopies` says that one may be missing.
 *
 * - **Backups:** the judged folders of `keepMarked`, `keepUnmarked` and `keepProtected`.
 * - **Further copies:** what the app cannot check and so neither shares nor restores: an unjudged
 *   folder, protected or not, with a regular `*.zip` or a `*.partial` that may be a finished backup, and
 *   every folder of `keepForPartial`. These are the folders `deleteFurtherCopy` erases.
 *
 * It only reads, takes no lock and needs no open database. So during a running backup the new one can
 * appear as a further copy for a moment; the screen reads again afterwards.
 *
 * Logs: only `name`, `code` and `step` of each error, through `report`; never a path.
 */
import { joinPath } from '../database/paths';
import {
  BACKUPS_FOLDER,
  isOriginMarkerFile,
  MANUAL_BACKUPS_FOLDER,
  originMarkerFile,
  PARTIAL_SUFFIX,
  ZIP_SUFFIX,
  type MarkedOrigin,
} from './backup-layout';
import {
  codeOfError,
  nameOfError,
  type BackupStepFiles,
  type ReportBackup,
} from './backup-service';
import { EntryTypeRefusedError } from './entry-errors';
import {
  intactZipPathOf,
  isProtected,
  judgeManualBackupFolders,
  keptManualBackupFolders,
  mayHoldFinishedPartial,
  type JudgedManualBackupFolder,
  type ManualBackupFolder,
} from './manual-backup-folders';
import { mayHoldMissingFile } from './manual-backup-protection';
import { replacedFolders, type PreviousBackupDeletionMode } from './previous-backup-deletion';
import type { ShownManualBackups } from './shown-backup-deletion';

/**
 * Why the app never deletes a protected copy on its own. `keep.mark` is empty and names no reason, so
 * they are worked out from what is on the device now.
 * - `may-hold-missing-files`: it holds a file that is missing now, or nothing rules that out (ADR-0048
 *   §1); or it was made from the current data, and then nothing else explains the mark.
 * - `from-other-data`: its origin marker names other data than the current one (ADR-0054 §2).
 * - `origin-unconfirmed`: where it comes from cannot be checked. The current origin is unknown (no open
 *   database), it has no origin marker, the marker cannot be read, or the marker names the current data
 *   but says that this data was not fully synced.
 */
export type KeepReason = 'may-hold-missing-files' | 'from-other-data' | 'origin-unconfirmed';

/** What a backup and a further copy have in common. */
export interface KeptCopy {
  /** The `<ms>` of its folder: when it was made, and its name for a delete. */
  readonly takenAt: number;
  /**
   * The size of its regular `*.zip` and `*.partial` files, or null if one of them could not be read. A
   * link does not count.
   */
  readonly sizeInBytes: number | null;
  /** Why it is protected; empty if it is not. At most one of the two reasons about its origin. */
  readonly keepReasons: readonly KeepReason[];
  /**
   * Whether it holds a file that is missing now, or nothing rules that out, protected or not: a file can
   * go missing after the last backup, which then has no `keep.mark` yet (#692). Only for the question
   * before a delete; it protects nothing. If protected, true exactly with that reason in `keepReasons`.
   */
  readonly mayHoldMissingFiles: boolean;
  /**
   * Whether a `*.partial` that may be a finished backup lies next to its ZIP, in whatever state that is; a
   * delete takes both (#719). False if the folder has no ZIP.
   */
  readonly mayHoldFinishedPartial: boolean;
  /** How many of the shown backups and further copies stay if this one is deleted. */
  readonly others: { readonly backups: number; readonly furtherCopies: number };
}

/** A manual backup the screen shows as a backup. */
export interface KeptBackup extends KeptCopy {
  /**
   * Whether it was written in normal mode (`normal-mode.mark`), also if it is protected. It says how
   * the database was opened, never that the ZIP was checked or can surely be restored (ADR-0054,
   * addendum of #402, remaining risk 5).
   */
  readonly fromNormalMode: boolean;
  /** Its ZIP if that ends intact, so it can be shared and restored; else null, and neither is offered. */
  readonly shareablePath: string | null;
  /**
   * Whether every ZIP in it was read and none ends intact, so reading again later does not help. False if
   * one could not be read. A `*.partial` next to it may still be a finished backup
   * (`mayHoldFinishedPartial`).
   */
  readonly isNotIntact: boolean;
  /**
   * Whether it is such a damaged one and the next backup may delete it (`replacedFolders`, #716). False for
   * every other one, which says nothing about it: only the plan of that backup decides (`planProtection`).
   */
  readonly damagedMayBeReplaced: boolean;
}

/** What is in `backups/manual/`; both lists newest first. */
export type KeptManualBackups =
  | {
      readonly status: 'read';
      readonly backups: readonly KeptBackup[];
      readonly furtherCopies: readonly KeptCopy[];
      /** The two lists as `deleteShownBackup` needs them. */
      readonly shown: ShownManualBackups;
      /**
       * Whether an entry could not be read that may hold a copy which is in neither list. A link does
       * not count: the app wrote none.
       */
      readonly mayHideCopies: boolean;
    }
  /** `backups/manual/` as a whole could not be read: nothing is known, and it may hold backups. */
  | { readonly status: 'unreadable' };

/** What `readKeptManualBackups` needs. */
export interface KeptManualBackupsOptions {
  readonly files: Pick<
    BackupStepFiles,
    'documentDirectory' | 'kind' | 'list' | 'readEnd' | 'size' | 'openForReading'
  >;
  /** The origin of the current data, or null if it is unknown, as without an open database. */
  readonly currentOrigin: Pick<MarkedOrigin, 'deviceId' | 'restoreNumber'> | null;
  /**
   * The stored file paths missing on the device now, or `unknown`: then no manifest is read, and every
   * copy that may hold a backup may also hold missing files.
   */
  readonly missingFiles: readonly string[] | 'unknown';
  /** The mode a new backup would be taken in now; it decides which ones that backup replaces. */
  readonly nextBackupMode: PreviousBackupDeletionMode;
  /** Receives every read that failed, for dev logs. */
  readonly report: ReportBackup;
}

/** The `step` of the reports. */
const STEP = 'kept-backups';

type ReportError = (error: unknown) => void;

/** A folder to show and the size of its copy. */
interface MeasuredFolder<Folder extends ManualBackupFolder = ManualBackupFolder> {
  readonly folder: Folder;
  readonly sizeInBytes: number | null;
}

/** The folders to show, each list newest first. */
interface FoldersToShow {
  readonly backups: readonly MeasuredFolder<JudgedManualBackupFolder>[];
  readonly furtherCopies: readonly MeasuredFolder[];
  /** The paths of those a new backup can replace, by the rule of the deletion itself. */
  readonly replacedPaths: ReadonlySet<string>;
  readonly mayHideCopies: boolean;
}

/**
 * Every manual backup and further copy the app keeps. Never rejects for a failed read: one folder that
 * cannot be read sets `mayHideCopies`, and `backups/manual/` itself gives `unreadable`.
 */
export async function readKeptManualBackups(
  options: KeptManualBackupsOptions,
): Promise<KeptManualBackups> {
  const { report } = options;
  const reportError: ReportError = (error) =>
    report({ name: nameOfError(error), code: codeOfError(error), step: STEP });
  let found: FoldersToShow;
  try {
    found = foldersToShow(options, reportError);
  } catch (error) {
    reportError(error);
    return { status: 'unreadable' };
  }

  const backupCount = found.backups.length;
  const furtherCount = found.furtherCopies.length;
  const backups: KeptBackup[] = [];
  for (const { folder, sizeInBytes } of found.backups) {
    const isNotIntact = folder.state.kind === 'not-intact';
    backups.push({
      takenAt: folder.takenAt,
      sizeInBytes,
      ...(await whatMayBeLostWith(folder, options, reportError)),
      others: { backups: backupCount - 1, furtherCopies: furtherCount },
      fromNormalMode: folder.marking === 'marked',
      shareablePath: intactZipPathOf(folder),
      isNotIntact,
      mayHoldFinishedPartial: folder.partial === 'next-to-zip',
      damagedMayBeReplaced: isNotIntact && found.replacedPaths.has(folder.path),
    });
  }
  const furtherCopies: KeptCopy[] = [];
  for (const { folder, sizeInBytes } of found.furtherCopies) {
    furtherCopies.push({
      takenAt: folder.takenAt,
      sizeInBytes,
      ...(await whatMayBeLostWith(folder, options, reportError)),
      mayHoldFinishedPartial: folder.partial === 'next-to-zip',
      others: { backups: backupCount, furtherCopies: furtherCount - 1 },
    });
  }
  return {
    status: 'read',
    backups,
    furtherCopies,
    shown: {
      backups: backups.map(({ takenAt }) => takenAt),
      furtherCopies: furtherCopies.map(({ takenAt }) => takenAt),
    },
    mayHideCopies: found.mayHideCopies,
  };
}

/**
 * Judges `backups/manual/` and sorts its folders into the two lists.
 *
 * @throws whatever checking or listing `backups/manual/` itself throws.
 */
function foldersToShow(
  { files, nextBackupMode }: KeptManualBackupsOptions,
  reportError: ReportError,
): FoldersToShow {
  let mayHideCopies = false;
  const folders = judgeManualBackupFolders({
    files,
    manualFolder: joinPath(
      joinPath(files.documentDirectory, BACKUPS_FOLDER),
      MANUAL_BACKUPS_FOLDER,
    ),
    reportReadError: reportError,
    onSkippedEntry: (_path, error) => {
      if (!(error instanceof EntryTypeRefusedError)) mayHideCopies = true;
    },
  });
  const kept = keptManualBackupFolders(folders);
  const backupPaths = new Set(
    [...kept.keepMarked, ...kept.keepUnmarked, ...kept.keepProtected].map(({ path }) => path),
  );
  const partialPaths = new Set(kept.keepForPartial.map(({ path }) => path));

  const backups: MeasuredFolder<JudgedManualBackupFolder>[] = [];
  const furtherCopies: MeasuredFolder[] = [];
  for (const folder of [...folders].sort((a, b) => b.takenAt - a.takenAt)) {
    const { hasZip, zipUnchecked, sizeInBytes } = measure(files, folder, reportError);
    if (folder.marking === 'unjudged') {
      if (hasZip || mayHoldFinishedPartial(folder)) furtherCopies.push({ folder, sizeInBytes });
      else if (zipUnchecked) mayHideCopies = true;
    } else if (partialPaths.has(folder.path)) {
      furtherCopies.push({ folder, sizeInBytes });
    } else if (backupPaths.has(folder.path) && holdsCopy(folder)) {
      backups.push({ folder, sizeInBytes });
    }
  }
  const replacedPaths = new Set(replacedFolders(folders, nextBackupMode).map(({ path }) => path));
  return { backups, furtherCopies, replacedPaths, mayHideCopies };
}

/** False for a protected folder whose only `*.zip` is a folder: the app wrote nothing in it. */
function holdsCopy(folder: JudgedManualBackupFolder): boolean {
  return folder.state.kind !== 'unfinished' || mayHoldFinishedPartial(folder);
}

/** What a look at the `*.zip` and `*.partial` entries of a folder found. */
interface Measured {
  /** Whether a `*.zip` is surely a regular file. */
  readonly hasZip: boolean;
  /** Whether there may be a `*.zip` that could not be checked. A link is not meant. */
  readonly zipUnchecked: boolean;
  /** The size of all regular ones, or null if one could not be checked or measured. */
  readonly sizeInBytes: number | null;
}

function measure(
  files: KeptManualBackupsOptions['files'],
  folder: ManualBackupFolder,
  reportError: ReportError,
): Measured {
  let names: readonly string[];
  try {
    names = files.list(folder.path);
  } catch (error) {
    reportError(error);
    return { hasZip: false, zipUnchecked: true, sizeInBytes: null };
  }
  let hasZip = false;
  let zipUnchecked = false;
  let sizeInBytes: number | null = 0;
  for (const name of names) {
    const isZip = name.endsWith(ZIP_SUFFIX);
    if (!isZip && !name.endsWith(PARTIAL_SUFFIX)) continue;
    const path = joinPath(folder.path, name);
    let isFile = false;
    try {
      isFile = files.kind(path) === 'file';
      if (isFile) {
        const size = files.size(path);
        if (sizeInBytes !== null) sizeInBytes += size;
      }
    } catch (error) {
      reportError(error);
      if (error instanceof EntryTypeRefusedError) continue;
      sizeInBytes = null;
      if (isZip && !isFile) zipUnchecked = true;
    }
    if (isZip && isFile) hasZip = true;
  }
  return { hasZip, zipUnchecked, sizeInBytes };
}

/** Why `folder` is protected, if it is, and whether it may hold a missing file in any case. */
async function whatMayBeLostWith(
  folder: ManualBackupFolder,
  { files, currentOrigin, missingFiles }: KeptManualBackupsOptions,
  reportError: ReportError,
): Promise<Pick<KeptCopy, 'keepReasons' | 'mayHoldMissingFiles'>> {
  const isKept = isProtected(folder);
  const originReason = isKept ? originReasonOf(folder, files, currentOrigin, reportError) : null;
  if (isKept && originReason === null) {
    return { keepReasons: ['may-hold-missing-files'], mayHoldMissingFiles: true };
  }
  // The protection looks only into a `*.zip`, but a `*.partial` may be a finished backup too.
  const isMissing = missingFiles === 'unknown' || missingFiles.length > 0;
  const mayHoldMissingFiles =
    (isMissing && mayHoldFinishedPartial(folder)) ||
    (await mayHoldMissingFile(folder, missingFiles, { files, reportError }));
  if (originReason === null) return { keepReasons: [], mayHoldMissingFiles };
  const keepReasons: readonly KeepReason[] = mayHoldMissingFiles
    ? ['may-hold-missing-files', originReason]
    : [originReason];
  return { keepReasons, mayHoldMissingFiles };
}

/** What the origin of `folder` adds as a reason, or null if it is surely the current, synced data. */
function originReasonOf(
  folder: ManualBackupFolder,
  files: KeptManualBackupsOptions['files'],
  currentOrigin: KeptManualBackupsOptions['currentOrigin'],
  reportError: ReportError,
): Exclude<KeepReason, 'may-hold-missing-files'> | null {
  if (currentOrigin === null) return 'origin-unconfirmed';
  try {
    const markers = files
      .list(folder.path)
      .filter(isOriginMarkerFile)
      .filter((name) => files.kind(joinPath(folder.path, name)) === 'file');
    if (markers.includes(originMarkerFile({ ...currentOrigin, synced: true }))) return null;
    const notSynced = originMarkerFile({ ...currentOrigin, synced: false });
    return markers.some((name) => name !== notSynced) ? 'from-other-data' : 'origin-unconfirmed';
  } catch (error) {
    reportError(error);
    return 'origin-unconfirmed';
  }
}
