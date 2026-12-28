/**
 * What a development log may hold of the start repair and of a restore (ADR-0046 §8, ADR-0025 §6): a
 * fixed `name`, `code` and `step`. Both pass on `error.name`, and their database start passes on raw
 * errors. A foreign or native error can carry any text there, a path or a stored value included,
 * so only the names listed here get through; every other one becomes `Error`.
 */
import { DatabaseError } from '@nordbrise/home-core';

import type { BackupReport } from './backup-service';

/** The `name` logged for every error that is not one of the app's own. */
const OTHER_ERROR_NAME = 'Error';

/** The `code` logged for an error of the database start that is no `DatabaseError`. */
const OTHER_ERROR_CODE = 'error';

/** The step logged for every error of the setup, the handover or the normal database start. */
const DATABASE_START_STEP = 'database-start';

/**
 * The fixed names of the app's own errors and reports that can reach the repair or a restore. A name
 * missing here is only logged as `Error`.
 */
const KNOWN_NAMES: ReadonlySet<string> = new Set([
  // Reports of the repair without an error behind them.
  'RestoreRecoveryRunFailed',
  'RestoreRecoveryRefused',
  'RestoreCheckFailure',
  // Reports of the running restore after its marker (`run-restore.ts`).
  'RestoreStepUnexpectedError',
  'RestoreStartRefused',
  // The same without existing data (`run-restore-without-data.ts`).
  'StagedSchemaNotLatestError',
  'DataNotMissingError',
  'NumberNotInFileError',
  // Reports of the running restore up to its marker, R8 included, without an error behind them.
  'SafetyBackupEstimateIncomplete',
  'RestoreStagingFailure',
  'RestoreStagingKept',
  'RestoreSafetyBackupRefused',
  'SafetyBackupFailure',
  'BackupWarning',
  'FolderFallbackQuestionFailed',
  'DeviceBackupExclusion',
  // Leftover cleanup, staging, checks and safety backup.
  'LeftoverCleanupFailedError',
  'RestoreStagingError',
  'BackupError',
  'BackupArchiveError',
  'NewEntryRefusedError',
  'EntryNotAFileError',
  'KeepMarkNotConfirmedError',
  'BlockedNoteNotReadBackError',
  // Emptying `<cache>/document-out/` (ADR-0060 §8).
  'DocumentCopiesCleanupFailedError',
  'DocumentGrantsRevokeFailedError',
  // Guard, swap, marker and latch.
  'RestoreRecoveryGuardError',
  'RestoreSwapPathRefusedError',
  'RestoredConnectionNotClosedError',
  'RestoreMarkerReadError',
  'RestoreMarkerWriteError',
  'RestoreLatchFailedError',
  'HeaderCutShortError',
  // File adapters.
  'BackupExclusionPathRefusedError',
  'BackupExclusionFailedError',
  'BackupExclusionUnavailableError',
  'FileStatPathRefusedError',
  'FileStatFailedError',
  'FileStatUnavailableError',
  'EntryTypeRefusedError',
  'EntryMissingError',
  'PathRedirectedError',
  'UnexpectedEntryKindError',
  'DirectoryNotEmptyError',
  'DataFolderProtectedError',
  'RenameTargetExistsError',
  'RenameAcrossFoldersError',
  'CreateTargetExistsError',
  'NotARegularFileError',
  'DirectoryListingFailedError',
  'InvalidFileUriError',
  // Database.
  'DatabaseError',
  'RestoredDatabaseEmptyError',
  'RestoredDatabaseNotSetUpError',
  'SnapshotsFolderUnexpectedError',
  'SnapshotRemovalFailedError',
  'UnsupportedDocumentPathError',
  'NoMigratedDatabaseError',
]);

/** `report` with its name replaced unless it is fixed. `code` and `step` always are. */
export function loggableRecoveryReport({ name, code, step }: BackupReport): BackupReport {
  return { name: KNOWN_NAMES.has(name) ? name : OTHER_ERROR_NAME, code, step };
}

/**
 * The report for a raw error of the database start: the fixed code of a `DatabaseError`, never its
 * `cause`, `message` or any other text.
 */
export function databaseStartReport(error: unknown): BackupReport {
  if (error instanceof DatabaseError) {
    return { name: 'DatabaseError', code: error.detail.code, step: DATABASE_START_STEP };
  }
  const name = error instanceof Error ? error.name : OTHER_ERROR_NAME;
  return loggableRecoveryReport({ name, code: OTHER_ERROR_CODE, step: DATABASE_START_STEP });
}

/**
 * The `ReportBackup` of a restore in the running app, with R8 and the note of a blocked restore: logs
 * only what `loggableRecoveryReport` lets through, in development builds only.
 */
export function reportRestoreInDevelopment(report: BackupReport): void {
  if (__DEV__) console.warn('Restore step reported', loggableRecoveryReport(report));
}
