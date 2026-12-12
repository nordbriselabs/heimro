/**
 * Step 1a of the start cleanup run (ADR-0027 §8, amends ADR-0025 §1): empties
 * `<cache>/photo-pipeline/`, which a crash or kill in the middle of a capture's processing phase
 * can leave with temporary files – among them the original with its EXIF and GPS.
 *
 * It decides every delete with `FileStat`, the way `removeSupportData` does for `<cache>/support/`
 * (#250), so nothing is ever deleted through a link: only a `file` entry, by `lstat`, with a name
 * of the pipeline's own form (`isPipelineFileName`) is deleted, one by one, never recursively. The
 * start cleanup run calls it under the data lock and the capture lock, so no capture moves a file
 * in or out while it runs.
 */
import { isPipelineFileName, PHOTO_PIPELINE_FOLDER } from '../../domain/photos/pipeline-files';
import { joinPath } from '../database/paths';
import type { FileStat } from '../files/file-stat';

/**
 * Adapter: the file access of step 1a, over expo-file-system and the `FileStat` module on the
 * device and in-memory fakes in tests. Paths are plain absolute paths; each call throws if it
 * fails.
 */
export interface PipelineFolderFiles {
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
 * `<cache>/photo-pipeline` is not what the pipeline writes, and the unexpected entry was left as
 * it is. `not-a-folder`: the name itself is no folder (a link included) or not the folder it names
 * (a link in a parent folder); nothing was deleted. `unknown-entry`: the folder holds an entry of
 * another name or type (a link, a folder, a socket); every pipeline file was deleted all the same,
 * and the folder stays. `message` holds no path or name.
 */
export class PipelineFolderUnexpectedError extends Error {
  override readonly name = 'PipelineFolderUnexpectedError';
  readonly code = 'pipelineFolderUnexpected';
  readonly reason: 'not-a-folder' | 'unknown-entry';

  constructor(reason: PipelineFolderUnexpectedError['reason']) {
    super(`the photo pipeline folder is unexpected: ${reason}`);
    this.reason = reason;
  }
}

/**
 * Deletes every pipeline file in `<cache>/photo-pipeline/`, then the folder once it is empty.
 * - `lstat` of the folder: absent – nothing to do; anything but a folder (a link included) – throws
 *   and deletes nothing.
 * - Its real path must be `realpath(<cache>)/photo-pipeline`, else it throws and deletes nothing.
 * - Each entry whose `lstat` type is `file` and whose name passes `isPipelineFileName` is deleted
 *   as a single file. Any other entry is never followed, entered or deleted; after the files, it
 *   throws `unknown-entry`, and the folder stays.
 *
 * Call it under the data lock and the capture lock. Without a usable `FileStat` the first call to
 * it throws before anything is deleted.
 *
 * @throws {PipelineFolderUnexpectedError} `not-a-folder` (nothing deleted) or `unknown-entry`
 *   (every pipeline file deleted).
 * @throws whatever `FileStat` or the file operations throw.
 */
export function emptyPhotoPipelineFolder(files: PipelineFolderFiles): void {
  const folderPath = joinPath(files.cacheDirectory, PHOTO_PIPELINE_FOLDER);
  const folder = files.fileStat.lstat(folderPath);
  if (folder === null) return;
  if (folder.type !== 'directory') throw new PipelineFolderUnexpectedError('not-a-folder');
  confirmPipelineFolder(files, folderPath);
  let unexpected = false;
  for (const name of files.list(folderPath)) {
    const filePath = joinPath(folderPath, name);
    if (!isPipelineFileName(name) || files.fileStat.lstat(filePath)?.type !== 'file') {
      unexpected = true;
      continue;
    }
    files.removeFile(filePath);
  }
  if (unexpected) throw new PipelineFolderUnexpectedError('unknown-entry');
  files.removeEmptyDirectory(folderPath);
}

/**
 * Throws if `<cache>/photo-pipeline`, which `lstat` saw as a folder, is not the folder it names:
 * its real path must be `realpath(<cache>)/photo-pipeline`, so a link in a parent folder is
 * refused too.
 */
function confirmPipelineFolder(files: PipelineFolderFiles, folderPath: string): void {
  const { fileStat } = files;
  const expected = joinPath(fileStat.realpath(files.cacheDirectory), PHOTO_PIPELINE_FOLDER);
  if (fileStat.realpath(folderPath) !== expected) {
    throw new PipelineFolderUnexpectedError('not-a-folder');
  }
}
