import { describe, expect, it } from '@jest/globals';
import { DatabaseError } from '@nordbrise/home-core';

import {
  FileStatFailedError,
  FileStatPathRefusedError,
  FileStatUnavailableError,
} from '../../../modules/stored-file-stat';
import {
  EntryMissingError,
  EntryTypeRefusedError,
  PathRedirectedError,
} from '../../../services/backup/entry-errors';
import {
  DataFolderProtectedError,
  DirectoryNotEmptyError,
  UnexpectedEntryKindError,
} from '../../../services/backup/expo-leftover-files';
import { CreateTargetExistsError } from '../../../services/backup/expo-restore-swap-files';
import { RestoredDatabaseEmptyError } from '../../../services/backup/expo-restored-database';
import { RestoreMarkerReadError } from '../../../services/backup/restore-marker';
import { HeaderCutShortError } from '../../../services/backup/restore-number';
import { RestoreRecoveryGuardError } from '../../../services/backup/restore-recovery-guard';
import {
  databaseStartReport,
  loggableRecoveryReport,
} from '../../../services/backup/restore-recovery-log';
import {
  RestoredConnectionNotClosedError,
  RestoreSwapPathRefusedError,
} from '../../../services/backup/restore-swap';
import {
  RestoredDatabaseNotSetUpError,
  SnapshotsFolderUnexpectedError,
} from '../../../services/database/start-after-restore';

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
  ])('keeps the name of $name', ({ name }) => {
    expect(loggableRecoveryReport(report(name))).toEqual(report(name));
  });

  it.each(['RestoreRecoveryRunFailed', 'RestoreRecoveryRefused', 'RestoreCheckFailure'])(
    'keeps %s, which no error stands behind',
    (name) => {
      expect(loggableRecoveryReport(report(name))).toEqual(report(name));
    },
  );

  it.each(['/private/secret/home.db', 'string', 'TypeError', ''])(
    'replaces a foreign name (%s)',
    (name) => {
      expect(loggableRecoveryReport(report(name))).toEqual(report('Error'));
    },
  );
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
