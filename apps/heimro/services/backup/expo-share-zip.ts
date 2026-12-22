/**
 * Adapter: the system's share dialog over `expo-sharing`, the only file that imports the package
 * (ADR-0044; `__tests__/config/sharing-package.test.ts`). It uses `isAvailableAsync` and
 * `shareAsync` only: the package's receiving side contains network code and is forbidden.
 */
import { isAvailableAsync, shareAsync } from 'expo-sharing';
import { Platform } from 'react-native';

import { pathToFileUri } from '../database/paths';
import type { CancelSignal } from './backup-service';
import { ShareableZip } from './shareable-zip';

/** The type Android offers the file under; on iOS it is never passed (see `shareZip`). */
const ZIP_MIME_TYPE = 'application/zip';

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
 * iOS gets only the title: with a `mimeType` or `UTI` the package may put a second, unencrypted
 * copy of the backup into the cache (ADR-0044, fact 9).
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
  const options =
    Platform.OS === 'android' ? { mimeType: ZIP_MIME_TYPE, dialogTitle } : { dialogTitle };
  let opened: boolean;
  try {
    opened = await isAvailableAsync();
    if (signal?.aborted === true) return;
    if (opened) await shareAsync(pathToFileUri(zip.path), options);
  } catch {
    opened = false;
  }
  if (!opened) throw new ShareFailedError();
}
