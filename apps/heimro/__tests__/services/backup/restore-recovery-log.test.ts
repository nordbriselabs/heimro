import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { BackupError, DatabaseError } from '@nordbrise/home-core';

import {
  BackupExclusionFailedError,
  BackupExclusionPathRefusedError,
  BackupExclusionUnavailableError,
} from '../../../modules/backup-exclusion';
import {
  FileStatFailedError,
  FileStatPathRefusedError,
  FileStatUnavailableError,
  RestoreLatchFailedError,
} from '../../../modules/stored-file-stat';
import { BackupArchiveError } from '../../../services/backup/backup-archive';
import {
  EntryMissingError,
  EntryNotAFileError,
  EntryTypeRefusedError,
  PathRedirectedError,
} from '../../../services/backup/entry-errors';
import { NewEntryRefusedError } from '../../../services/backup/expo-backup-steps';
import {
  DataFolderProtectedError,
  DirectoryNotEmptyError,
  UnexpectedEntryKindError,
} from '../../../services/backup/expo-leftover-files';
import { CreateTargetExistsError } from '../../../services/backup/expo-restore-swap-files';
import { RestoredDatabaseEmptyError } from '../../../services/backup/expo-restored-database';
import { LeftoverCleanupFailedError } from '../../../services/backup/leftover-cleanup';
import { KeepMarkNotConfirmedError } from '../../../services/backup/manual-backup-protection';
import { MARKER_NOT_WRITTEN } from '../../../services/backup/restore-commit';
import { RestoreMarkerReadError } from '../../../services/backup/restore-marker';
import { HeaderCutShortError } from '../../../services/backup/restore-number';
import { RestoreRecoveryGuardError } from '../../../services/backup/restore-recovery-guard';
import {
  databaseStartReport,
  loggableRecoveryReport,
  reportRestoreInDevelopment,
} from '../../../services/backup/restore-recovery-log';
import { RestoreStagingError } from '../../../services/backup/restore-staging';
import {
  RestoredConnectionNotClosedError,
  RestoreSwapPathRefusedError,
} from '../../../services/backup/restore-swap';
import {
  RestoredDatabaseNotSetUpError,
  SnapshotsFolderUnexpectedError,
} from '../../../services/database/start-after-restore';
import {
  DocumentCopiesCleanupFailedError,
  DocumentGrantsRevokeFailedError,
} from '../../../services/documents/document-copies';

const report = (name: string) => ({ name, code: 'restoreSwapStepFailed', step: 'P1' });

describe('loggableRecoveryReport', () => {
  it.each([
    new RestoreRecoveryGuardError('guard-write'),
    new RestoreSwapPathRefusedError('redirected'),
    new RestoredConnectionNotClosedError(),
    new RestoreMarkerReadError('read', null),
    new HeaderCutShortError(),
    new FileStatPathRefusedError(),
    new FileStatFailedError('lstat', null),
    new FileStatUnavailableError(),
    new EntryTypeRefusedError(),
    new EntryMissingError(),
    new PathRedirectedError(),
    new UnexpectedEntryKindError('file'),
    new DirectoryNotEmptyError(),
    new DataFolderProtectedError(),
    new CreateTargetExistsError(),
    new RestoredDatabaseEmptyError(),
    new SnapshotsFolderUnexpectedError(),
    new DatabaseError({ code: 'rollback-failed' }),
    // R0 to R9 of a restore (#366).
    new LeftoverCleanupFailedError('restore-staging', null),
    new RestoreStagingError('R1', 'internal', null),
    new BackupError({ code: 'backup-corrupted', reason: 'hash' }),
    new BackupArchiveError({ code: 'archive-failed', step: 'B8', reason: 'error' }),
    new NewEntryRefusedError(),
    new EntryNotAFileError(),
    new KeepMarkNotConfirmedError(),
    new RestoreLatchFailedError('release'),
    new BackupExclusionPathRefusedError(),
    new BackupExclusionFailedError('set', null),
    new BackupExclusionUnavailableError(),
    // Emptying `<cache>/document-out/` (ADR-0060 §8).
    new DocumentCopiesCleanupFailedError(),
    new DocumentGrantsRevokeFailedError(),
  ])('keeps the name of $name', ({ name }) => {
    expect(loggableRecoveryReport(report(name))).toEqual(report(name));
  });

  it.each([
    'RestoreRecoveryRunFailed',
    'RestoreRecoveryRefused',
    'RestoreCheckFailure',
    // R0 to R9 of a restore (#366).
    'SafetyBackupEstimateIncomplete',
    'RestoreStagingFailure',
    'RestoreStagingKept',
    'RestoreSafetyBackupRefused',
    'SafetyBackupFailure',
    'BackupWarning',
    'FolderFallbackQuestionFailed',
    'DeviceBackupExclusion',
    'BlockedNoteNotReadBackError',
    MARKER_NOT_WRITTEN.name,
  ])('keeps %s, which no error stands behind', (name) => {
    expect(loggableRecoveryReport(report(name))).toEqual(report(name));
  });

  it.each(['/private/secret/home.db', 'string', 'TypeError', ''])(
    'replaces a foreign name (%s)',
    (name) => {
      expect(loggableRecoveryReport(report(name))).toEqual(report('Error'));
    },
  );
});

describe('reportRestoreInDevelopment', () => {
  const globals = globalThis as { __DEV__?: boolean };
  const development = globals.__DEV__;

  afterEach(() => {
    globals.__DEV__ = development;
    jest.restoreAllMocks();
  });

  it('logs only the fixed identifiers, and nothing in a release build', () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);

    reportRestoreInDevelopment(report('/private/secret/home.db'));
    expect(warn.mock.calls).toEqual([['Restore step reported', report('Error')]]);

    globals.__DEV__ = false;
    reportRestoreInDevelopment(report('RestoreCheckFailure'));
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe('databaseStartReport', () => {
  it.each<[string, unknown, string, string]>([
    [
      'a DatabaseError',
      new DatabaseError({ code: 'rollback-failed' }),
      'DatabaseError',
      'rollback-failed',
    ],
    [
      'an error of the handover',
      new RestoredDatabaseNotSetUpError(),
      'RestoredDatabaseNotSetUpError',
      'error',
    ],
    ['a driver error', new Error('INSERT INTO property VALUES (secret)'), 'Error', 'error'],
    ['a thrown text', '/private/secret', 'Error', 'error'],
  ])('holds only fixed identifiers for %s', (_label, error, name, code) => {
    expect(databaseStartReport(error)).toEqual({ name, code, step: 'database-start' });
  });
});
