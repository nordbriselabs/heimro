/**
 * Wiring: the questions of `folder-fallback-questions.ts` on the device, as the `questions` of
 * `startLiveRestore`. They are asked while the restore holds the data lock, so nothing here may take it:
 * finding and sharing a manual backup only read. Nothing calls it yet: the button comes with #516.
 */
import { askWithAlert } from '../dialog';
import { reportBackupInDevelopment, type CancelSignal } from './backup-service';
import { createExpoManualBackupFiles } from './expo-backup-steps';
import { shareLiveManualBackup } from './expo-manual-backup';
import {
  createFolderFallbackQuestions,
  type FolderFallbackTextDeps,
} from './folder-fallback-questions';
import { findShareableManualBackups } from './previous-manual-backup';
import type { FolderFallbackQuestions } from './restore-folder-fallback';

/** The questions of one restore; `signal` is its cancel, which `startLiveRestore` gives. */
export function liveFolderFallbackQuestions(
  signal: CancelSignal,
  texts: FolderFallbackTextDeps,
): FolderFallbackQuestions {
  const report = reportBackupInDevelopment;
  return createFolderFallbackQuestions({
    ask: askWithAlert,
    findShareable: () =>
      findShareableManualBackups({ files: createExpoManualBackupFiles(), report })[0] ?? null,
    share: shareLiveManualBackup,
    signal,
    texts,
    report,
  });
}
