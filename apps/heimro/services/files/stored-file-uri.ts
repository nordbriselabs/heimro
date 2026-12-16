/**
 * Where a stored file lies on the device: `<document>/data/files/<filePath>` (ADR-0011 point 8,
 * ADR-0012 §1), as a `file://` URI an `Image` can read. Only reads a path; nothing is written.
 */
import { isStoredFilePath } from '@nordbrise/home-core';

import { STORED_FILES_FOLDER } from '../backup/snapshot-files';
import { DATA_FOLDER, fileUriToPath, joinPath, pathToFileUri } from '../database/paths';

/** Turns a stored `filePath` into the URI of its file, or null if it has none. */
export type ResolveStoredFileUri = (filePath: string) => string | null;

/**
 * The `file://` URI of the stored file `filePath` (relative to `files/`) below the document
 * directory `documentDirectoryUri` (`Paths.document.uri`). Null if `filePath` breaks the path rule
 * of ADR-0012 §1, so no stored value can point outside `files/`, or if the document directory is
 * no `file://` URI. The caller then shows its placeholder instead of the file.
 */
export function storedFileUri(documentDirectoryUri: string, filePath: string): string | null {
  if (!isStoredFilePath(filePath)) return null;
  let documentDirectory: string;
  try {
    documentDirectory = fileUriToPath(documentDirectoryUri);
  } catch {
    return null;
  }
  const filesDirectory = joinPath(joinPath(documentDirectory, DATA_FOLDER), STORED_FILES_FOLDER);
  return pathToFileUri(joinPath(filesDirectory, filePath));
}
