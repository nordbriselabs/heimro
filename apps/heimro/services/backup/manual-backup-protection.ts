/**
 * Protects the manual backups that hold files missing now (ADR-0048 §1–§3). A backup that misses
 * files runs it after B8's read-back and before the rename: `planProtection` reads and decides,
 * then `writeKeepMarks` puts an empty `keep.mark` into every folder that holds one of the missing
 * files, or might. From then on neither B8 nor the leftover cleanup deletes that folder; only the
 * user does.
 *
 * In doubt a folder is protected: an intact ZIP whose manifest cannot be read, a ZIP whose end
 * cannot be read, an unjudged folder with a `*.zip`. A ZIP cut short is not: the app cannot restore
 * it, so the rules of ADR-0034 go on deciding about it.
 *
 * Nothing here deletes or renames anything. An error thrown here fails the backup before its
 * rename, so no previous backup is deleted either.
 */
import {
  readBackupManifest,
  readBackupManifestAtSchemaVersion,
  readBackupManifestBytes,
  type BackupManifest,
  type ZipByteSource,
} from '@nordbrise/home-core';

import { joinPath } from '../database/paths';
import { FILES_PREFIX } from './backup-archive';
import { KEEP_MARKER_FILE } from './backup-layout';
import type { BackupStepFiles } from './backup-service';
import { EntryTypeRefusedError } from './entry-errors';
import { createFileHandleByteSource } from './file-handle-byte-source';
import {
  isProtected,
  judgeManualBackupFolders,
  type ManualBackupFolder,
} from './manual-backup-folders';

/** What `planProtection` needs. */
export interface ProtectionOptions {
  readonly files: Pick<BackupStepFiles, 'kind' | 'list' | 'readEnd' | 'openForReading'>;
  /** The path of `backups/manual/`. */
  readonly manualFolder: string;
  /** The folder the new backup is written into; it is never judged. */
  readonly newFolder: string;
  /** The stored file paths the new backup misses (B4); not empty. */
  readonly missingFiles: readonly string[];
  /** Receives every failed read the plan goes on after. For logs only. */
  readonly reportError: (error: unknown) => void;
}

/** Which folders have a `keep.mark`, and which get one. */
export interface ProtectionPlan {
  /** The paths of the folders that are protected already. */
  readonly alreadyProtected: readonly string[];
  /** The paths of the folders that need a `keep.mark` before the new ZIP gets its final name. */
  readonly toProtect: readonly string[];
}

/** Whether a `keep.mark` is there could not be checked, or it was not there after writing it. */
export class KeepMarkNotConfirmedError extends Error {
  override readonly name = 'KeepMarkNotConfirmedError';
  readonly code = 'keepMarkNotConfirmed';

  constructor() {
    super('a keep.mark could not be confirmed');
  }
}

/**
 * Decides which folders in `manualFolder` to protect (the table of ADR-0048 §1). It only reads.
 *
 * @throws whatever the judgement throws (`judgeManualBackupFolders`).
 * @throws the error of a `<ms>` entry whose kind could not be checked: it may hide a real backup.
 *   A link or special entry there is foreign and is skipped.
 * @throws {KeepMarkNotConfirmedError} if a folder that may need protection has a `keep.mark` that
 *   cannot be checked.
 */
export async function planProtection(options: ProtectionOptions): Promise<ProtectionPlan> {
  const { files, newFolder, reportError } = options;
  const uncheckable: unknown[] = [];
  const folders = judgeManualBackupFolders({
    files,
    manualFolder: options.manualFolder,
    reportReadError: reportError,
    onSkippedEntry: (path, error) => {
      if (path !== newFolder && !(error instanceof EntryTypeRefusedError)) uncheckable.push(error);
    },
  }).filter((folder) => folder.path !== newFolder);
  if (uncheckable.length > 0) throw uncheckable[0];

  const missingEntries = new Set(options.missingFiles.map((path) => `${FILES_PREFIX}${path}`));
  const alreadyProtected: string[] = [];
  const toProtect: string[] = [];
  for (const folder of folders) {
    if (folder.keepMark === 'present') alreadyProtected.push(folder.path);
    else if (await mayHoldOneOf(folder, missingEntries, options)) {
      if (isProtected(folder)) throw new KeepMarkNotConfirmedError();
      toProtect.push(folder.path);
    }
  }
  return { alreadyProtected, toProtect };
}

/**
 * Writes the `keep.mark` of every folder to protect and confirms each one. Returns the paths of all
 * protected folders. A mark written before a failure stays: the files are missing all the same.
 *
 * @throws whatever `createEmptyFile` or `kind` throws, full storage included.
 * @throws {KeepMarkNotConfirmedError} if a `keep.mark` is no regular file after it was written.
 */
export function writeKeepMarks(
  files: Pick<BackupStepFiles, 'kind' | 'createEmptyFile'>,
  { alreadyProtected, toProtect }: ProtectionPlan,
): readonly string[] {
  for (const folder of toProtect) {
    const mark = joinPath(folder, KEEP_MARKER_FILE);
    files.createEmptyFile(mark);
    if (files.kind(mark) !== 'file') throw new KeepMarkNotConfirmedError();
  }
  return [...alreadyProtected, ...toProtect];
}

/** Whether `folder` holds one of `missingEntries`, or a backup nobody can rule that out for. */
async function mayHoldOneOf(
  folder: ManualBackupFolder,
  missingEntries: ReadonlySet<string>,
  options: ProtectionOptions,
): Promise<boolean> {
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
