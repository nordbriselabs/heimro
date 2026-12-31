/**
 * Decides which earlier manual backups a new backup may replace, and protects those it must not. It
 * runs after B8's read-back and before the rename: `planProtection` reads and decides, then
 * `writeKeepMarks` puts an empty `keep.mark` into every folder to protect. From then on neither B8 nor
 * the leftover cleanup deletes that folder; only the user does. B8 does not rely on the marks: it
 * deletes only what the plan names as `replaceable` (ADR-0054, addendum point 3). Two reasons protect
 * a folder:
 * - it holds one of the files missing now, or might (ADR-0048 §1–§3);
 * - nothing shows that it was made from the current database (ADR-0054 §2). If the app started empty
 *   although there was earlier data, that backup may be the last copy of it. The same holds if nothing
 *   shows that the database was fully synced then: a power loss may have taken entries out of it that
 *   only that backup holds (addendum of #438). Only a manual backup checks this: the safety backup of a
 *   restore replaces no manual backup.
 *
 * In doubt a folder is protected: an intact ZIP whose manifest cannot be read, a ZIP whose end
 * cannot be read, an unjudged folder with a `*.zip`. A ZIP cut short is not: the app cannot restore
 * it, so the rules of ADR-0034 go on deciding about it.
 *
 * A restore that makes no safety backup knows no missing files. Before its marker it protects every folder
 * that may hold a backup, without reading a manifest (folder fallback, ADR-0048 §1;
 * `protectWithoutSafetyBackup`).
 *
 * Nothing here deletes or renames anything. A folder that cannot be judged or protected fails neither
 * the backup nor the restore (ADR-0054, addendum point 4): it is never `replaceable`, so B8 leaves it,
 * and its `<ms>` is in `notProtected`, so the screen can say which backup it is.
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
   * The name of the only marker that shows that an earlier backup came from it and that it was fully
   * synced then (`originMarkerFile` with `synced`). Null if its `device_id` or the number of its last
   * restore is unknown.
   */
  readonly markerFile: string | null;
}

/** What `planProtection` needs. */
export interface ProtectionOptions {
  readonly files: Pick<BackupStepFiles, 'kind' | 'list' | 'readEnd' | 'openForReading'>;
  /** The path of `backups/manual/`. */
  readonly manualFolder: string;
  /** The folder the new backup is written into; it is never judged. Null without a new backup. */
  readonly newFolder: string | null;
  /**
   * The stored file paths the new backup misses (B4). If empty, no manifest is read. `unknown` if a
   * restore makes no safety backup (folder fallback, ADR-0048 §1): then every folder that may hold a
   * backup is protected, and no manifest is read either.
   */
  readonly missingFiles: readonly string[] | 'unknown';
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
   * that they were made from the current database while that was fully synced (ADR-0054 §2, addendum of
   * #438). Empty without an `origin`.
   */
  readonly fromOtherData: readonly string[];
  /**
   * All that B8 may delete (ADR-0054, addendum point 3): the folders the mode replaces
   * (`replacedFolders`). One that may hold a backup or cannot be judged is here only if it is
   * confirmed. Empty without an `origin`.
   */
  readonly replaceable: readonly ReplaceableFolder[];
  /**
   * The `<ms>` of each folder the plan could not judge or check for a `keep.mark`: a `<ms>` entry whose
   * kind or list cannot be read, a `keep.mark` that cannot be checked, or, in a folder without a
   * `*.zip`, an origin marker that cannot be read. None is in `alreadyProtected`, `toProtect` or
   * `replaceable`.
   */
  readonly notProtected: readonly number[];
}

/** A `keep.mark` was not there after writing it. */
export class KeepMarkNotConfirmedError extends Error {
  override readonly name = 'KeepMarkNotConfirmedError';
  readonly code = 'keepMarkNotConfirmed';

  constructor() {
    super('a keep.mark could not be confirmed');
  }
}

/**
 * Decides which folders in `manualFolder` to protect (the table of ADR-0048 §1, and ADR-0054 §2) and
 * which ones B8 may delete (ADR-0054, addendum point 3). It only reads. One folder that cannot be
 * judged goes into `notProtected` and stops nothing (addendum point 4); a link or special entry under a
 * `<ms>` name is foreign and is skipped.
 *
 * @throws whatever checking or listing `manualFolder` throws: then no folder may go.
 */
export async function planProtection(options: ProtectionOptions): Promise<ProtectionPlan> {
  const { files, manualFolder, newFolder, reportError } = options;
  const notProtected: number[] = [];
  const folders = judgeManualBackupFolders({
    files,
    manualFolder,
    reportReadError: reportError,
    onSkippedEntry: (path, error) => {
      if (path === newFolder || error instanceof EntryTypeRefusedError) return;
      notProtected.push(Number(nameOf(path)));
    },
  }).filter((folder) => folder.path !== newFolder);

  const missingEntries = missingEntriesOf(options.missingFiles);
  const alreadyProtected: string[] = [];
  const toProtect: string[] = [];
  const fromOtherData: string[] = [];
  const confirmed = new Set<string>();
  for (const folder of folders) {
    const origin = needsConfirmation(folder) ? originOf(folder, options) : 'other';
    const isCurrent = origin === 'current';
    // Without an `origin` nothing is protected for this reason (`ProtectionOptions`).
    const isFromOtherData = options.origin !== undefined && mayHoldBackup(folder) && !isCurrent;
    if (isFromOtherData) fromOtherData.push(folder.path);
    if (folder.keepMark === 'present') alreadyProtected.push(folder.path);
    // Reported by the judgement. It counts as protected, so it is not `replaceable` either.
    else if (folder.keepMark === 'unchecked') notProtected.push(folder.takenAt);
    else if (isFromOtherData || (await mayHoldOneOf(folder, missingEntries, options))) {
      toProtect.push(folder.path);
    } else if (origin !== 'other') {
      const keepMark = keepMarkIn(folder, options);
      if (keepMark === 'missing' && isCurrent) confirmed.add(folder.path);
      // Only a failed check keeps it, so it is named like a folder whose judgement found the same.
      else if (keepMark !== 'present') notProtected.push(folder.takenAt);
    }
  }
  const replaceable = replaceableFolders(folders, { toProtect, confirmed }, options);
  return { alreadyProtected, toProtect, fromOtherData, replaceable, notProtected };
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
    .map((folder) => ({
      path: folder.path,
      confirmed: confirmed.has(folder.path),
      mayHoldBackup: mayHoldBackup(folder),
    }));
}

/** Which folders got their `keep.mark`. */
export interface WrittenKeepMarks {
  /** The paths of the folders whose `keep.mark` is confirmed. */
  readonly marked: readonly string[];
  /** The `<ms>` of the folders without a confirmed one. */
  readonly notProtected: readonly number[];
}

/**
 * Writes the `keep.mark` of every folder in `toProtect` and confirms each one. Never throws: what
 * `createEmptyFile` or `kind` throws, full storage included, and a `keep.mark` that is no regular file
 * after it was written (`KeepMarkNotConfirmedError`) go to `reportError`, and the other folders still
 * get theirs. The folder itself stays, since it is not `replaceable` (ADR-0054, addendum point 4).
 */
export function writeKeepMarks(
  files: Pick<BackupStepFiles, 'kind' | 'createEmptyFile'>,
  toProtect: readonly string[],
  reportError: (error: unknown) => void,
): WrittenKeepMarks {
  const marked: string[] = [];
  const notProtected: number[] = [];
  for (const folder of toProtect) {
    try {
      const mark = joinPath(folder, KEEP_MARKER_FILE);
      files.createEmptyFile(mark);
      if (files.kind(mark) !== 'file') throw new KeepMarkNotConfirmedError();
      marked.push(folder);
    } catch (error) {
      reportError(error);
      notProtected.push(Number(nameOf(folder)));
    }
  }
  return { marked, notProtected };
}

/**
 * What the origin marker of `folder` shows. `current`: it was made from the current database (ADR-0054
 * §2) and that database was fully synced then (addendum of #438). `other`: it lacks that marker, as
 * every backup of an older app version does, a link or special entry the app never wrote is in its
 * place (reported), or the origin of the current database is unknown. A backup from before a restore
 * has the marker of another number, or of none (addendum, point 1); one whose sync failed has the
 * marker without `-synced`. `unchecked`: the marker could not be read (reported).
 */
function originOf(
  folder: ManualBackupFolder,
  { files, origin, reportError }: ProtectionOptions,
): 'current' | 'other' | 'unchecked' {
  if (origin === undefined || origin.markerFile === null) return 'other';
  try {
    return files.kind(joinPath(folder.path, origin.markerFile)) === 'file' ? 'current' : 'other';
  } catch (error) {
    reportError(error);
    return error instanceof EntryTypeRefusedError ? 'other' : 'unchecked';
  }
}

/**
 * What sits at `keep.mark` in `folder`, in which the judgement found none. The judgement checks for one
 * only next to a `*.zip`, so for a folder without one this looks itself; a check that fails is reported
 * and gives `unchecked`.
 */
function keepMarkIn(
  folder: ManualBackupFolder,
  { files, reportError }: ProtectionOptions,
): 'missing' | 'present' | 'unchecked' {
  if (mayHoldBackup(folder)) return 'missing';
  try {
    return files.kind(joinPath(folder.path, KEEP_MARKER_FILE)) === 'missing'
      ? 'missing'
      : 'present';
  } catch (error) {
    reportError(error);
    return error instanceof EntryTypeRefusedError ? 'present' : 'unchecked';
  }
}

/** What reading the manifest of an earlier backup needs. */
interface ManifestReadOptions {
  readonly files: Pick<BackupStepFiles, 'openForReading'>;
  readonly reportError: (error: unknown) => void;
}

/**
 * Whether `folder` holds one of `missingFiles`, by the same table as the plan (ADR-0048 §1). For the
 * backup screen, which says why a protected backup stays and warns before the delete of any one
 * (`kept-manual-backups.ts`). It only reads.
 */
export function mayHoldMissingFile(
  folder: ManualBackupFolder,
  missingFiles: ProtectionOptions['missingFiles'],
  options: ManifestReadOptions,
): Promise<boolean> {
  return mayHoldOneOf(folder, missingEntriesOf(missingFiles), options);
}

/** The names of `missingFiles` inside a backup. */
function missingEntriesOf(
  missingFiles: ProtectionOptions['missingFiles'],
): ReadonlySet<string> | 'unknown' {
  if (missingFiles === 'unknown') return missingFiles;
  return new Set(missingFiles.map((path) => `${FILES_PREFIX}${path}`));
}

/**
 * Whether `folder` holds one of `missingEntries`, or a backup nobody can rule that out for: any backup
 * if the missing files are unknown.
 */
async function mayHoldOneOf(
  folder: ManualBackupFolder,
  missingEntries: ReadonlySet<string> | 'unknown',
  options: ManifestReadOptions,
): Promise<boolean> {
  if (missingEntries === 'unknown') return mayHoldBackup(folder);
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
  { files, reportError }: ManifestReadOptions,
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
 * newer than the app (safe mode) is read again at its own schema version: neither the list of files nor
 * the time depends on it.
 */
export async function readManifest(source: ZipByteSource): Promise<BackupManifest | null> {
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
