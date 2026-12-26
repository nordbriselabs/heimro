/**
 * Step 1a of the start cleanup run (ADR-0027 §8 and its addenda on #536 and #542, amends ADR-0025
 * §1): empties the cache folders in which a photo can stay behind, an original with its EXIF and,
 * from the gallery, its GPS.
 * - `<cache>/photo-pipeline/`, after a crash or kill in the middle of a capture's processing phase.
 * - `<cache>/ImagePicker/`, where `expo-image-picker` copies the picked original: after a copy that
 *   broke off, a crash or kill before the pipeline moved it, or a move and delete that failed.
 * - `<cache>/Camera/`, where `expo-camera` writes a shot: after a write that broke off, an error
 *   after the write, a crash or kill before the pipeline moved it, or a shot whose move failed and
 *   that the capture kept for another try.
 * - `<cache>/ImageManipulator/`, where `expo-image-manipulator` saves the resized JPEG: after a
 *   crash or kill before the pipeline moved it, or a move and delete that failed.
 *
 * It decides every delete with `FileStat`, the way `removeSupportData` does for `<cache>/support/`
 * (#250), so nothing is ever deleted through a link: only a `file` entry, by `lstat`, with a name
 * of the folder's own form is deleted, one by one, never recursively. The start cleanup run calls it
 * under the data lock and the capture lock, so no capture moves a file in or out while it runs, and
 * the manipulator saves only inside a capture's processing phase. The picker and the camera write
 * without that lock, so the picker opens and the camera shoots only once the run has ended
 * (`pick-photo.ts`, `device-camera.ts`).
 */
import {
  CAMERA_FOLDER,
  IMAGE_MANIPULATOR_FOLDER,
  IMAGE_PICKER_FOLDER,
  isCameraFileName,
  isImageManipulatorFileName,
  isImagePickerFileName,
  isPipelineFileName,
  PHOTO_PIPELINE_FOLDER,
} from '../../domain/photos/pipeline-files';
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
 * A folder of step 1a is not what the pipeline or its library writes, and the unexpected entry was
 * left as it is. `not-a-folder`: the name itself is no folder (a link included) or not the folder it
 * names (a link in a parent folder); nothing was deleted. `unknown-entry`: the folder holds an entry
 * of another name or type (a link, a folder, a socket); every file of its own was deleted all the
 * same, and the folder stays. `message` holds no path or name.
 */
export class PipelineFolderUnexpectedError extends Error {
  override readonly name = 'PipelineFolderUnexpectedError';
  readonly code = 'pipelineFolderUnexpected';
  readonly reason: 'not-a-folder' | 'unknown-entry';

  constructor(reason: PipelineFolderUnexpectedError['reason']) {
    super(`a cache folder for photos is unexpected: ${reason}`);
    this.reason = reason;
  }
}

/** One folder of step 1a: directly in the cache directory, with files of one name form. */
interface PhotoCacheFolder {
  readonly folder: string;
  readonly isOwnFileName: (name: string) => boolean;
}

const PIPELINE: PhotoCacheFolder = {
  folder: PHOTO_PIPELINE_FOLDER,
  isOwnFileName: isPipelineFileName,
};
const IMAGE_PICKER: PhotoCacheFolder = {
  folder: IMAGE_PICKER_FOLDER,
  isOwnFileName: isImagePickerFileName,
};
const CAMERA: PhotoCacheFolder = { folder: CAMERA_FOLDER, isOwnFileName: isCameraFileName };
const IMAGE_MANIPULATOR: PhotoCacheFolder = {
  folder: IMAGE_MANIPULATOR_FOLDER,
  isOwnFileName: isImageManipulatorFileName,
};

/** Empties `<cache>/photo-pipeline/` by the rules of `emptyPhotoCacheFolder`. */
export function emptyPhotoPipelineFolder(files: PipelineFolderFiles): void {
  emptyPhotoCacheFolder(files, PIPELINE);
}

/**
 * Empties `<cache>/ImagePicker/` by the rules of `emptyPhotoCacheFolder`. Never call it while the
 * picker may be open or its result was not processed yet.
 */
export function emptyImagePickerFolder(files: PipelineFolderFiles): void {
  emptyPhotoCacheFolder(files, IMAGE_PICKER);
}

/**
 * Empties `<cache>/Camera/` by the rules of `emptyPhotoCacheFolder` (#542). Never call it while the
 * camera may be writing a shot or a shot was not processed yet: it deletes a shot that a capture
 * still keeps.
 */
export function emptyCameraFolder(files: PipelineFolderFiles): void {
  emptyPhotoCacheFolder(files, CAMERA);
}

/** Empties `<cache>/ImageManipulator/` by the rules of `emptyPhotoCacheFolder` (#542). */
export function emptyImageManipulatorFolder(files: PipelineFolderFiles): void {
  emptyPhotoCacheFolder(files, IMAGE_MANIPULATOR);
}

/**
 * Deletes every file of the folder's own name form, then the folder once it is empty.
 * - `lstat` of the folder: absent – nothing to do; anything but a folder (a link included) – throws
 *   and deletes nothing.
 * - Its real path must be `realpath(<cache>)/<folder>`, else it throws and deletes nothing.
 * - Each entry whose `lstat` type is `file` and whose name passes `isOwnFileName` is deleted as a
 *   single file. Any other entry is never followed, entered or deleted; after the files, it throws
 *   `unknown-entry`, and the folder stays.
 * - An error on one entry (`lstat` or the delete) does not stop the others: that entry stays, the
 *   rest is deleted by the same rules, then the first such error is thrown, before `unknown-entry`,
 *   and the folder stays (#539). So one file that can never be deleted keeps no other original.
 *
 * Call it under the data lock and the capture lock. Without a usable `FileStat` the first call to
 * it throws before anything is deleted.
 *
 * @throws {PipelineFolderUnexpectedError} `not-a-folder` (nothing deleted) or `unknown-entry`
 *   (every file of the folder's own deleted).
 * @throws whatever `FileStat` or the file operations throw: on the folder itself before anything is
 *   deleted, on an entry only after all entries were tried.
 */
function emptyPhotoCacheFolder(
  files: PipelineFolderFiles,
  { folder, isOwnFileName }: PhotoCacheFolder,
): void {
  const folderPath = joinPath(files.cacheDirectory, folder);
  const entry = files.fileStat.lstat(folderPath);
  if (entry === null) return;
  if (entry.type !== 'directory' || !isFolderItNames(files, folder)) {
    throw new PipelineFolderUnexpectedError('not-a-folder');
  }
  let unexpected = false;
  const failures: unknown[] = [];
  for (const name of files.list(folderPath)) {
    const filePath = joinPath(folderPath, name);
    try {
      if (!isOwnFileName(name) || files.fileStat.lstat(filePath)?.type !== 'file') {
        unexpected = true;
        continue;
      }
      files.removeFile(filePath);
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length > 0) throw failures[0];
  if (unexpected) throw new PipelineFolderUnexpectedError('unknown-entry');
  files.removeEmptyDirectory(folderPath);
}

/**
 * Whether `<cache>/<folder>`, which `lstat` saw as a folder, is the folder it names: its real path
 * must be `realpath(<cache>)/<folder>`, so a link in a parent folder is refused too.
 */
function isFolderItNames({ cacheDirectory, fileStat }: PipelineFolderFiles, folder: string) {
  const expected = joinPath(fileStat.realpath(cacheDirectory), folder);
  return fileStat.realpath(joinPath(cacheDirectory, folder)) === expected;
}
