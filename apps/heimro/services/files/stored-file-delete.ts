/**
 * Deletes one stored file under `data/files/` (#185, ADR-0026 §4, #129's rules, ADR-0015): only a
 * regular file, never a folder, never a link or its target, never recursively. Which paths may be
 * deleted at all (D1's conditions) is the caller's decision; this function only does the delete
 * safely.
 *
 * The steps, in order:
 * 1. The value must pass `isStoredFilePath`; otherwise nothing is touched (`invalid-path`).
 * 2. `lstat` of every folder from `data/files/` down to the file's parent, and of the file: each
 *    folder must be a `directory`, the file a `file` – no link anywhere below `data/files/`.
 * 3. `realpath` containment: the file's real path must lie inside `realpath(data/files)`.
 * 4. The `lstat` walk of step 2 again, right before the unlink, with nothing in between, so a
 *    folder or file swapped for a link after the first checks is caught.
 * 5. `unlink` (`unlink(2)` through `stored-file-stat`, which never removes a folder) of the stored
 *    relative path resolved under `data/files/` – never the path `realpath` returned.
 *
 * The result is a code only. No result and no log holds a path, a `cause` or a platform message:
 * every error is dropped and only its kind is kept (#10 rule 7). The function logs nothing.
 *
 * The caller loads the `FileTree` (`loadStoredFileStat`) and maps a load failure itself.
 */
import { isStoredFilePath } from '@nordbrise/home-core';

import { STORED_FILES_FOLDER } from '../backup/snapshot-files';
import { joinPath } from '../database/paths';
import type { FileTree } from './file-stat';
import { isInsideFolder } from './stored-files';

/**
 * The outcome of `deleteStoredFile`. Only the kind – never a path, a name or a platform message.
 * - `deleted`: the regular file was unlinked.
 * - `missing`: no entry is at the path, or `data/files/` or a folder on the way is missing.
 * - `not-a-file`: the entry, or a folder on the way below `data/files/`, is a folder, a link or
 *   another type; nothing was deleted.
 * - `outside-files`: `data/files/` itself is no folder (a link, a file), or the file's real path
 *   lies outside `realpath(data/files)`; nothing was deleted.
 * - `invalid-path`: the value breaks the path rule of ADR-0012 §1; no file was touched.
 * - `failed`: `lstat`, `realpath` or `unlink` threw. After a failed `unlink` the entry may still
 *   be there (for example a folder that took the file's place, which `unlink` refuses).
 */
export type StoredFileDeleteResult =
  'deleted' | 'missing' | 'not-a-file' | 'outside-files' | 'invalid-path' | 'failed';

/**
 * Deletes the stored file `relativePath` (relative to `data/files/`, as a file path column holds
 * it) from the data folder `dataFolder` (`<document>/data`, a plain absolute path without trailing
 * `/`). Never throws; see `StoredFileDeleteResult` for the outcomes.
 */
export function deleteStoredFile(
  tree: FileTree,
  dataFolder: string,
  relativePath: unknown,
): StoredFileDeleteResult {
  if (typeof relativePath !== 'string' || !isStoredFilePath(relativePath)) return 'invalid-path';
  const storedFilesFolder = joinPath(dataFolder, STORED_FILES_FOLDER);
  const path = joinPath(storedFilesFolder, relativePath);
  try {
    const checked = checkWalk(tree, storedFilesFolder, relativePath);
    if (checked !== 'ok') return checked;
    if (!isInsideFolder(tree.realpath(path), tree.realpath(storedFilesFolder))) {
      return 'outside-files';
    }
    // Right before the unlink: the same walk again, nothing in between (ADR-0026 §4).
    const rechecked = checkWalk(tree, storedFilesFolder, relativePath);
    if (rechecked !== 'ok') return rechecked;
    tree.unlink(path);
    return 'deleted';
  } catch {
    // The error may hold the path (#10 rule 7); the kind is all that is kept.
    return 'failed';
  }
}

/**
 * `lstat`s `data/files/`, every folder of `relativePath` below it and the file itself, never
 * following a link. `ok` only if each folder is a `directory` and the file a `file`. Throws
 * whatever `lstat` throws.
 */
function checkWalk(
  tree: FileTree,
  storedFilesFolder: string,
  relativePath: string,
): 'ok' | 'missing' | 'not-a-file' | 'outside-files' {
  const root = tree.lstat(storedFilesFolder);
  if (root === null) return 'missing';
  if (root.type !== 'directory') return 'outside-files';

  const segments = relativePath.split('/');
  let current = storedFilesFolder;
  for (const [index, segment] of segments.entries()) {
    current = joinPath(current, segment);
    const entry = tree.lstat(current);
    if (entry === null) return 'missing';
    const expected = index === segments.length - 1 ? 'file' : 'directory';
    if (entry.type !== expected) return 'not-a-file';
  }
  return 'ok';
}
