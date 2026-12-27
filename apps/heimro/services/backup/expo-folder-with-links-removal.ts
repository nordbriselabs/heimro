/**
 * Adapter: the user's delete of a folder with links in it (`folder-with-links-removal.ts`, #495) on
 * the device. Files and links go through the native `unlink` (ADR-0026 point 5). It never removes a
 * folder, so the folders go through expo-file-system, each one only after it was found empty.
 *
 * Kept apart from `LeftoverFiles` on purpose, so the cleanup cannot reach it.
 */
import { Directory, Paths } from 'expo-file-system';

import { fileUriToPath, pathToFileUri } from '../database/paths';
import type { FileTree } from '../files/file-stat';
import { removeFolderWithLinks, type FolderWithLinksRemoval } from './folder-with-links-removal';

/**
 * expo-file-system could not delete a folder that was found empty. Other entries may be gone already.
 * `message` is fixed, and there is no `cause`: expo's own message holds the folder's URI on Android
 * and the system's text on iOS. The native file calls need nothing like it: `loadStoredFileStat`
 * already replaces their errors.
 */
export class FolderDeleteFailedError extends Error {
  override readonly name = 'FolderDeleteFailedError';
  readonly code = 'folderDeleteFailed';

  constructor() {
    super('the folder could not be deleted');
  }
}

/**
 * The delete over the app's document directory; see `removeFolderWithLinks` for what it throws. If
 * expo fails to delete a folder, that is a `FolderDeleteFailedError`.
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
    return removeFolderWithLinks(
      { tree: loaded, documentDirectory, removeEmptyDirectory: deleteFolder },
      path,
    );
  };
}

/** @throws {FolderDeleteFailedError} if expo fails, whatever its error says. */
function deleteFolder(path: string): void {
  try {
    new Directory(pathToFileUri(path)).delete();
  } catch {
    throw new FolderDeleteFailedError();
  }
}
