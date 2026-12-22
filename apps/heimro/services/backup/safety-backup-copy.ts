/**
 * The one-time copy of a safety backup for sharing (ADR-0044, "A shared URI never delivers other
 * data later"). `safety.zip` and `pending.zip` always have the same path, so an app that once got
 * one of them could read every later one. They are therefore never shared themselves: each share
 * gets a new copy in `<cache>/shared-backup/<random 128-bit name>/`.
 *
 * `copySafetyBackup` runs under the data lock, taken directly and not through `runDataOperation`:
 * that one does not start while a restore marker exists, when `pending.zip` may be the only copy of
 * the old data, and without a marker its cleanup deletes `pending.zip`. Its steps:
 * 1. delete the previous copy;
 * 2. check the space: the size of the backup plus the 200 MB reserve (ADR-0012 §7);
 * 3. copy to `<name>.zip.partial` and hash what was read;
 * 4. read the copy back; its size and SHA-256 must equal the source's;
 * 5. rename it to `<name>.zip`, so the final name always means a verified copy.
 *
 * It stops at the next chunk once the user left the screen. On a stop or a failure nothing of the
 * copy stays. The backup itself is only read. Errors hold codes only, never a path or a `cause`.
 */
import {
  END_RECORDS_MAX_LENGTH,
  hasIntactEndRecord,
  STORAGE_RESERVE_BYTES,
} from '@nordbrise/home-core';

import { joinPath } from '../database/paths';
import {
  BACKUPS_FOLDER,
  PARTIAL_SUFFIX,
  PENDING_ZIP,
  SAFETY_BACKUPS_FOLDER,
  SAFETY_ZIP,
  ZIP_SUFFIX,
} from './backup-layout';
import { nameOfError, type CancelSignal, type ReportBackup } from './backup-service';
import {
  cacheCopyKind,
  isCacheCopyZipPath,
  randomFolderName,
  removeCacheCopies,
  type CacheCopyFiles,
} from './cache-copies';
import type { DataLock } from './data-lock';
import { readFileChunks } from './file-digest';
import type { LeftoverFiles } from './leftover-cleanup';
import { confirmNamedEntry } from './named-entry';
import type { CreateSha256 } from './sha256';
import { checkedFreeStorage } from './snapshot-files';
import type { ReadableFile, SupportDataFiles } from './support-data';

/**
 * Every base name the copy was ever written under, one per UI text `backup.safety.fileName` and
 * `backup.safety.pendingFileName` of any locale and app version. Append-only, like
 * `SUPPORT_FILE_BASE_NAMES`: a removed name would leave its copies, unencrypted full backups, in the
 * cache.
 */
export const SHARED_BACKUP_BASE_NAMES: readonly string[] = Object.freeze([
  'Heimro-Sicherheits-Backup',
  'Heimro-Sicherheits-Backup-unterbrochene-Wiederherstellung',
]);

/** `<cache>/shared-backup/`: the one folder of the copies. */
const SHARED_BACKUPS = cacheCopyKind('shared-backup', SHARED_BACKUP_BASE_NAMES);

/**
 * The safety backups: `safety` of the last completed restore, `pending` of one that has not ended.
 * The newer one first.
 */
export type SafetyBackupKind = 'pending' | 'safety';

const ZIP_NAMES: Readonly<Record<SafetyBackupKind, string>> = {
  pending: PENDING_ZIP,
  safety: SAFETY_ZIP,
};
const KINDS: readonly SafetyBackupKind[] = ['pending', 'safety'];

/** The file access of the copy; the support data adapter fits. */
export interface SafetyBackupCopyFiles
  extends
    CacheCopyFiles,
    Pick<
      SupportDataFiles,
      'createDirectory' | 'availableDiskSpace' | 'openForReading' | 'createNew' | 'rename'
    > {}

/** What `copySafetyBackup` needs. */
export interface CopySafetyBackupOptions {
  /** The app's document directory, a plain absolute path without trailing `/`. */
  readonly documentDirectory: string;
  readonly files: SafetyBackupCopyFiles;
  /** The app-wide data lock. */
  readonly lock: DataLock;
  readonly kind: SafetyBackupKind;
  /** Aborted when the user leaves the screen. */
  readonly signal: CancelSignal;
  /** Fills the array with cryptographically random bytes in place. */
  readonly randomValues: (array: Uint8Array) => void;
  readonly createSha256: CreateSha256;
  /** The file name without `.zip`, from i18n; one of `SHARED_BACKUP_BASE_NAMES`. */
  readonly fileBaseName: string;
  /** Receives the name of the error behind `copy-failed`, for dev logs. */
  readonly report: ReportBackup;
}

/** Why there is no copy, discriminated by `code`. */
export type SafetyBackupCopyFailure =
  /** The app offers "Speicher verwalten" only, never to delete a backup (ADR-0044). */
  | {
      readonly code: 'insufficient-storage';
      readonly bytesNeeded: number;
      readonly bytesAvailable: number;
    }
  /** The backup could not be read, or the copy could not be written or differs from it. */
  | { readonly code: 'copy-failed' };

/** The only error `copySafetyBackup` rejects with. Holds no path and no `cause`. */
export class SafetyBackupCopyError extends Error {
  override readonly name = 'SafetyBackupCopyError';

  constructor(readonly detail: SafetyBackupCopyFailure) {
    super(detail.code);
  }
}

/** `<cache>/shared-backup` holds, or is, something the app never wrote; it was left as it is. */
export class SharedBackupFolderUnexpectedError extends Error {
  override readonly name = 'SharedBackupFolderUnexpectedError';
  readonly code = 'sharedBackupFolderUnexpected';

  constructor(readonly reason: 'not-a-folder' | 'unknown-entry') {
    super(`the folder of the shared backups is unexpected: ${reason}`);
  }
}

/** The user left the screen. Internal: `copySafetyBackup` then resolves with null. */
class CopyAbortedError extends Error {
  override readonly name = 'CopyAbortedError';
}

/** The copy differs from its source. Internal: mapped to `copy-failed`. */
class CopyDiffersError extends Error {
  override readonly name = 'CopyDiffersError';
}

/** Neither the copy nor deleting it touches what a write changes. */
const LETS_WRITES_THROUGH = { blocksWrites: false } as const;

const LOOKUP_REPORT = Object.freeze({ code: 'error', step: 'safety-backup-lookup' });
const COPY_REPORT = Object.freeze({ code: 'copy-failed', step: 'safety-backup-copy' });

/** Whether `path` names a finished copy, `<cache>/shared-backup/<32 hex>/<known name>.zip`. */
export function isSharedBackupZipPath(cacheDirectory: string, path: string): boolean {
  return isCacheCopyZipPath(SHARED_BACKUPS, cacheDirectory, path);
}

/**
 * The safety backups on the device whose end record is intact, `pending` first. Never throws: one
 * that cannot be read is reported and left out.
 */
export function findSafetyBackups(
  files: Pick<LeftoverFiles, 'documentDirectory' | 'kind' | 'readEnd'>,
  report: ReportBackup,
): readonly SafetyBackupKind[] {
  const backups = joinPath(files.documentDirectory, BACKUPS_FOLDER);
  const isIntact = (kind: SafetyBackupKind): boolean => {
    const zipPath = safetyZipPath(files.documentDirectory, kind);
    try {
      if (files.kind(backups) !== 'directory') return false;
      if (files.kind(joinPath(backups, SAFETY_BACKUPS_FOLDER)) !== 'directory') return false;
      if (files.kind(zipPath) !== 'file') return false;
      const { size, tail } = files.readEnd(zipPath, END_RECORDS_MAX_LENGTH);
      return hasIntactEndRecord(tail, size);
    } catch (error) {
      report({ name: nameOfError(error), ...LOOKUP_REPORT });
      return false;
    }
  };
  return KINDS.filter(isIntact);
}

/**
 * Makes a new, verified copy of the safety backup `kind` and returns its path, or null if `signal`
 * was aborted before it was done. The previous copy is deleted first.
 *
 * @throws {SafetyBackupCopyError} only. Nothing of the new copy stays then; if deleting it fails too,
 *   leaving the screen or the next start deletes it.
 */
export function copySafetyBackup(options: CopySafetyBackupOptions): Promise<string | null> {
  return options.lock.runExclusive(async () => {
    try {
      return await copySteps(options);
    } catch (error) {
      try {
        removeSharedBackups(options.files);
      } catch (cleanupError) {
        options.report({ name: nameOfError(cleanupError), ...COPY_REPORT });
      }
      if (error instanceof CopyAbortedError) return null;
      if (error instanceof SafetyBackupCopyError) throw error;
      options.report({ name: nameOfError(error), ...COPY_REPORT });
      throw new SafetyBackupCopyError({ code: 'copy-failed' });
    }
  }, LETS_WRITES_THROUGH);
}

/**
 * Deletes every copy under `lock`, so after a copy still being made. For leaving the screen. A failed
 * delete is tried once more, still under the same lock.
 *
 * @throws as `removeSharedBackups` does.
 */
export function discardSharedBackups(files: CacheCopyFiles, lock: DataLock): Promise<void> {
  return lock.runExclusive(async () => {
    try {
      removeSharedBackups(files);
    } catch {
      removeSharedBackups(files);
    }
  }, LETS_WRITES_THROUGH);
}

/**
 * Deletes every copy in `<cache>/shared-backup/`, then the folder, never through a link
 * (`removeCacheCopies`). Call it under the data lock.
 *
 * @throws {SharedBackupFolderUnexpectedError} if something else is there; it stays as it is.
 * @throws whatever the file operations throw.
 */
export function removeSharedBackups(files: CacheCopyFiles): void {
  const removal = removeCacheCopies(files, SHARED_BACKUPS);
  if (removal !== 'removed') throw new SharedBackupFolderUnexpectedError(removal);
}

/** `<document>/backups/safety/safety.zip` or `pending.zip`. */
function safetyZipPath(documentDirectory: string, kind: SafetyBackupKind): string {
  const safety = joinPath(joinPath(documentDirectory, BACKUPS_FOLDER), SAFETY_BACKUPS_FOLDER);
  return joinPath(safety, ZIP_NAMES[kind]);
}

/** Steps 1–5 of the module comment. */
async function copySteps(options: CopySafetyBackupOptions): Promise<string> {
  const { documentDirectory, files, signal } = options;
  throwIfAborted(signal);
  // Only a name the start knows, so the copy never outlives the next clean-up.
  if (!SHARED_BACKUP_BASE_NAMES.includes(options.fileBaseName)) {
    throw new RangeError('the file name of the copy is not in SHARED_BACKUP_BASE_NAMES');
  }
  // An unknown entry does not block a new copy: its folder name is random.
  if (removeCacheCopies(files, SHARED_BACKUPS) === 'not-a-folder') {
    throw new SharedBackupFolderUnexpectedError('not-a-folder');
  }

  const sourcePath = safetyZipPath(documentDirectory, options.kind);
  const { fileStat } = files;
  const source = confirmNamedEntry({ fileStat, documentDirectory, path: sourcePath });
  if (source.type !== 'file') throw new CopyDiffersError();
  checkSpace(source.size, files);

  const root = joinPath(files.cacheDirectory, SHARED_BACKUPS.folder);
  const folderPath = joinPath(root, randomFolderName(options.randomValues));
  if (fileStat.lstat(root) === null) files.createDirectory(root);
  files.createDirectory(folderPath);
  const finalPath = joinPath(folderPath, `${options.fileBaseName}${ZIP_SUFFIX}`);
  const partialPath = `${finalPath}${PARTIAL_SUFFIX}`;

  const target = files.createNew(partialPath);
  let read: Digest;
  try {
    read = await digestOf(files.openForReading(sourcePath), options, (chunk) =>
      target.writeBytes(chunk),
    );
  } finally {
    target.close();
  }
  const written = await digestOf(files.openForReading(partialPath), options);
  const isEqual =
    read.size === source.size && written.size === read.size && written.sha256 === read.sha256;
  if (!isEqual) throw new CopyDiffersError();
  throwIfAborted(signal);
  files.rename(partialPath, finalPath);
  return finalPath;
}

function throwIfAborted(signal: CancelSignal): void {
  if (signal.aborted) throw new CopyAbortedError();
}

/** @throws {SafetyBackupCopyError} `insufficient-storage` below `size` plus the reserve. */
function checkSpace(size: number, files: SafetyBackupCopyFiles): void {
  const bytesNeeded = Math.min(size + STORAGE_RESERVE_BYTES, Number.MAX_SAFE_INTEGER);
  const bytesAvailable = checkedFreeStorage(files.availableDiskSpace());
  if (bytesAvailable < bytesNeeded) {
    throw new SafetyBackupCopyError({ code: 'insufficient-storage', bytesNeeded, bytesAvailable });
  }
}

interface Digest {
  readonly size: number;
  readonly sha256: string;
}

/** Reads `handle` once, handing each chunk to `onChunk`, and closes it in every case. */
async function digestOf(
  handle: ReadableFile,
  { signal, createSha256 }: CopySafetyBackupOptions,
  onChunk: (chunk: Uint8Array) => Promise<void> = () => Promise.resolve(),
): Promise<Digest> {
  try {
    const hash = createSha256();
    const size = await readFileChunks(handle, async (chunk) => {
      throwIfAborted(signal);
      hash.update(chunk);
      await onChunk(chunk);
    });
    return { size, sha256: hash.digestHex() };
  } finally {
    handle.close();
  }
}
