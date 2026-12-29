/**
 * Adapter: the system's share dialog over `expo-sharing`, the only file that imports the package
 * (ADR-0044; `__tests__/config/sharing-package.test.ts`), for a checked ZIP and for the checked copy
 * of one document (ADR-0060 §6). It uses `isAvailableAsync` and `shareAsync` only: the package's
 * receiving side contains network code and is forbidden.
 */
import type { DocumentFileType } from '@nordbrise/home-core';
import { isAvailableAsync, shareAsync } from 'expo-sharing';
import { Platform } from 'react-native';

import { pathToFileUri } from '../database/paths';
import { isDocumentCopy, type DocumentCopy } from '../documents/make-document-copy';
import type { CancelSignal } from './backup-service';
import { ShareableZip } from './shareable-zip';

/** The type Android offers a ZIP under; on iOS no type is ever passed (see `openShareDialog`). */
const ZIP_MIME_TYPE = 'application/zip';

/** The same for a document, by what its content was checked as. */
const DOCUMENT_MIME_TYPES = {
  pdf: 'application/pdf',
  image: 'image/jpeg',
} as const satisfies Record<DocumentFileType, string>;

/**
 * The share dialog could not be opened. `message` is fixed, and there is no `cause`: the package
 * puts the native error text into its own, which can name the file's path or URI (ADR-0044).
 */
export class ShareFailedError extends Error {
  override readonly name = 'ShareFailedError';
  readonly code = 'shareFailed';

  constructor() {
    super('the share dialog could not be opened');
  }
}

/**
 * Opens the share dialog for `zip`. It resolves when the dialog closed, which on Android says
 * nothing about whether the target app has read the file yet, so nobody may delete it then.
 *
 * Resolves without opening anything if `signal` is aborted right before the dialog would open.
 *
 * @throws {ShareFailedError} if sharing is not available or the package rejects.
 */
export async function shareZip(
  zip: ShareableZip,
  dialogTitle: string,
  signal?: CancelSignal,
): Promise<void> {
  // The type already asks for it; this also stops a value forced past the type check.
  if (!(zip instanceof ShareableZip)) throw new ShareFailedError();
  await openShareDialog(zip.path, ZIP_MIME_TYPE, dialogTitle, signal);
}

/**
 * Opens the share dialog for `copy`, the checked copy of one document, as `shareZip` does. Call it
 * only after the user confirmed on the document's page that the file leaves Heimro (ADR-0060 §6).
 *
 * @throws {ShareFailedError} as `shareZip`, and for anything `makeDocumentCopy` did not create.
 */
export async function shareDocumentCopy(
  copy: DocumentCopy,
  dialogTitle: string,
  signal?: CancelSignal,
): Promise<void> {
  // As above: never a path, the stored file or several documents.
  if (!isDocumentCopy(copy)) throw new ShareFailedError();
  await openShareDialog(copy.path, DOCUMENT_MIME_TYPES[copy.fileType], dialogTitle, signal);
}

/**
 * For the two checked kinds of file above only; never export it.
 *
 * iOS gets only the title: with a `mimeType` or `UTI` the package may put a second, unencrypted
 * copy of the file into the cache (ADR-0044, fact 9).
 */
async function openShareDialog(
  path: string,
  mimeType: string,
  dialogTitle: string,
  signal: CancelSignal | undefined,
): Promise<void> {
  const options = Platform.OS === 'android' ? { mimeType, dialogTitle } : { dialogTitle };
  let opened: boolean;
  try {
    opened = await isAvailableAsync();
    if (signal?.aborted === true) return;
    if (opened) await shareAsync(pathToFileUri(path), options);
  } catch {
    opened = false;
  }
  if (!opened) throw new ShareFailedError();
}
