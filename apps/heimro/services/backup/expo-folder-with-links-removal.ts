/**
 * Adapter: the user's delete of a folder with links in it (`folder-with-links-removal.ts`, #495) on
 * the device. Everything goes through the native file calls (ADR-0026 point 5): files and links by
 * `unlink`, empty folders by `removeEmptyDirectory` (#572). `loadStoredFileStat` already replaces
 * their errors, so none holds a path.
 *
 * Kept apart from `LeftoverFiles` on purpose, so the cleanup cannot reach it.
 */
import { Paths } from 'expo-file-system';

import { fileUriToPath } from '../database/paths';
import type { FileTree } from '../files/file-stat';
import { removeFolderWithLinks, type FolderWithLinksRemoval } from './folder-with-links-removal';

/**
 * The delete over the app's document directory; see `removeFolderWithLinks` for what it throws.
 *
 * @param loadFileTree loads the native file calls, on the first delete (the app passes
 *   `loadStoredFileStat`).
 * @throws {InvalidFileUriError} if the document directory is no `file://` URI.
 */
export function createExpoFolderWithLinksRemoval(
  loadFileTree: () => FileTree,
): (path: string) => FolderWithLinksRemoval {
  const documentDirectory = fileUriToPath(Paths.document.uri);
  let loaded: FileTree | null = null;
  return (path) => {
    loaded ??= loadFileTree();
    return removeFolderWithLinks({ tree: loaded, documentDirectory }, path);
  };
}
