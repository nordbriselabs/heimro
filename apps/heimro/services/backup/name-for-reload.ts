/**
 * The name on the device for a restart latch that stays held (ADR-0046 §5). After a JavaScript reload
 * the start asks the latch only if a name leads to a run of the repair (`restoreRecoveryNeed`). A
 * restore or repair that ended has deleted its markers, and a delete that reported an error can have
 * landed too. So the running restore (`run-restore.ts`) and the start repair
 * (`run-restore-recovery.ts`) call this at each end that keeps the latch.
 *
 * Without a marker `restore-check.started` says only that a connection may be open. The leftover cleanup
 * keeps it while the database slot names a connection that could not be closed. After a real restart the
 * latch is free, the repair finds nothing to do, and the cleanup deletes the file.
 */
import type { ReportBackup } from './backup-service';
import { databaseStartReport } from './restore-recovery-log';
import { restorePaths, type RestoreSwapFiles } from './restore-steps';

/**
 * Creates `restore-check.started` if nothing sits there. Never throws unless `report` does: a failure
 * is only reported, with fixed names.
 */
export function leaveNameForReload(
  files: Pick<RestoreSwapFiles, 'documentDirectory' | 'fileStat' | 'createEmptyFile'>,
  report: ReportBackup,
): void {
  try {
    const { checkStarted } = restorePaths(files.documentDirectory);
    if (files.fileStat.lstat(checkStarted) === null) files.createEmptyFile(checkStarted);
  } catch (error) {
    report({ ...databaseStartReport(error), step: 'name-for-reload' });
  }
}
