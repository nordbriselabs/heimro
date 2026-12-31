/**
 * What the support draft says about a backup that failed or did not start, a restore that failed
 * before the exchange, or a start repair that failed: codes and counts only, never a table, column,
 * path or value (ADR-0012 §9 and §11).
 */
import type { BackupStepsFailure } from '../backup/backup-service';
import type { BlockedBackup } from '../backup/manual-backup';
import type { RestoreFailure } from '../backup/restore-to-marker';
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

/**
 * The diagnosis of a restore that failed before the exchange (#505): its code, its step and what else the
 * failure names by code or count, such as the source; never a cause.
 */
export function failedRestoreDiagnosis({ step, failure }: RestoreFailure): SupportDiagnosis {
  switch (failure.code) {
    case 'snapshot-failed':
    case 'snapshot-damaged':
    case 'backup-too-large': {
      const { details = [], ...diagnosis } = backupFailureDiagnosis(failure);
      return { ...diagnosis, details: [step, ...details] };
    }
    case 'archive-failed':
      return { code: failure.code, details: [step, failure.step, failure.reason] };
    case 'restore-staging-failed':
      return { code: failure.code, details: [failure.step, failure.source] };
    case 'restore-check-failed': {
      const { code, reason, resultCode } = failure;
      return {
        code,
        details: [failure.step, reason, ...(resultCode === null ? [] : [resultCode])],
      };
    }
    case 'backup-corrupted':
      return {
        code: failure.code,
        details: [step, failure.reason],
        counts: { count: failure.count ?? null },
      };
    case 'backup-newer': {
      const { code, formatVersion, schemaVersion } = failure;
      return { code, details: [step], counts: { formatVersion, schemaVersion } };
    }
    case 'backup-migration-failed': {
      const { code, schemaVersion, failedVersion } = failure;
      return { code, details: [step], counts: { schemaVersion, failedVersion } };
    }
    case 'insufficient-storage': {
      const { code, bytesNeeded, bytesAvailable } = failure;
      return { code, details: [step], counts: { bytesNeeded, bytesAvailable } };
    }
    case 'backup-not-recognized':
    case 'restoreMarkerWriteFailed':
      return { code: failure.code, details: [step] };
  }
}

/** The diagnosis of a backup that did not start: the steps of the cleanup that failed. */
export function blockedBackupDiagnosis(blocked: BlockedBackup): SupportDiagnosis | undefined {
  if (blocked.status === 'restart-required') return undefined;
  return { code: blocked.code, details: blocked.failedSteps };
}
