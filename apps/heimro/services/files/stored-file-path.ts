/**
 * The name of a stored file under `data/files/` (ADR-0011 point 8, ADR-0012 §1, #10 rules 1
 * and 7): `<kind>/<id>.<ext>`, built from the ID of the row that will name it, never from user
 * input or the source file's name.
 *
 * PERMANENT: the kinds in `STORED_FILE_KINDS` and the extensions in `STORED_FILE_EXTENSIONS` end
 * up in the file path columns and in the folders of every device and every backup. Later versions
 * may only add values; a value is never renamed or removed, and a MIME type never gets another
 * extension.
 */
import { isStoredFilePath } from '@nordbrise/home-core';

/**
 * PERMANENT (#34 AC 2): the folders below `data/files/`, one per kind of stored file. Only ever
 * add to this list; never rename or remove a value.
 */
export const STORED_FILE_KINDS = Object.freeze(['photo', 'document'] as const);

/** A kind of stored file, the first segment of its path. */
export type StoredFileKind = (typeof STORED_FILE_KINDS)[number];

const DOCUMENT_FOLDER_PREFIX = `${'document' satisfies StoredFileKind}/`;

/** Whether `filePath` starts like the stored path of a document's file; it checks nothing else. */
export function isInDocumentFolder(filePath: string): boolean {
  return filePath.startsWith(DOCUMENT_FOLDER_PREFIX);
}

/**
 * PERMANENT (#10 rule 1, #34 AC 2): the extension of a stored file, by the MIME type the app
 * determined itself – never taken from the source's file name, so `IMG_0001.HEIC` cannot break
 * the lowercase path rule. Only ever add an entry; never change or remove one.
 */
export const STORED_FILE_EXTENSIONS = Object.freeze({
  'image/jpeg': 'jpg',
  'image/heic': 'heic',
  'image/png': 'png',
  'application/pdf': 'pdf',
} as const);

/** A MIME type a stored file can have. */
export type StoredFileMimeType = keyof typeof STORED_FILE_EXTENSIONS;

/**
 * The lowercase text form of a UUID v7 (ADR-0007), the form of every entity ID. The same pattern
 * as home-core's internal `isLowercaseUuidV7`, which `src/index.ts` does not export.
 */
const LOWERCASE_UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/**
 * `storedFilePathFor` got a kind, ID or MIME type it does not accept, and built no path. A wiring
 * error, never the user's data. `message` holds neither the value nor a path.
 */
export class InvalidStoredFileNameError extends Error {
  override readonly name = 'InvalidStoredFileNameError';
  readonly code = 'invalidStoredFileName';
  readonly reason: 'kind' | 'id' | 'mime-type' | 'path-rule';

  constructor(reason: InvalidStoredFileNameError['reason']) {
    super(`cannot build a stored file name: ${reason}`);
    this.reason = reason;
  }
}

/**
 * The stored path `<kind>/<id>.<ext>` for a new file, relative to `data/files/`. `id` is the ID
 * of the new row (#10 rule 7), a lowercase UUID v7. The result is checked with `isStoredFilePath`
 * before it is returned, so it is a valid value of a file path column.
 *
 * @throws {InvalidStoredFileNameError} for a kind not in `STORED_FILE_KINDS`, an `id` that is no
 *   lowercase UUID v7, a MIME type not in `STORED_FILE_EXTENSIONS`, or a result that breaks the
 *   path rule.
 */
export function storedFilePathFor(
  kind: StoredFileKind,
  id: string,
  mimeType: StoredFileMimeType,
): string {
  if (!(STORED_FILE_KINDS as readonly string[]).includes(kind)) {
    throw new InvalidStoredFileNameError('kind');
  }
  if (typeof id !== 'string' || !LOWERCASE_UUID_V7.test(id)) {
    throw new InvalidStoredFileNameError('id');
  }
  // An own property only, so `toString` or `__proto__` never pass as a MIME type.
  if (!Object.prototype.hasOwnProperty.call(STORED_FILE_EXTENSIONS, mimeType)) {
    throw new InvalidStoredFileNameError('mime-type');
  }
  const path = `${kind}/${id}.${STORED_FILE_EXTENSIONS[mimeType]}`;
  if (!isStoredFilePath(path)) throw new InvalidStoredFileNameError('path-rule');
  return path;
}
