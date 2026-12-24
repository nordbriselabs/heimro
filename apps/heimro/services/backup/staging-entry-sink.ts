/**
 * R2 of a restore (ADR-0012 §4): the sink `copyBackupEntries` writes the entries of a picked
 * backup into. It creates `restore-staging/` new and empty, and each entry's target new as a
 * regular file: `database.sqlite` → `home.db`, `files/<p>` → `files/<p>`. ZIP attributes are
 * ignored; nothing is ever overwritten.
 *
 * Link-safe like the backup adapters (ADR-0015, #175): every decision comes from `lstat`, which
 * never follows a link, and every folder and target is confirmed by `realpath` to lie exactly
 * where it is named below `realpath(<document>/restore-staging)`. A link, a file where a folder
 * belongs, or an entry already at a target fails the entry before a byte of it is written.
 *
 * `close()` of a writer never means "entry valid" (`BackupEntryWriter`): only an `ok` result of
 * `copyBackupEntries` plus the SHA-256 check of R3 confirm the staging (`restore-staging.ts`).
 */
import {
  isStoredFilePath,
  type BackupEntrySink,
  type BackupEntryWriter,
  type BackupManifestEntry,
} from '@nordbrise/home-core';

import { DATABASE_FILE, joinPath } from '../database/paths';
import type { FileStat } from '../files/file-stat';
import type { WritableFile } from './backup-archive';
import { RESTORE_STAGING_FOLDER } from './backup-layout';
import { STORED_FILES_FOLDER } from './snapshot-files';

/** The manifest entry of the database (ADR-0012 §1); staged as `home.db`. */
export const DATABASE_ENTRY = 'database.sqlite';

/** The prefix of every stored file's entry name (ADR-0012 §1); staged below `files/`. */
export const FILES_ENTRY_PREFIX = `${STORED_FILES_FOLDER}/`;

const SEPARATOR = '/';

/** Adapter: the file access of R2, over expo-file-system on the device (`expo-staging-files.ts`). */
export interface StagingFiles {
  /** The app's document directory, a plain absolute path without trailing `/`. */
  readonly documentDirectory: string;
  /** File facts without following links (ADR-0015). */
  readonly fileStat: FileStat;
  /** Creates the directory `path`, whose parent exists; throws if anything sits at `path`. */
  createDirectory(path: string): void;
  /** Creates the file at `path` new – never over an existing entry – and opens it for writing. */
  createNew(path: string): WritableFile;
}

/** Why the staging refused a path; a fixed identifier, never the path. */
export type StagingPathRefusal =
  /** Something sits at `restore-staging/` already: it was not created by this run. */
  | 'staging-exists'
  /** A folder on the way to a target is no folder (a file, a link, another entry). */
  | 'not-a-folder'
  /** An entry sits at the target already, or the created target is no regular file. */
  | 'target-exists'
  /** A folder or target does not resolve to the path it is named by: a link on the way. */
  | 'redirected'
  /** The entry name is neither `database.sqlite` nor `files/<stored path>`. */
  | 'unknown-entry'
  /** The same entry was opened a second time. */
  | 'opened-twice';

/**
 * The staging refused a path and wrote nothing there. A wiring error or a changed folder, never
 * the backup file's content: home-core's reader passes only checked manifest entries. `message`
 * holds the reason only, never a path.
 */
export class StagingPathRefusedError extends Error {
  override readonly name = 'StagingPathRefusedError';
  readonly code = 'stagingPathRefused';
  readonly reason: StagingPathRefusal;

  constructor(reason: StagingPathRefusal) {
    super(`the restore staging refused a path: ${reason}`);
    this.reason = reason;
  }
}

/** The staging of one restore: the sink and where it writes. */
export interface StagingEntrySink extends BackupEntrySink {
  /** `<document>/restore-staging`, created new by `createStagingEntrySink`. */
  readonly stagingDirectory: string;
  /** `<document>/restore-staging/home.db`, the target of `database.sqlite`. */
  readonly databasePath: string;
}

/** Optional hooks of `createStagingEntrySink`. */
export interface CreateStagingEntrySinkOptions {
  /**
   * Called with `restore-staging/` as soon as `files.createDirectory` returned for it, before any
   * check that can still fail. From then on the folder is this run's, and the caller may delete it
   * after a failure; before, it may be another's (one that appeared between `lstat` and the
   * create), so the caller must leave it alone.
   */
  readonly onStagingCreated?: (stagingDirectory: string) => void;
}

/**
 * Creates `restore-staging/` new and returns the sink that stages one restore's entries into it.
 * Call it once per restore run: the folder must be absent (the leftover cleanup of R0 set any
 * earlier one aside), so a sink can never write into a staging another run left behind.
 *
 * @throws {StagingPathRefusedError} `staging-exists` if anything sits at `restore-staging/`
 *   (nothing was created), or `redirected` if the created folder is not where it is named.
 * @throws whatever `files` throws.
 */
export function createStagingEntrySink(
  files: StagingFiles,
  options: CreateStagingEntrySinkOptions = {},
): StagingEntrySink {
  const { fileStat } = files;
  const stagingDirectory = joinPath(files.documentDirectory, RESTORE_STAGING_FOLDER);
  if (fileStat.lstat(stagingDirectory) !== null) {
    throw new StagingPathRefusedError('staging-exists');
  }
  files.createDirectory(stagingDirectory);
  options.onStagingCreated?.(stagingDirectory);
  const expectedRealStaging = joinPath(
    fileStat.realpath(files.documentDirectory),
    RESTORE_STAGING_FOLDER,
  );
  confirmEntry(fileStat, { path: stagingDirectory, realPath: expectedRealStaging }, 'directory');

  const staging: StagingRoot = {
    files,
    path: stagingDirectory,
    realPath: expectedRealStaging,
  };
  const opened = new Set<string>();
  return {
    stagingDirectory,
    databasePath: joinPath(stagingDirectory, DATABASE_FILE),
    // `async`, so a refusal rejects the returned promise instead of throwing synchronously.
    openEntry: async (entry) => openTarget(staging, opened, entry),
  };
}

/** The created staging folder, as named and as resolved. */
interface StagingRoot {
  readonly files: StagingFiles;
  readonly path: string;
  readonly realPath: string;
}

/** A path below the staging folder, as named and as it must resolve. */
interface NamedPath {
  readonly path: string;
  readonly realPath: string;
}

/** Creates the folders on the way to `entry`'s target, then the target, and opens it. */
function openTarget(
  staging: StagingRoot,
  opened: Set<string>,
  entry: BackupManifestEntry,
): BackupEntryWriter {
  const relative = stagedRelativePath(entry.path);
  if (opened.has(relative)) throw new StagingPathRefusedError('opened-twice');
  opened.add(relative);

  const lastSeparator = relative.lastIndexOf(SEPARATOR);
  const folderNames = lastSeparator < 0 ? [] : relative.slice(0, lastSeparator).split(SEPARATOR);
  let folder: NamedPath = { path: staging.path, realPath: staging.realPath };
  for (const name of folderNames) {
    folder = below(folder, name);
    ensureFolder(staging.files, folder);
  }
  return createTarget(staging.files, below(folder, relative.slice(lastSeparator + 1)));
}

/**
 * Where `entryPath` is staged, relative to `restore-staging/`.
 *
 * @throws {StagingPathRefusedError} `unknown-entry` for any other name.
 */
function stagedRelativePath(entryPath: string): string {
  if (entryPath === DATABASE_ENTRY) return DATABASE_FILE;
  if (entryPath.startsWith(FILES_ENTRY_PREFIX)) {
    const storedPath = entryPath.slice(FILES_ENTRY_PREFIX.length);
    if (isStoredFilePath(storedPath)) return entryPath;
  }
  throw new StagingPathRefusedError('unknown-entry');
}

function below(folder: NamedPath, name: string): NamedPath {
  return { path: joinPath(folder.path, name), realPath: joinPath(folder.realPath, name) };
}

/** Uses the folder at `folder` if it is one, or creates it; never through a link. */
function ensureFolder(files: StagingFiles, folder: NamedPath): void {
  const existing = files.fileStat.lstat(folder.path);
  if (existing === null) files.createDirectory(folder.path);
  else if (existing.type !== 'directory') throw new StagingPathRefusedError('not-a-folder');
  confirmEntry(files.fileStat, folder, 'directory');
}

/** Creates `target` new as a regular file and wraps it as the entry's writer. */
function createTarget(files: StagingFiles, target: NamedPath): BackupEntryWriter {
  if (files.fileStat.lstat(target.path) !== null) {
    throw new StagingPathRefusedError('target-exists');
  }
  const file = files.createNew(target.path);
  try {
    confirmEntry(files.fileStat, target, 'file');
  } catch (error) {
    file.close();
    throw error;
  }
  return {
    write: async (chunk) => file.writeBytes(chunk),
    close: async () => {
      file.close();
    },
  };
}

/**
 * Throws unless the entry at `named.path` is, by `lstat`, of `type`, and resolves to exactly
 * `named.realPath`, so no link sits at it or on the way to it.
 */
function confirmEntry(fileStat: FileStat, named: NamedPath, type: 'directory' | 'file'): void {
  const entry = fileStat.lstat(named.path);
  if (entry?.type !== type) {
    throw new StagingPathRefusedError(type === 'file' ? 'target-exists' : 'not-a-folder');
  }
  if (fileStat.realpath(named.path) !== named.realPath) {
    throw new StagingPathRefusedError('redirected');
  }
}
