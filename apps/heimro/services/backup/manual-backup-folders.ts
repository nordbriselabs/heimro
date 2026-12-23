/**
 * The one place that judges the folders in `backups/manual/` (ADR-0012 §5, §6; ADR-0034 §1):
 * which `<ms>` folders are the app's, whether each carries the marker `normal-mode.mark`, and
 * whether each holds a finished manual backup, and which of them the leftover cleanup keeps
 * (`keptManualBackupFolders`, ADR-0034 §3, ADR-0048 §2). The leftover cleanup
 * (`leftover-cleanup.ts`) deletes every judged folder outside the kept sets, B8
 * (`previous-backup-deletion.ts`) deletes the folders a new backup replaces (ADR-0034 §2; in safe
 * mode `foldersReplacedInSafeMode`), and the safe mode (`previous-manual-backup.ts`) names the
 * newest of those same folders.
 *
 * A manual backup counts as finished only if a ZIP with its final name has an intact end record
 * (founder decision on PR #172): without `fsync`, a power loss right after B8's rename can cut it
 * short. This module only reads and computes; it never renames, deletes or writes anything.
 */
import { END_RECORDS_MAX_LENGTH, hasIntactEndRecord } from '@nordbrise/home-core';

import { joinPath } from '../database/paths';
import { KEEP_MARKER_FILE, NORMAL_MODE_MARKER_FILE, ZIP_SUFFIX } from './backup-layout';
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
   * could not be read, of every `<ms>` entry whose kind could not be checked (it is skipped), of
   * every unjudged folder (once per folder), and of every `keep.mark` that could not be checked.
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
 * `manualFolder` is no directory. A `<ms>` entry whose own kind cannot be checked is skipped and
 * reported, never followed. Every folder is listed and read before this returns, so a caller
 * deletes nothing on a half-read state.
 *
 * @throws whatever `files` throws while checking the kind of `manualFolder` or listing it or one
 *   of its folders; every other failed read is reported instead (`reportReadError`).
 */
export function judgeManualBackupFolders({
  files,
  manualFolder,
  reportReadError,
  onSkippedEntry,
}: JudgeManualBackupFoldersOptions): ManualBackupFolder[] {
  if (files.kind(manualFolder) !== 'directory') return [];
  return files
    .list(manualFolder)
    .filter(isManualBackupFolderName)
    .map((name) => ({ path: joinPath(manualFolder, name), takenAt: Number(name) }))
    .filter((folder) =>
      isDirectory(files, folder.path, (error) => {
        reportReadError(error);
        onSkippedEntry?.(folder.path, error);
      }),
    )
    .map((folder) => judgeFolder(files, folder, reportReadError));
}

/**
 * The marked, unmarked or unjudged folder at `folder`. Listing it may throw; a failed check of
 * its marker or of a `*.zip` entry makes only this folder unjudged.
 */
function judgeFolder(
  files: ManualBackupFolderFiles,
  folder: ManualBackupFolderPlace,
  reportReadError: (error: unknown) => void,
): ManualBackupFolder {
  const names = files.list(folder.path);
  const hasZip = names.some((name) => name.endsWith(ZIP_SUFFIX));
  const keepMark = hasZip ? checkKeepMark(files, folder.path, reportReadError) : null;
  const place = keepMark === null ? folder : { ...folder, keepMark };
  let checked: CheckedEntries;
  try {
    checked = checkEntries(files, folder.path, names);
  } catch (error) {
    reportReadError(error);
    return { ...place, marking: 'unjudged', hasZip };
  }
  return {
    ...place,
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

/** Whether `path` is a directory; false, and reported, if its kind cannot be checked. */
function isDirectory(
  files: ManualBackupFolderFiles,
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
  files: ManualBackupFolderFiles,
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
 * The rule of today (ADR-0012 §6, ADR-0034 §3), applied to `folders`: the newest intact folder,
 * and every folder whose final-named ZIP is cut short or could not be read and that is newer than
 * it, or every such folder if none is intact. Unfinished folders (no final-named ZIP) are never
 * kept: a `*.partial` is never a usable backup, and keeping it would fill the storage with every
 * aborted attempt (ADR-0012 §5). Returns the kept folders in the order of `folders`.
 *
 * "Newer" is always the larger `<ms>`, the clock at B1 (as in `snapshot-retention.ts`). If the
 * clock ran ahead when an older backup was taken, that one counts as newer; both are intact, so
 * the user keeps one. Folder names are unique `<ms>`, so two folders never tie.
 */
export function keepNewest(
  folders: readonly JudgedManualBackupFolder[],
): JudgedManualBackupFolder[] {
  const newestIntact = folders
    .filter((folder) => folder.state.kind === 'intact')
    .reduce<JudgedManualBackupFolder | null>(
      (newest, folder) => (newest === null || folder.takenAt > newest.takenAt ? folder : newest),
      null,
    );
  return folders.filter((folder) => keptNextTo(folder, newestIntact));
}

/**
 * Whether `keepNewest` keeps `folder`: the newest intact one, and a not-intact one (cut short, or
 * it could not be read) that is newer than it or has no intact one to stand in for it.
 */
function keptNextTo(
  folder: JudgedManualBackupFolder,
  newestIntact: JudgedManualBackupFolder | null,
): boolean {
  if (folder.state.kind === 'unfinished') return false;
  if (newestIntact === null) return true;
  if (folder.state.kind === 'intact') return folder === newestIntact;
  return folder.takenAt > newestIntact.takenAt;
}

/**
 * The kept sets of ADR-0034 §3 and ADR-0048 §2. They never overlap: each folder is in at most one
 * of them. Every list keeps the order of the folders it was computed from.
 */
export interface KeptManualBackupFolders {
  /**
   * `keepNewest` of the unprotected folders judged marked (`normal-mode.mark` is a regular file).
   */
  readonly keepMarked: readonly JudgedManualBackupFolder[];
  /** `keepNewest` of the unprotected folders judged unmarked. */
  readonly keepUnmarked: readonly JudgedManualBackupFolder[];
  /** Every unprotected unjudged folder, finished or not; none takes part in the two sets above. */
  readonly keepUnjudged: readonly UnjudgedManualBackupFolder[];
  /**
   * Every protected folder (`isProtected`), judged or not. None takes part in the other sets, so it
   * never pushes another backup out of them.
   */
  readonly keepProtected: readonly ManualBackupFolder[];
  /** The union of the four sets: every folder the leftover cleanup keeps. */
  readonly kept: readonly ManualBackupFolder[];
}

/**
 * The one place of the keep rule for manual-backup folders (ADR-0034 §3, ADR-0048 §2): every
 * protected folder; of the others, `keepNewest` of the marked folders, `keepNewest` of the unmarked
 * folders and every unjudged folder; and their union.
 * The union always contains `keepNewest` of all folders judged at their real state, the set the
 * cleanup kept before ADR-0034, so the rule can only keep more. An unjudged folder never competes
 * with a judged one, so it can never push the newest folder of either kind out of its set.
 */
export function keptManualBackupFolders(
  folders: readonly ManualBackupFolder[],
): KeptManualBackupFolders {
  const keepProtected = folders.filter(isProtected);
  const unprotected = folders.filter((folder) => !isProtected(folder));
  const judged = unprotected.filter(isJudged);
  const keepMarked = keepNewest(judged.filter((folder) => folder.marking === 'marked'));
  const keepUnmarked = keepNewest(judged.filter((folder) => folder.marking === 'unmarked'));
  const keepUnjudged = unprotected.filter(isUnjudged);
  const keptPaths = new Set(
    [...keepMarked, ...keepUnmarked, ...keepUnjudged, ...keepProtected].map(({ path }) => path),
  );
  const kept = folders.filter((folder) => keptPaths.has(folder.path));
  return { keepMarked, keepUnmarked, keepUnjudged, keepProtected, kept };
}

/**
 * The folders among `folders` that a manual backup in safe mode replaces (ADR-0034 §2), in their
 * order: every folder outside `keepMarked`, `keepUnjudged` and `keepProtected`. B8 deletes these
 * (`previous-backup-deletion.ts`), and the safe-mode confirmation names the newest of them
 * (`previous-manual-backup.ts`, ADR-0034 §4), so the dialog and the deletion follow one rule.
 * Every unjudged folder is in `keepUnjudged`, so only judged folders are ever replaced.
 */
export function foldersReplacedInSafeMode(
  folders: readonly ManualBackupFolder[],
): JudgedManualBackupFolder[] {
  const { keepMarked } = keptManualBackupFolders(folders);
  const keptMarkedPaths = new Set(keepMarked.map((folder) => folder.path));
  return folders
    .filter(isJudged)
    .filter((folder) => !isProtected(folder) && !keptMarkedPaths.has(folder.path));
}

function isJudged(folder: ManualBackupFolder): folder is JudgedManualBackupFolder {
  return folder.marking !== 'unjudged';
}

function isUnjudged(folder: ManualBackupFolder): folder is UnjudgedManualBackupFolder {
  return folder.marking === 'unjudged';
}
