/**
 * The user's delete of a whole folder, links in it included (#495), without ever following one.
 * `removeDirectory` (`expo-leftover-files.ts`) refuses a tree with a link in it, so a
 * `data.damaged-<ms>/` with one could never go.
 *
 * Only for a delete the user chose. The cleanup, a backup and a restore keep `removeDirectory`, and
 * manual backups keep `removeOrClearFolder` (ADR-0034 §2). Which folder may go, and that nothing has
 * it open, is the caller's decision, under the data lock.
 *
 * The rules (ADR-0015, ADR-0026 §4):
 * - `lstat` decides for every entry right before its delete. A file or a link goes by `unlink(2)`,
 *   which removes the link itself and never a folder. A target is never read, listed or deleted.
 * - Before every listing and every delete, the real path of the folder must be the one it is named by
 *   below `realpath(<document>)`, and neither it nor anything in it may be the real `data/`.
 * - An entry that is no file, folder or link stays, and so do the folders that hold it. Everything
 *   else goes, and the result says how many stayed.
 * - A folder goes only when it is empty, the chosen one last. So whatever stops the delete, the rest
 *   stays under the chosen name, and the same call finishes it later. Its delete is the native
 *   `removeEmptyDirectory` (#572): it never recurses and never follows a link at the path, so a folder
 *   filled or swapped for a link after the last check costs nothing in it or behind the link.
 *
 * **What it cannot rule out:** the checks and the delete are separate calls on paths. If something
 * swaps a folder on the way for a link between the last check and the delete, that delete acts on
 * what is there then. Nothing of ours can: all calls are synchronous and the caller holds the data
 * lock. Closing the gap needs `openat` and `unlinkat`. `android.system.Os` offers no `openat`
 * (ADR-0040), so on Android that takes NDK code of our own.
 */
import { DATA_FOLDER, joinPath } from '../database/paths';
import type { FileTree } from '../files/file-stat';
import {
  DataFolderProtectedError,
  DirectoryNotEmptyError,
  EntryMissingError,
  EntryTypeRefusedError,
  UnexpectedEntryKindError,
  PathRedirectedError,
} from './entry-errors';
import { confirmBelowDocumentDirectory, namedRealPath } from './named-entry';

/** What the delete works with. */
export interface FolderWithLinksRemovalOptions {
  readonly tree: FileTree;
  /** The app's document directory, a plain absolute path without trailing `/`. */
  readonly documentDirectory: string;
}

/** How the delete ended, if no step failed. */
export type FolderWithLinksRemoval =
  /** The folder is gone. */
  | { readonly status: 'removed' }
  /**
   * `count` entries that are no file, folder or link stayed, with the folders that hold them.
   * Everything else is gone. Another try leaves them again.
   */
  | { readonly status: 'special-entries-left'; readonly count: number };

/**
 * Deletes the folder at `path` with everything in it; see the rules above.
 *
 * @param path a plain absolute path below the document directory.
 * @throws {DataFolderProtectedError} if `path` is `data/`, lies in it or holds what it leads to.
 * @throws {EntryMissingError} if nothing is at `path`.
 * @throws {EntryTypeRefusedError} if a link or a special entry is at `path` itself.
 * @throws {UnexpectedEntryKindError} if a file is at `path`.
 * @throws {PathRedirectedError} if `path` is not below the document directory, or leads through a
 *   link. In all these cases nothing was deleted, unless an entry changed during the delete.
 * @throws {DirectoryNotEmptyError} if a folder gained an entry during the delete.
 * @throws whatever a file call throws. The rest stays under its name.
 */
export function removeFolderWithLinks(
  options: FolderWithLinksRemovalOptions,
  path: string,
): FolderWithLinksRemoval {
  const { documentDirectory } = options;
  const dataDirectory = joinPath(documentDirectory, DATA_FOLDER);
  if (isAtOrInside(path, dataDirectory)) throw new DataFolderProtectedError();
  confirmBelowDocumentDirectory(documentDirectory, path);
  confirmDirectory(options.tree, path);
  const count = removeTree(options, path);
  return count === 0 ? { status: 'removed' } : { status: 'special-entries-left', count };
}

/**
 * Empties the folder at `directory`, which `lstat` just reported as one, and deletes it unless a
 * special entry stayed in it. Returns how many stayed.
 */
function removeTree(options: FolderWithLinksRemovalOptions, directory: string): number {
  const { tree } = options;
  confirmRealPath(options, directory);
  let left = 0;
  for (const { name } of tree.list(directory)) left += removeEntry(options, directory, name);
  if (left > 0) return left;
  confirmDirectory(tree, directory);
  confirmRealPath(options, directory);
  // This listing throws for a link at the path and shows an entry added since. The delete itself
  // refuses both as well, but with no more than a native error.
  if (tree.list(directory).length > 0) throw new DirectoryNotEmptyError();
  tree.removeEmptyDirectory(directory);
  return 0;
}

/** Deletes the entry `name` of the folder `directory`. Returns how many special entries stayed. */
function removeEntry(
  options: FolderWithLinksRemovalOptions,
  directory: string,
  name: string,
): number {
  const { tree } = options;
  const path = joinPath(directory, name);
  confirmRealPath(options, directory);
  // The type the listing reported may be old: only this `lstat` decides.
  switch (tree.lstat(path)?.type) {
    case 'file':
    case 'symlink':
      tree.unlink(path);
      return 0;
    case 'directory':
      return removeTree(options, path);
    case 'other':
      return 1;
    case undefined:
      // Gone since the listing.
      return 0;
  }
}

/** Throws unless `lstat` reports a folder at `path` itself. */
function confirmDirectory(tree: FileTree, path: string): void {
  const entry = tree.lstat(path);
  if (entry === null) throw new EntryMissingError();
  if (entry.type === 'file') throw new UnexpectedEntryKindError('directory');
  if (entry.type !== 'directory') throw new EntryTypeRefusedError();
}

/**
 * Throws unless the folder `directory` is reached without a link below the document directory and
 * has nothing in common with the real `data/`. If `data/` is a link, its target holds the live data.
 */
function confirmRealPath(options: FolderWithLinksRemovalOptions, directory: string): void {
  const { tree, documentDirectory } = options;
  const dataDirectory = joinPath(documentDirectory, DATA_FOLDER);
  const realPath = tree.realpath(directory);
  if (tree.lstat(dataDirectory) !== null) {
    const realData = tree.realpath(dataDirectory);
    if (isAtOrInside(realPath, realData) || isAtOrInside(realData, realPath)) {
      throw new DataFolderProtectedError();
    }
  }
  if (realPath !== namedRealPath({ fileStat: tree, documentDirectory, path: directory })) {
    throw new PathRedirectedError();
  }
}

/** Whether `path` is `folder` or lies below it, by name. */
function isAtOrInside(path: string, folder: string): boolean {
  return path === folder || path.startsWith(`${folder}/`);
}
