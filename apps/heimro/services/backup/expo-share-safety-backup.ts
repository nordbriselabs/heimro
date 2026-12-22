/**
 * Wiring: shares the one-time copy of a safety backup on the device (ADR-0044). Apart from
 * `expo-safety-backup-copy.ts`, which the start cleanup imports: the app start must not load
 * `expo-sharing`.
 */
import { i18n } from '../../i18n';
import { loadStoredFileStat } from '../../modules/stored-file-stat';
import type { CancelSignal } from './backup-service';
import { createExpoLeftoverFiles } from './expo-leftover-files';
import { shareZip } from './expo-share-zip';
import { createExpoSupportDataFiles } from './expo-support-data';
import { ShareableZip } from './shareable-zip';

/**
 * Opens the share dialog for the copy at `zipPath`, after checking its ZIP end. Opens nothing once
 * `signal` is aborted: the user left the screen, so the copy is being deleted.
 *
 * @throws {ZipNotShareableError} if it is no finished copy, `safety.zip` and `pending.zip` included.
 * @throws {ShareFailedError} if the dialog could not be opened.
 */
export async function shareLiveSafetyBackupCopy(
  zipPath: string,
  signal: CancelSignal,
): Promise<void> {
  if (signal.aborted) return;
  const { cacheDirectory, fileStat } = createExpoSupportDataFiles();
  const { readEnd } = createExpoLeftoverFiles(loadStoredFileStat);
  const zip = ShareableZip.ofSafetyBackupCopy({ cacheDirectory, fileStat, readEnd }, zipPath);
  await shareZip(zip, i18n.t('backup.shareDialogTitle'), signal);
}
