/**
 * The one rule for unencrypted copies that lie in the cache only until the user leaves the screen
 * that made them: support data in `<cache>/support/` (`support-data.ts`), the one-time copy of a
 * safety backup in `<cache>/shared-backup/` (`safety-backup-copy.ts`, ADR-0044) and the one-time copy
 * of a document in `<cache>/document-out/` (`../documents/document-copies.ts`, ADR-0060). Each copy is
 * `<cache>/<folder>/<random 128-bit name>/<known name>`, so a path that was shared once is never
 * written again, and every file ever written is found by its name.
 *
 * Deleting never goes through a link: `fileStat.lstat` decides, and the folder must resolve to
 * itself.
 */
import { joinPath, nameOf, parentOf } from '../database/paths';
import type { FileStat } from '../files/file-stat';
import { PARTIAL_SUFFIX, ZIP_SUFFIX } from './backup-layout';

/** Bytes of the random folder name: 128 bits (ADR-0012 §6). */
const RANDOM_NAME_BYTES = 16;

/** The random folder name: 32 lower-case hex characters. */
const RANDOM_FOLDER_NAME = /^[0-9a-f]{32}$/;

/** One kind of copy: its folder in the cache and the file names it may leave there. */
export interface CacheCopyKind {
  /** The folder directly in the cache directory. */
  readonly folder: string;
  /** Finished and partial files under every base name the app ever used. */
  readonly fileNames: ReadonlySet<string>;
}

/** The file access of the removal. Paths are plain absolute paths; each call throws if it fails. */
export interface CacheCopyFiles {
  /** The app's cache directory, a plain absolute path without trailing `/`. */
  readonly cacheDirectory: string;
  /** File facts without following links (ADR-0015); may load the native module on first use. */
  readonly fileStat: FileStat;
  /** The names of the entries directly inside the folder `path`. */
  list(path: string): readonly string[];
  /** Deletes the regular file `path`. */
  removeFile(path: string): void;
  /** Deletes the empty folder `path`. */
  removeEmptyDirectory(path: string): void;
}

/**
 * How a removal ended. `not-a-folder`: the folder itself is no folder, or not the folder it names (a
 * link); nothing was deleted. `unknown-entry`: it holds an entry of another name or type, or a link,
 * which was left as it is; every known entry was deleted all the same.
 */
export type CacheCopiesRemoval = 'removed' | 'not-a-folder' | 'unknown-entry';

/**
 * The copies in `<cache>/<folder>/` written under one of `baseNames`, each with every one of
 * `suffixes` (ZIPs only, if left out), finished or partial.
 */
export function cacheCopyKind(
  folder: string,
  baseNames: readonly string[],
  suffixes: readonly string[] = [ZIP_SUFFIX],
): CacheCopyKind {
  const finished = baseNames.flatMap((name) => suffixes.map((suffix) => `${name}${suffix}`));
  const partial = finished.map((name) => `${name}${PARTIAL_SUFFIX}`);
  return { folder, fileNames: new Set([...finished, ...partial]) };
}

/** A new random folder name, from 128 random bits. */
export function randomFolderName(randomValues: (array: Uint8Array) => void): string {
  const bytes = new Uint8Array(RANDOM_NAME_BYTES);
  randomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** Whether `path` names a finished copy of `kind`. By its name only: it reads nothing. */
export function isCacheCopyPath(
  kind: CacheCopyKind,
  cacheDirectory: string,
  path: string,
): boolean {
  const folder = parentOf(path);
  return (
    parentOf(folder) === joinPath(cacheDirectory, kind.folder) &&
    RANDOM_FOLDER_NAME.test(nameOf(folder)) &&
    kind.fileNames.has(nameOf(path)) &&
    !path.endsWith(PARTIAL_SUFFIX)
  );
}

/**
 * Deletes every copy of `kind`, then its folder; nothing else, and never through a link. Every entry
 * is checked with `fileStat.lstat`, which never follows a link: only a 32-hex `directory` is
 * entered, only a `file` of a known name is deleted, and the folder must have the real path
 * `realpath(<cache>)/<folder>`. Call it under the data lock.
 *
 * @throws whatever the file operations throw.
 */
export function removeCacheCopies(files: CacheCopyFiles, kind: CacheCopyKind): CacheCopiesRemoval {
  const root = joinPath(files.cacheDirectory, kind.folder);
  const entry = files.fileStat.lstat(root);
  if (entry === null) return 'removed';
  if (entry.type !== 'directory' || !isFolderItNames(files, kind)) return 'not-a-folder';
  let unexpected = false;
  for (const name of files.list(root)) {
    const folderPath = joinPath(root, name);
    if (
      !RANDOM_FOLDER_NAME.test(name) ||
      files.fileStat.lstat(folderPath)?.type !== 'directory' ||
      !removeCopyFolder(files, kind, folderPath)
    ) {
      unexpected = true;
    }
  }
  if (unexpected) return 'unknown-entry';
  files.removeEmptyDirectory(root);
  return 'removed';
}

/**
 * Whether the folder of `kind`, which `lstat` saw as a folder, is the folder it names: a link in a
 * parent folder is refused too.
 */
function isFolderItNames({ cacheDirectory, fileStat }: CacheCopyFiles, kind: CacheCopyKind) {
  const expected = joinPath(fileStat.realpath(cacheDirectory), kind.folder);
  return fileStat.realpath(joinPath(cacheDirectory, kind.folder)) === expected;
}

/** Deletes the known files of one random folder and, if that empties it, the folder. */
function removeCopyFolder(
  files: CacheCopyFiles,
  { fileNames }: CacheCopyKind,
  folderPath: string,
): boolean {
  let unexpected = false;
  for (const name of files.list(folderPath)) {
    const filePath = joinPath(folderPath, name);
    if (!fileNames.has(name) || files.fileStat.lstat(filePath)?.type !== 'file') {
      unexpected = true;
      continue;
    }
    files.removeFile(filePath);
  }
  if (unexpected) return false;
  files.removeEmptyDirectory(folderPath);
  return true;
}
