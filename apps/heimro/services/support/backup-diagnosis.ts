/**
 * What the support draft says about a backup that failed or did not start, or a start repair that
 * failed: codes and counts only, never a table, column, path or value (ADR-0012 §9 and §11).
 */
import type { BackupStepsFailure } from '../backup/backup-service';
import type { BlockedBackup } from '../backup/manual-backup';
import type { RestoreRecoveryRunFailure } from '../backup/run-restore-recovery';
import type { SupportDiagnosis } from './contact-support';

/** The diagnosis of a failed repair of an interrupted restore (#305), with its step if known. */
export function failedRepairDiagnosis(step: RestoreRecoveryRunFailure | null): SupportDiagnosis {
  const code = 'restore-recovery-failed';
  return step === null ? { code } : { code, details: [step] };
}

/** The diagnosis of a failed backup, by its code. */
export function backupFailureDiagnosis(failure: BackupStepsFailure): SupportDiagnosis {
  switch (failure.code) {
    case 'snapshot-failed': {
      const { code, step, reason } = failure;
      const resultCode = failure.reason === 'error' ? failure.resultCode : null;
      return { code, details: [step, reason, ...(resultCode === null ? [] : [resultCode])] };
    }
    case 'snapshot-damaged':
      return {
        code: failure.code,
        details: [failure.check],
        counts: { count: failure.count },
      };
    case 'backup-too-large':
      return {
        code: failure.code,
        details: [failure.cap],
        counts: { actual: failure.actual, limit: failure.limit },
      };
    case 'insufficient-storage':
    case 'archive-failed':
      return { code: failure.code };
  }
}

/** The diagnosis of a backup that did not start: the steps of the cleanup that failed. */
export function blockedBackupDiagnosis(blocked: BlockedBackup): SupportDiagnosis | undefined {
  if (blocked.status === 'restart-required') return undefined;
  return { code: blocked.code, details: blocked.failedSteps };
}
