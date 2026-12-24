/**
 * The one place that judges the folders in `backups/manual/` (ADR-0012 §5, §6; ADR-0034 §1):
 * which `<ms>` folders are the app's, whether each carries the marker `normal-mode.mark`, and
 * whether each holds a finished manual backup, and which of them the leftover cleanup keeps
 * (`keptManualBackupFolders`, ADR-0034 §3, ADR-0048 §2, ADR-0054 addendum points 2 and 5). The leftover
 * cleanup (`leftover-cleanup.ts`) deletes every judged folder outside the kept sets, B8
 * (`previous-backup-deletion.ts`) deletes the folders a new backup replaces (ADR-0034 §2; in safe
 * mode `foldersReplacedInSafeMode`), and the safe mode (`previous-manual-backup.ts`) names the
 * newest of those same folders.
 *
 * A manual backup counts as finished only if a ZIP with its final name has an intact end record
 * (founder decision on PR #172): without `fsync`, a power loss right after B8's rename can cut it
 * short. The other way round, a power loss can undo that rename, so a `*.partial` can be a finished
 * backup too (`FolderPartial`). This module only reads and computes; it never renames, deletes or
 * writes anything.
 */
import { END_RECORDS_MAX_LENGTH, hasIntactEndRecord } from '@nordbrise/home-core';

import { joinPath } from '../database/paths';
import {
  KEEP_MARKER_FILE,
  NORMAL_MODE_MARKER_FILE,
  PARTIAL_SUFFIX,
  ZIP_SUFFIX,
} from './backup-layout';
import { EntryTypeRefusedError } from './entry-errors';
import type { LeftoverFiles } from './leftover-cleanup';

/** The `<ms>` names of manual-backup folders: a decimal number without sign or leading zeros. */
const MANUAL_BACKUP_FOLDER_NAME = /^(0|[1-9][0-9]{0,15})$/;

/**
 * Whether `name` is the `<ms>` name of a manual-backup folder: a safe integer in decimal, without
 * sign or leading zeros. Entries with any other name are not the app's; the cleanup and the
 * backup service (`backup-service.ts`) leave them alone.
 */
export function isManualBackupFolderName(name: string): boolean {
  return MANUAL_BACKUP_FOLDER_NAME.test(name) && Number.isSafeInteger(Number(name));
}

/** The read-only file operations the judgement needs. */
export type ManualBackupFolderFiles = Pick<LeftoverFiles, 'kind' | 'list' | 'readEnd'>;

/** How far a manual-backup folder got, judged by its regular files named `*.zip`. */
export type ManualBackupFolderState =
  /** A `*.zip` whose end record is intact: a backup the user can share and restore. */
  | { readonly kind: 'intact'; readonly zipPath: string }
  /** `*.zip` files, none intact, and at least one could not be read: it may be finished. */
  | { readonly kind: 'unreadable' }
  /** `*.zip` files, all read, none with an intact end record: each was cut short. */
  | { readonly kind: 'not-intact' }
  /** No `*.zip` file: B8 never gave the ZIP its final name. */
  | { readonly kind: 'unfinished' };

/**
 * What sits beside a `*.partial` that may be a finished backup (ADR-0054, addendum point 5): a regular
 * file named `*.zip`, or none that could be confirmed.
 */
export type FolderPartial = 'next-to-zip' | 'alone';

/** Where a `<ms>` folder sits and when it was taken. */
interface ManualBackupFolderPlace {
  readonly path: string;
  /** The `<ms>` of the folder name: the clock at B1. */
  readonly takenAt: number;
  /**
   * What the check for `keep.mark` found in a folder with an entry named `*.zip` (ADR-0048 §2):
   * `present` for an entry of any type, a link included, `unchecked` if the check failed. Both
   * protect the folder (`isProtected`). Absent if nothing sits there or the folder has no `*.zip`.
   */
  readonly keepMark?: 'present' | 'unchecked';
  /**
   * Set if the folder holds a `*.partial` that is not provably cut short: a regular file whose end is
   * intact or cannot be read, or an entry whose type cannot be read. The app never deletes such a
   * folder on its own. Absent for a link or a folder under that name: the app wrote neither.
   */
  readonly partial?: FolderPartial;
}

/**
 * A `<ms>` folder whose marker and `*.zip` entries could all be checked: `marked` if
 * `normal-mode.mark` in it is a regular file, `unmarked` if nothing or a directory sits there.
 */
export interface JudgedManualBackupFolder extends ManualBackupFolderPlace {
  readonly marking: 'marked' | 'unmarked';
  readonly state: ManualBackupFolderState;
}

/**
 * A `<ms>` folder whose marker, or one of whose `*.zip` entries, could not be checked (a link,
 * another entry type or a failing `lstat`). It counts as neither marked nor unmarked and has no
 * state on purpose: whatever its ZIP, every caller keeps it and never counts it as the newest
 * intact backup (ADR-0034 §1, §3). It is reported once per judgement.
 */
export interface UnjudgedManualBackupFolder extends ManualBackupFolderPlace {
  readonly marking: 'unjudged';
  /** Whether it has an entry named `*.zip`, of any type: it may then hold a backup. */
  readonly hasZip: boolean;
}

/** A `<ms>` folder in `backups/manual/`, judged or not. */
export type ManualBackupFolder = JudgedManualBackupFolder | UnjudgedManualBackupFolder;

/** What `judgeManualBackupFolders` needs. */
export interface JudgeManualBackupFoldersOptions {
  readonly files: ManualBackupFolderFiles;
  /** The path of `backups/manual/`. */
  readonly manualFolder: string;
  /**
   * Receives every failed read the judgement goes on after: the error of every ZIP whose end
   * could not be read, of every `<ms>` entry whose kind could not be checked and every `<ms>` folder
   * that could not be listed (both are skipped), of every unjudged folder (once per folder), of every
   * `keep.mark` that could not be checked, and of a `*.partial` whose type or end could not be read.
   */
  readonly reportReadError: (error: unknown) => void;
  /**
   * Also receives the path and error of every skipped `<ms>` entry, so a caller can tell a foreign
   * link (`EntryTypeRefusedError`) from an entry that may hide a real backup (ADR-0048 §3).
   */
  readonly onSkippedEntry?: (path: string, error: unknown) => void;
}

/**
 * Every directory in `manualFolder` with a `<ms>` name, judged, in listing order. Nothing if
 * `manualFolder` is no directory. A `<ms>` entry whose own kind cannot be checked, or a folder that
 * cannot be listed, is skipped and reported, never followed (ADR-0054, addendum point 4). A caller
 * deletes only folders it got from here, so a skipped one stays, and it pushes no other one out of a
 * kept set. Every folder is read before this returns, so nothing is deleted in between.
 *
 * @throws whatever `files` throws while checking the kind of `manualFolder` or listing it; every
 *   other failed read is reported instead (`reportReadError`).
 */
export function judgeManualBackupFolders({
  files,
  manualFolder,
  reportReadError,
  onSkippedEntry,
}: JudgeManualBackupFoldersOptions): ManualBackupFolder[] {
  const skip = (path: string, error: unknown): void => {
    reportReadError(error);
    onSkippedEntry?.(path, error);
  };
  return listManualBackupFolders(files, manualFolder, skip).flatMap((folder) => {
    let names: readonly string[];
    try {
      names = files.list(folder.path);
    } catch (error) {
      skip(folder.path, error);
      return [];
    }
    return [judgeFolder(files, folder, names, reportReadError)];
  });
}

/**
 * Every directory in `manualFolder` with a `<ms>` name, in listing order, without looking into it.
 * Nothing if `manualFolder` is no directory. An entry whose own kind cannot be checked goes to
 * `onSkippedEntry` instead.
 *
 * @throws whatever `files` throws while checking the kind of `manualFolder` or listing it.
 */
export function listManualBackupFolders(
  files: Pick<ManualBackupFolderFiles, 'kind' | 'list'>,
  manualFolder: string,
  onSkippedEntry: (path: string, error: unknown) => void,
): { readonly path: string; readonly takenAt: number }[] {
  if (files.kind(manualFolder) !== 'directory') return [];
  return files
    .list(manualFolder)
    .filter(isManualBackupFolderName)
    .map((name) => ({ path: joinPath(manualFolder, name), takenAt: Number(name) }))
    .filter(({ path }) => isDirectory(files, path, (error) => onSkippedEntry(path, error)));
}

/**
 * The marked, unmarked or unjudged folder at `folder`, which holds `names`. Never throws: a failed
 * check of its marker or of a `*.zip` entry makes only this folder unjudged.
 */
function judgeFolder(
  files: ManualBackupFolderFiles,
  folder: ManualBackupFolderPlace,
  names: readonly string[],
  reportReadError: (error: unknown) => void,
): ManualBackupFolder {
  const hasZip = names.some((name) => name.endsWith(ZIP_SUFFIX));
  const keepMark = hasZip ? checkKeepMark(files, folder.path, reportReadError) : null;
  const marked = keepMark === null ? folder : { ...folder, keepMark };
  const hasPartial = holdsPossiblyFinishedPartial(files, folder.path, names, reportReadError);
  const withPartial = (hasRegularZip: boolean): ManualBackupFolderPlace =>
    hasPartial ? { ...marked, partial: hasRegularZip ? 'next-to-zip' : 'alone' } : marked;
  let checked: CheckedEntries;
  try {
    checked = checkEntries(files, folder.path, names);
  } catch (error) {
    reportReadError(error);
    const place = withPartial(holdsRegularZip(files, folder.path, names));
    return { ...place, marking: 'unjudged', hasZip };
  }
  return {
    ...withPartial(checked.zips.length > 0),
    marking: checked.marking,
    state: zipState(files, checked.zips, reportReadError),
  };
}

/**
 * What sits at `keep.mark` in `folder`, or null if nothing does. A check that fails is reported and
 * leaves the folder's marking and state alone; a link counts as an entry and is never followed.
 */
function checkKeepMark(
  files: ManualBackupFolderFiles,
  folder: string,
  reportReadError: (error: unknown) => void,
): 'present' | 'unchecked' | null {
  try {
    return files.kind(joinPath(folder, KEEP_MARKER_FILE)) === 'missing' ? null : 'present';
  } catch (error) {
    reportReadError(error);
    return error instanceof EntryTypeRefusedError ? 'present' : 'unchecked';
  }
}

/**
 * Whether the app never deletes `folder` on its own (ADR-0048 §2, ADR-0054 §2); in doubt it is
 * protected.
 */
export function isProtected(folder: ManualBackupFolder): boolean {
  return folder.keepMark !== undefined;
}

/**
 * Whether `folder` holds a `*.partial` that may be a finished backup, so neither the cleanup nor B8
 * touches the folder, whatever else is in it (ADR-0054, addendum point 5).
 */
export function mayHoldFinishedPartial(folder: ManualBackupFolder): boolean {
  return folder.partial !== undefined;
}

/**
 * Whether a `*.zip` in `folder` may hold a backup: its end is intact or cannot be read, or the folder
 * is unjudged. False for a folder without a `*.zip` and for a ZIP cut short, which the app cannot
 * restore.
 */
export function mayHoldBackup(folder: ManualBackupFolder): boolean {
  if (folder.marking === 'unjudged') return folder.hasZip;
  return folder.state.kind === 'intact' || folder.state.kind === 'unreadable';
}

/**
 * Whether B8 may delete `folder` only after the run confirmed it as replaceable (ADR-0054, addendum
 * point 3): it may hold a backup, or it cannot be judged.
 */
export function needsConfirmation(folder: ManualBackupFolder): boolean {
  return folder.marking === 'unjudged' || mayHoldBackup(folder);
}

/** The marking of a folder and its regular files named `*.zip`. */
interface CheckedEntries {
  readonly marking: JudgedManualBackupFolder['marking'];
  readonly zips: readonly string[];
}

/**
 * Checks the kind of the marker path and of every `*.zip` entry among `names` in `folder`.
 * Throws if any check throws: `kind` never follows a link and throws for one (#175).
 */
function checkEntries(
  files: ManualBackupFolderFiles,
  folder: string,
  names: readonly string[],
): CheckedEntries {
  const markerKind = files.kind(joinPath(folder, NORMAL_MODE_MARKER_FILE));
  const zips = names
    .filter((name) => name.endsWith(ZIP_SUFFIX))
    .map((name) => joinPath(folder, name))
    .filter((path) => files.kind(path) === 'file');
  return { marking: markerKind === 'file' ? 'marked' : 'unmarked', zips };
}

/** Whether an unjudged `folder` with `names` has a `*.zip` that is surely a regular file. */
function holdsRegularZip(
  files: ManualBackupFolderFiles,
  folder: string,
  names: readonly string[],
): boolean {
  return names
    .filter((name) => name.endsWith(ZIP_SUFFIX))
    .some((name) => {
      try {
        return files.kind(joinPath(folder, name)) === 'file';
      } catch {
        // Not reported: an unjudged folder is reported once, by the check that made it one.
        return false;
      }
    });
}

/**
 * Whether one of `names` in `folder` is a `*.partial` that is not provably cut short
 * (`ManualBackupFolderPlace.partial`). Reads no further once it found one.
 */
function holdsPossiblyFinishedPartial(
  files: ManualBackupFolderFiles,
  folder: string,
  names: readonly string[],
  reportReadError: (error: unknown) => void,
): boolean {
  return names
    .filter((name) => name.endsWith(PARTIAL_SUFFIX))
    .map((name) => joinPath(folder, name))
    .some((path) => {
      try {
        if (files.kind(path) !== 'file') return false;
      } catch (error) {
        // Foreign: the app wrote no link. The cleanup reports it, since it leaves it there.
        if (error instanceof EntryTypeRefusedError) return false;
        reportReadError(error);
        return true;
      }
      return !isProvablyCutShort(files, path, reportReadError);
    });
}

/**
 * Whether the end of the regular file `path` was read and is no intact end of a ZIP, so the app can
 * restore nothing from it. A read that fails is reported and proves nothing: false.
 */
export function isProvablyCutShort(
  files: Pick<ManualBackupFolderFiles, 'readEnd'>,
  path: string,
  reportReadError: (error: unknown) => void,
): boolean {
  return endRecordIsIntact(files, path, reportReadError) === false;
}

/** Whether `path` is a directory; false, and reported, if its kind cannot be checked. */
function isDirectory(
  files: Pick<ManualBackupFolderFiles, 'kind'>,
  path: string,
  reportReadError: (error: unknown) => void,
): boolean {
  try {
    return files.kind(path) === 'directory';
  } catch (error) {
    reportReadError(error);
    return false;
  }
}

/** Intact at the first final-named ZIP that ends intact; the later ones are not read. */
function zipState(
  files: ManualBackupFolderFiles,
  zips: readonly string[],
  reportReadError: (error: unknown) => void,
): ManualBackupFolderState {
  if (zips.length === 0) return { kind: 'unfinished' };
  let unreadable = false;
  for (const zipPath of zips) {
    const intact = endRecordIsIntact(files, zipPath, reportReadError);
    if (intact === true) return { kind: 'intact', zipPath };
    if (intact === null) unreadable = true;
  }
  return unreadable ? { kind: 'unreadable' } : { kind: 'not-intact' };
}

/** Whether the ZIP's end record is intact, or null (reported) if it could not be read. */
function endRecordIsIntact(
  files: Pick<ManualBackupFolderFiles, 'readEnd'>,
  zipPath: string,
  reportReadError: (error: unknown) => void,
): boolean | null {
  try {
    const { size, tail } = files.readEnd(zipPath, END_RECORDS_MAX_LENGTH);
    return hasIntactEndRecord(tail, size);
  } catch (error) {
    reportReadError(error);
    return null;
  }
}

/**
 * The path of `folder`'s intact ZIP, or null if it holds none or is unjudged: an unjudged folder
 * never counts as an intact backup, whatever its ZIP (ADR-0034 §1).
 */
export function intactZipPathOf(folder: ManualBackupFolder): string | null {
  if (folder.marking === 'unjudged') return null;
  return folder.state.kind === 'intact' ? folder.state.zipPath : null;
}

/**
 * The folders of one kind that the cleanup keeps (ADR-0054, addendum point 2): every folder that
 * may be restorable, since its ZIP ends intact or could not be read, and every folder whose ZIPs
 * are all cut short, unless an intact one in `folders` is newer. Its markers and its age never
 * cost a backup that may be restorable: a power loss can take a `keep.mark` or an origin marker.
 * Unfinished folders (no final-named ZIP) are never kept here, so interrupted attempts do not fill the
 * storage (ADR-0012 §5); `keepForPartial` holds those that may be a finished backup all the same.
 * Returns the kept folders in the order of `folders`.
 *
 * "Newer" is always the larger `<ms>`, the clock at B1 (as in `snapshot-retention.ts`). Folder
 * names are unique `<ms>`, so two folders never tie.
 */
export function keepPossiblyRestorable(
  folders: readonly JudgedManualBackupFolder[],
): JudgedManualBackupFolder[] {
  const intactTimes = folders
    .filter((folder) => folder.state.kind === 'intact')
    .map((folder) => folder.takenAt);
  return folders.filter((folder) => {
    switch (folder.state.kind) {
      case 'intact':
      case 'unreadable':
        return true;
      case 'not-intact':
        return !intactTimes.some((takenAt) => takenAt > folder.takenAt);
      case 'unfinished':
        return false;
    }
  });
}

/**
 * The kept sets of ADR-0034 §3 and ADR-0048 §2, as widened by the addendum of ADR-0054 (points 2
 * and 5). They never overlap: each folder is in at most one of them. Every list keeps the order of the
 * folders it was computed from.
 */
export interface KeptManualBackupFolders {
  /**
   * `keepPossiblyRestorable` of the unprotected folders judged marked (`normal-mode.mark` is a
   * regular file).
   */
  readonly keepMarked: readonly JudgedManualBackupFolder[];
  /** `keepPossiblyRestorable` of the unprotected folders judged unmarked. */
  readonly keepUnmarked: readonly JudgedManualBackupFolder[];
  /**
   * Every unprotected unjudged folder, finished or not, that is not in `keepForPartial`; none takes
   * part in the two sets above.
   */
  readonly keepUnjudged: readonly UnjudgedManualBackupFolder[];
  /**
   * Every protected folder (`isProtected`), judged or not. None takes part in the other sets, so it
   * never pushes another backup out of them.
   */
  readonly keepProtected: readonly ManualBackupFolder[];
  /**
   * Every folder that stays only because of a `*.partial` that may be a finished backup (ADR-0054,
   * addendum points 5 and 6): a judged one that is in no other set, and an unjudged one without a
   * confirmed `*.zip`. No backup to share or restore: the backup screen shows it as a further copy
   * the app cannot check (#290), and only the user deletes it (`deleteFurtherCopy`).
   */
  readonly keepForPartial: readonly ManualBackupFolder[];
  /** The union of the five sets: every folder the leftover cleanup keeps. */
  readonly kept: readonly ManualBackupFolder[];
}

/**
 * The one place of the keep rule for manual-backup folders (ADR-0034 §3, ADR-0048 §2, ADR-0054
 * addendum points 2 and 5): every protected folder; of the others, `keepPossiblyRestorable` of the
 * marked folders and of the unmarked folders, every unjudged folder, and every folder with a
 * `*.partial` that may be a finished backup, such as one whose rename in B8 a power loss undid; and
 * their union. The union holds every folder with a `*.zip` or a `*.partial` that may be restorable.
 * Only an unprotected intact folder of the same kind lets a cut-short one go: an unjudged or a
 * protected folder, or a `*.partial`, pushes nothing out.
 */
export function keptManualBackupFolders(
  folders: readonly ManualBackupFolder[],
): KeptManualBackupFolders {
  const keepProtected = folders.filter(isProtected);
  const unprotected = folders.filter((folder) => !isProtected(folder));
  const judged = unprotected.filter(isJudged);
  const keepMarked = keepPossiblyRestorable(judged.filter((folder) => folder.marking === 'marked'));
  const keepUnmarked = keepPossiblyRestorable(
    judged.filter((folder) => folder.marking === 'unmarked'),
  );
  const keepUnjudged = unprotected.filter(isUnjudged).filter(({ partial }) => partial !== 'alone');
  const otherwiseKept = new Set(
    [...keepMarked, ...keepUnmarked, ...keepUnjudged, ...keepProtected].map(({ path }) => path),
  );
  const keepForPartial = folders.filter(
    (folder) => mayHoldFinishedPartial(folder) && !otherwiseKept.has(folder.path),
  );
  const kept = folders.filter(
    (folder) => otherwiseKept.has(folder.path) || mayHoldFinishedPartial(folder),
  );
  return { keepMarked, keepUnmarked, keepUnjudged, keepForPartial, keepProtected, kept };
}

/**
 * The folders among `folders` that a manual backup in safe mode replaces (ADR-0034 §2, ADR-0054
 * addendum point 3), in their order: every judged folder outside `keepMarked` and
 * `keepProtected` without a `*.partial` that may be a finished backup. So safe mode keeps every
 * backup from normal mode that may be restorable, not only the newest. It writes none, so they do
 * not grow in number. B8 deletes the replaced ones the run confirmed (`previous-backup-deletion.ts`),
 * and the safe-mode confirmation names the newest of them (`previous-manual-backup.ts`, ADR-0034
 * §4), so the dialog and the deletion follow one rule. An unjudged folder is never replaced.
 */
export function foldersReplacedInSafeMode(
  folders: readonly ManualBackupFolder[],
): JudgedManualBackupFolder[] {
  const { keepMarked } = keptManualBackupFolders(folders);
  const keptMarkedPaths = new Set(keepMarked.map((folder) => folder.path));
  return folders
    .filter(isJudged)
    .filter((folder) => !isProtected(folder) && !mayHoldFinishedPartial(folder))
    .filter((folder) => !keptMarkedPaths.has(folder.path));
}

function isJudged(folder: ManualBackupFolder): folder is JudgedManualBackupFolder {
  return folder.marking !== 'unjudged';
}

function isUnjudged(folder: ManualBackupFolder): folder is UnjudgedManualBackupFolder {
  return folder.marking === 'unjudged';
}
