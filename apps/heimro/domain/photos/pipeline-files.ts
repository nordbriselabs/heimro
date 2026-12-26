/**
 * Names and URIs of the photo pipeline's temporary files in `<cache>/photo-pipeline/`
 * (ADR-0027 §2 point 1, §8). `isPipelineFileName` is shared with step 1a of the start cleanup run,
 * which empties the folder. Also the folder and the names of the copies `expo-image-picker` makes,
 * which the same step empties.
 */

/** The cache subfolder that holds the pipeline's temporary files. */
export const PHOTO_PIPELINE_FOLDER = 'photo-pipeline';

/** Extensions a pipeline file may keep from the URI it came from. */
const KEPT_EXTENSIONS: readonly string[] = ['jpg', 'jpeg', 'png', 'heic', 'heif', 'webp', 'gif'];
/** The extension of a pipeline file whose source URI had none of `KEPT_EXTENSIONS`. */
const FALLBACK_EXTENSION = 'bin';

/** `<uuidv4>.<ext>`: a lowercase UUID v4 and a listed extension or `bin`, nothing else. */
const PIPELINE_FILE_NAME = new RegExp(
  `^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\\.(?:${[
    ...KEPT_EXTENSIONS,
    FALLBACK_EXTENSION,
  ].join('|')})$`,
);

const FILE_SCHEME = 'file://';
const SEPARATOR = '/';

/** Whether `name` has exactly the form of a pipeline file name. */
export function isPipelineFileName(name: string): boolean {
  return PIPELINE_FILE_NAME.test(name);
}

/**
 * The cache subfolder `expo-image-picker` copies the picked original into, before the app learns its
 * URI (`CACHE_DIR_NAME` on Android, `generateUrl` in `MediaHandler.swift` on iOS).
 */
export const IMAGE_PICKER_FOLDER = 'ImagePicker';

/**
 * The names `expo-image-picker` 58.0.10 gives those copies, by its source: on Android a lowercase
 * UUID v4 and one of five extensions; on iOS an uppercase UUID v4 and the extension of the original.
 * That one comes from outside, so any short alphanumeric one passes, and an empty one: a format
 * missing from a list would keep its GPS in the cache.
 */
const ANDROID_PICKER_FILE_NAME =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(?:jpeg|png|gif|bmp|webp)$/;
const IOS_PICKER_FILE_NAME =
  /^[0-9A-F]{8}-[0-9A-F]{4}-4[0-9A-F]{3}-[89AB][0-9A-F]{3}-[0-9A-F]{12}\.[0-9A-Za-z]{0,16}$/;

/** Whether `name` has exactly the form of a copy `expo-image-picker` made, on either platform. */
export function isImagePickerFileName(name: string): boolean {
  return ANDROID_PICKER_FILE_NAME.test(name) || IOS_PICKER_FILE_NAME.test(name);
}

/**
 * The name a file from `sourceUri` gets in the pipeline folder: `uuid` (a fresh lowercase UUID v4)
 * and the extension of `sourceUri`'s last segment, lowercased, if it is on the list, else `bin`.
 */
export function pipelineFileName(uuid: string, sourceUri: string): string {
  const lastSegment = sourceUri.slice(sourceUri.lastIndexOf(SEPARATOR) + 1);
  const dot = lastSegment.lastIndexOf('.');
  const extension = dot === -1 ? '' : lastSegment.slice(dot + 1).toLowerCase();
  return `${uuid}.${KEPT_EXTENSIONS.includes(extension) ? extension : FALLBACK_EXTENSION}`;
}

/**
 * Whether `uri` is a plain local file URI strictly below `directoryUri`: scheme `file`, no
 * percent-escape, query or fragment, and no empty, `.` or `..` segment after the directory. Used
 * for "the library returned a file below the cache" before a move (§8).
 */
export function isFileUriBelow(uri: string, directoryUri: string): boolean {
  const prefix = withoutTrailingSeparator(directoryUri) + SEPARATOR;
  if (!directoryUri.startsWith(FILE_SCHEME) || !uri.startsWith(prefix)) return false;
  if (/[%?#]/.test(uri)) return false;
  return uri
    .slice(prefix.length)
    .split(SEPARATOR)
    .every((segment) => segment !== '' && segment !== '.' && segment !== '..');
}

/**
 * Whether `uri` may go to the image library (ADR-0027 §2 point 1): a local file directly inside
 * the pipeline folder `pipelineDirectoryUri`, named as `isPipelineFileName` requires. So the
 * library never gets a `ph://`, `content://`, `data:` or remote URL, and never reaches a
 * network-capable path.
 */
export function isPipelineSourceUri(uri: string, pipelineDirectoryUri: string): boolean {
  if (!isFileUriBelow(uri, pipelineDirectoryUri)) return false;
  const rest = uri.slice(withoutTrailingSeparator(pipelineDirectoryUri).length + 1);
  return isPipelineFileName(rest);
}

/** `uri` of a folder without a trailing `/`. */
export function withoutTrailingSeparator(uri: string): string {
  return uri.endsWith(SEPARATOR) ? uri.slice(0, -1) : uri;
}
