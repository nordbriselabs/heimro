/**
 * Decides which earlier manual backups a new backup may replace, and protects those it must not. It
 * runs after B8's read-back and before the rename: `planProtection` reads and decides, then
 * `writeKeepMarks` puts an empty `keep.mark` into every folder to protect. From then on neither B8 nor
 * the leftover cleanup deletes that folder; only the user does. B8 does not rely on the marks: it
 * deletes only what the plan names as `replaceable` (ADR-0054, addendum point 3). Two reasons protect
 * a folder:
 * - it holds one of the files missing now, or might (ADR-0048 §1–§3);
 * - nothing shows that it was made from the current database (ADR-0054 §2). If the app started empty
 *   although there was earlier data, that backup may be the last copy of it. Only a manual backup
 *   checks this: the safety backup of a restore replaces no manual backup.
 *
 * In doubt a folder is protected: an intact ZIP whose manifest cannot be read, a ZIP whose end
 * cannot be read, an unjudged folder with a `*.zip`. A ZIP cut short is not: the app cannot restore
 * it, so the rules of ADR-0034 go on deciding about it.
 *
 * Nothing here deletes or renames anything. An error thrown here fails the backup before its
 * rename, so no previous backup is deleted either. If one folder caused it, the error is a
 * `FolderNotProtectedError` with the folder's `<ms>`, so the screen can say which backup it is.
 */
import {
  readBackupManifest,
  readBackupManifestAtSchemaVersion,
  readBackupManifestBytes,
  type BackupManifest,
  type ZipByteSource,
} from '@nordbrise/home-core';

import { joinPath, nameOf } from '../database/paths';
import { FILES_PREFIX } from './backup-archive';
import { KEEP_MARKER_FILE } from './backup-layout';
import type { BackupStepFiles } from './backup-service';
import { EntryTypeRefusedError } from './entry-errors';
import { createFileHandleByteSource } from './file-handle-byte-source';
import {
  isProtected,
  judgeManualBackupFolders,
  mayHoldBackup,
  needsConfirmation,
  type ManualBackupFolder,
} from './manual-backup-folders';
import {
  replacedFolders,
  type PreviousBackupDeletionMode,
  type ReplaceableFolder,
} from './previous-backup-deletion';

/** The database a manual backup is made from (ADR-0054), and the mode it is open in. */
export interface BackupOrigin {
  readonly mode: PreviousBackupDeletionMode;
  /**
   * The name of its origin marker (`originMarkerFile`), or null if its `device_id` or the number of
   * its last restore is unknown.
   */
  readonly markerFile: string | null;
}

/** What `planProtection` needs. */
export interface ProtectionOptions {
  readonly files: Pick<BackupStepFiles, 'kind' | 'list' | 'readEnd' | 'openForReading'>;
  /** The path of `backups/manual/`. */
  readonly manualFolder: string;
  /** The folder the new backup is written into; it is never judged. */
  readonly newFolder: string;
  /** The stored file paths the new backup misses (B4). If empty, no manifest is read. */
  readonly missingFiles: readonly string[];
  /**
   * Where the new backup comes from. Without it no folder is protected for its origin, and none is
   * replaceable.
   */
  readonly origin?: BackupOrigin | undefined;
  /** Receives every failed read the plan goes on after. For logs only. */
  readonly reportError: (error: unknown) => void;
}

/** Which folders have a `keep.mark`, which get one, and which B8 may delete. */
export interface ProtectionPlan {
  /** The paths of the folders that are protected already. */
  readonly alreadyProtected: readonly string[];
  /** The paths of the folders that need a `keep.mark` before the new ZIP gets its final name. */
  readonly toProtect: readonly string[];
  /**
   * The paths of the folders, from both lists, that may hold a backup of other data: nothing shows
   * that they were made from the current database (ADR-0054 §2). Empty without an `origin`.
   */
  readonly fromOtherData: readonly string[];
  /**
   * All that B8 may delete (ADR-0054, addendum point 3): the folders the mode replaces
   * (`replacedFolders`). One that may hold a backup or cannot be judged is here only if it is
   * confirmed. Empty without an `origin`.
   */
  readonly replaceable: readonly ReplaceableFolder[];
}

/** Whether a `keep.mark` is there could not be checked, or it was not there after writing it. */
export class KeepMarkNotConfirmedError extends Error {
  override readonly name = 'KeepMarkNotConfirmedError';
  readonly code = 'keepMarkNotConfirmed';

  constructor() {
    super('a keep.mark could not be confirmed');
  }
}

/** One manual-backup folder could not be judged or protected; `cause` is the error behind it. */
export class FolderNotProtectedError extends Error {
  override readonly name = 'FolderNotProtectedError';
  readonly code = 'folderNotProtected';

  constructor(
    /** The `<ms>` of the folder. */
    readonly takenAt: number,
    options: { readonly cause: unknown },
  ) {
    super('a manual backup could not be protected', options);
  }
}

/** Runs `action` on `folder`; what it throws becomes the cause of a `FolderNotProtectedError`. */
function forFolder<T>(folder: string, action: () => T): T {
  try {
    return action();
  } catch (cause) {
    throw new FolderNotProtectedError(Number(nameOf(folder)), { cause });
  }
}

/**
 * Decides which folders in `manualFolder` to protect (the table of ADR-0048 §1, and ADR-0054 §2) and
 * which ones B8 may delete (ADR-0054, addendum point 3). It only reads.
 *
 * @throws whatever checking or listing `manualFolder`, or listing `newFolder`, throws.
 * @throws {FolderNotProtectedError} if another folder cannot be listed; if the kind of a `<ms>`
 *   entry cannot be checked, since it may hide a real backup (a link or special entry there is
 *   foreign and is skipped); or, with a `KeepMarkNotConfirmedError` as cause, if a folder that may
 *   need protection has a `keep.mark` that cannot be checked.
 */
export async function planProtection(options: ProtectionOptions): Promise<ProtectionPlan> {
  const { files, manualFolder, newFolder, reportError } = options;
  const uncheckable: FolderNotProtectedError[] = [];
  const folders = judgeManualBackupFolders({
    files: {
      kind: (path) => files.kind(path),
      readEnd: (path, maxLength) => files.readEnd(path, maxLength),
      list: (path) =>
        path === manualFolder || path === newFolder
          ? files.list(path)
          : forFolder(path, () => files.list(path)),
    },
    manualFolder,
    reportReadError: reportError,
    onSkippedEntry: (path, cause) => {
      if (path === newFolder || cause instanceof EntryTypeRefusedError) return;
      uncheckable.push(new FolderNotProtectedError(Number(nameOf(path)), { cause }));
    },
  }).filter((folder) => folder.path !== newFolder);
  if (uncheckable.length > 0) throw uncheckable[0];

  const missingEntries = new Set(options.missingFiles.map((path) => `${FILES_PREFIX}${path}`));
  const alreadyProtected: string[] = [];
  const toProtect: string[] = [];
  const fromOtherData: string[] = [];
  const confirmed = new Set<string>();
  for (const folder of folders) {
    const isCurrent = needsConfirmation(folder) && hasCurrentOrigin(folder, options);
    // Without an `origin` nothing is protected for this reason (`ProtectionOptions`).
    const isFromOtherData = options.origin !== undefined && mayHoldBackup(folder) && !isCurrent;
    if (isFromOtherData) fromOtherData.push(folder.path);
    if (folder.keepMark === 'present') alreadyProtected.push(folder.path);
    else if (isFromOtherData || (await mayHoldOneOf(folder, missingEntries, options))) {
      if (isProtected(folder)) {
        const cause = new KeepMarkNotConfirmedError();
        throw new FolderNotProtectedError(folder.takenAt, { cause });
      }
      toProtect.push(folder.path);
    } else if (isCurrent && hasNoKeepMark(folder, options)) confirmed.add(folder.path);
  }
  const replaceable = replaceableFolders(folders, { toProtect, confirmed }, options);
  return { alreadyProtected, toProtect, fromOtherData, replaceable };
}

/** The folders the mode of `origin` replaces, without those that need a confirmation and have none. */
function replaceableFolders(
  folders: readonly ManualBackupFolder[],
  { toProtect, confirmed }: { toProtect: readonly string[]; confirmed: ReadonlySet<string> },
  { origin }: ProtectionOptions,
): readonly ReplaceableFolder[] {
  if (origin === undefined) return [];
  // With the marks still to write, so such a folder pushes no other one out of a kept set.
  const marked = folders.map((folder): ManualBackupFolder =>
    toProtect.includes(folder.path) ? { ...folder, keepMark: 'present' } : folder,
  );
  return replacedFolders(marked, origin.mode)
    .filter((folder) => !needsConfirmation(folder) || confirmed.has(folder.path))
    .map(({ path }) => ({ path, confirmed: confirmed.has(path) }));
}

/**
 * Writes the `keep.mark` of every folder to protect and confirms each one. Returns the paths of all
 * protected folders. A mark written before a failure stays: its reason holds all the same.
 *
 * @throws {FolderNotProtectedError} for the first folder that fails. Its cause is what
 *   `createEmptyFile` or `kind` threw, full storage included, or a `KeepMarkNotConfirmedError` if
 *   its `keep.mark` is no regular file after it was written.
 */
export function writeKeepMarks(
  files: Pick<BackupStepFiles, 'kind' | 'createEmptyFile'>,
  { alreadyProtected, toProtect }: Pick<ProtectionPlan, 'alreadyProtected' | 'toProtect'>,
): readonly string[] {
  for (const folder of toProtect) {
    forFolder(folder, () => {
      const mark = joinPath(folder, KEEP_MARKER_FILE);
      files.createEmptyFile(mark);
      if (files.kind(mark) !== 'file') throw new KeepMarkNotConfirmedError();
    });
  }
  return [...alreadyProtected, ...toProtect];
}

/**
 * Whether the origin marker of `folder` shows that it was made from the current database (ADR-0054
 * §2). False if it lacks that marker, as every backup of an older app version does, if the marker
 * cannot be checked (reported), or if the origin of the current database is unknown. A backup from
 * before a restore has the marker of another number, or of none (addendum, point 1).
 */
function hasCurrentOrigin(
  folder: ManualBackupFolder,
  { files, origin, reportError }: ProtectionOptions,
): boolean {
  if (origin === undefined || origin.markerFile === null) return false;
  try {
    return files.kind(joinPath(folder.path, origin.markerFile)) === 'file';
  } catch (error) {
    reportError(error);
    return false;
  }
}

/**
 * Whether `folder` surely has no `keep.mark`. The judgement checks for one only next to a `*.zip`, so
 * for a folder without one this looks itself; a check that fails is reported and gives false.
 */
function hasNoKeepMark(
  folder: ManualBackupFolder,
  { files, reportError }: ProtectionOptions,
): boolean {
  if (isProtected(folder)) return false;
  if (mayHoldBackup(folder)) return true;
  try {
    return files.kind(joinPath(folder.path, KEEP_MARKER_FILE)) === 'missing';
  } catch (error) {
    reportError(error);
    return false;
  }
}

/** Whether `folder` holds one of `missingEntries`, or a backup nobody can rule that out for. */
async function mayHoldOneOf(
  folder: ManualBackupFolder,
  missingEntries: ReadonlySet<string>,
  options: ProtectionOptions,
): Promise<boolean> {
  if (missingEntries.size === 0) return false;
  if (folder.marking === 'unjudged') return folder.hasZip;
  switch (folder.state.kind) {
    case 'unreadable':
      return true;
    case 'not-intact':
    case 'unfinished':
      return false;
    case 'intact': {
      const manifest = await manifestOf(folder.state.zipPath, options);
      if (manifest === null) return true;
      // By the files the backup has, not by its `missing_files`: a later file is in neither list.
      return manifest.entries.some(({ path }) => missingEntries.has(path));
    }
  }
}

/** The manifest of the ZIP at `zipPath`, or null if it cannot be read; a throw is reported. */
async function manifestOf(
  zipPath: string,
  { files, reportError }: ProtectionOptions,
): Promise<BackupManifest | null> {
  try {
    const file = files.openForReading(zipPath);
    try {
      return await readManifest(createFileHandleByteSource(file));
    } finally {
      file.close();
    }
  } catch (error) {
    reportError(error);
    return null;
  }
}

/**
 * The manifest in `source`, or null if it is invalid or in an unknown format. One with a schema
 * newer than the app (safe mode) is read again at its own schema version: the list of files does not
 * depend on it.
 */
async function readManifest(source: ZipByteSource): Promise<BackupManifest | null> {
  const bytes = await readBackupManifestBytes(source);
  if (!bytes.ok) return null;
  const fileSize = source.size;
  const verdict = readBackupManifest(bytes.value, { fileSize });
  if (verdict.ok) return verdict.value.manifest;
  // A newer format version may name no schema version at all.
  if (verdict.error.code !== 'backup-newer' || verdict.error.schemaVersion === null) return null;
  const { schemaVersion } = verdict.error;
  const newer = readBackupManifestAtSchemaVersion(bytes.value, { fileSize, schemaVersion });
  return newer.ok ? newer.value : null;
}
