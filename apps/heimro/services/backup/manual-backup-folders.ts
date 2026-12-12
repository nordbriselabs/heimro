/**
 * The one place that judges the folders in `backups/manual/` (ADR-0012 §5, §6): which `<ms>`
 * folders are the app's, and whether each holds a finished manual backup. The leftover cleanup
 * (`leftover-cleanup.ts`) decides from this what to delete, and the safe mode
 * (`previous-manual-backup.ts`) which backup a new one would replace.
 *
 * A manual backup counts as finished only if a ZIP with its final name has an intact end record
 * (founder decision on PR #172): without `fsync`, a power loss right after B8's rename can cut it
 * short. This module only reads; it never renames, deletes or writes anything.
 */
import { END_RECORDS_MAX_LENGTH, hasIntactEndRecord } from '@nordbrise/home-core';

import { joinPath } from '../database/paths';
import { ZIP_SUFFIX } from './backup-layout';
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

/** A `<ms>` folder in `backups/manual/` with its state. */
export interface ManualBackupFolder {
  readonly path: string;
  /** The `<ms>` of the folder name: the clock at B1. */
  readonly takenAt: number;
  readonly state: ManualBackupFolderState;
}

/** What `judgeManualBackupFolders` needs. */
export interface JudgeManualBackupFoldersOptions {
  readonly files: ManualBackupFolderFiles;
  /** The path of `backups/manual/`. */
  readonly manualFolder: string;
  /** Receives the error of every ZIP whose end could not be read; the judgement goes on. */
  readonly reportReadError: (error: unknown) => void;
}

/**
 * Every directory in `manualFolder` with a `<ms>` name, judged, in listing order. Nothing if
 * `manualFolder` is no directory. Every folder is listed and read before this returns, so a
 * caller deletes nothing on a half-read state.
 *
 * @throws whatever `files` throws while listing or checking an entry's kind; only failed reads
 *   of a ZIP's end are reported instead.
 */
export function judgeManualBackupFolders({
  files,
  manualFolder,
  reportReadError,
}: JudgeManualBackupFoldersOptions): ManualBackupFolder[] {
  if (files.kind(manualFolder) !== 'directory') return [];
  return files
    .list(manualFolder)
    .filter(isManualBackupFolderName)
    .map((name) => ({ path: joinPath(manualFolder, name), takenAt: Number(name) }))
    .filter((folder) => files.kind(folder.path) === 'directory')
    .map((folder) => ({ ...folder, state: folderState(files, folder.path, reportReadError) }));
}

/** Intact at the first final-named ZIP that ends intact; the later ones are not read. */
function folderState(
  files: ManualBackupFolderFiles,
  folder: string,
  reportReadError: (error: unknown) => void,
): ManualBackupFolderState {
  const zips = files
    .list(folder)
    .filter((name) => name.endsWith(ZIP_SUFFIX))
    .map((name) => joinPath(folder, name))
    .filter((path) => files.kind(path) === 'file');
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
