import { describe, expect, it } from '@jest/globals';

import type { BackupStepsFailure } from '../../../services/backup/backup-service';
import { MARKER_NOT_WRITTEN } from '../../../services/backup/restore-commit';
import type { RestorePreparationFailure } from '../../../services/backup/restore-preparation';
import { RestoreStagingError } from '../../../services/backup/restore-staging';
import type { RestoreFailure } from '../../../services/backup/restore-to-marker';
import {
  backupFailureDiagnosis,
  blockedBackupDiagnosis,
  failedRepairDiagnosis,
  failedRestoreDiagnosis,
} from '../../../services/support/backup-diagnosis';
import { supportMailUrl, type SupportDiagnosis } from '../../../services/support/contact-support';

describe('failedRepairDiagnosis', () => {
  it('puts the code and the step into the draft, if one is known', () => {
    const body = decodeURIComponent(supportMailUrl(failedRepairDiagnosis('staging-to-data')));

    expect(body).toContain('code: restore-recovery-failed');
    expect(body).toContain('details: staging-to-data');
    expect(failedRepairDiagnosis(null)).toEqual({ code: 'restore-recovery-failed' });
  });
});

const CASES: [string, BackupStepsFailure, SupportDiagnosis][] = [
  [
    'a failed step with its SQLite code',
    { code: 'snapshot-failed', step: 'B2', reason: 'error', resultCode: 'SQLITE_IOERR' },
    { code: 'snapshot-failed', details: ['B2', 'error', 'SQLITE_IOERR'] },
  ],
  [
    'a failed step without one',
    { code: 'snapshot-failed', step: 'B3', reason: 'error', resultCode: null },
    { code: 'snapshot-failed', details: ['B3', 'error'] },
  ],
  [
    'a connection that did not close',
    { code: 'snapshot-failed', step: 'B3', reason: 'not-closed' },
    { code: 'snapshot-failed', details: ['B3', 'not-closed'] },
  ],
  [
    // The table and column stay out of the draft (ADR-0012 §9).
    'damaged data',
    {
      code: 'snapshot-damaged',
      check: 'foreign-key',
      table: 'photo',
      column: 'room_id',
      count: 2,
    },
    { code: 'snapshot-damaged', details: ['foreign-key'], counts: { count: 2 } },
  ],
  [
    'too many files',
    { code: 'backup-too-large', cap: 'entries', actual: 100_002, limit: 100_000 },
    { code: 'backup-too-large', details: ['entries'], counts: { actual: 100_002, limit: 100_000 } },
  ],
  [
    'a failed archive',
    { code: 'archive-failed', step: 'B7', reason: 'error' },
    { code: 'archive-failed' },
  ],
];

describe('backupFailureDiagnosis', () => {
  it.each(CASES)('names codes and counts only: %s', (_case, failure, diagnosis) => {
    expect(backupFailureDiagnosis(failure)).toEqual(diagnosis);
  });
});

const before = (failure: RestorePreparationFailure): RestoreFailure => ({ step: 'R1-R7', failure });
const safety = (failure: BackupStepsFailure): RestoreFailure => ({
  step: 'R8',
  failure,
  unreadable: null,
  restartFirst: false,
});

const RESTORE_CASES: [string, RestoreFailure, SupportDiagnosis][] = [
  [
    'step and source of the staging',
    before(new RestoreStagingError('R2', 'picked-file', new Error('/cache/Mein Haus.zip')).detail),
    { code: 'restore-staging-failed', details: ['R2', 'picked-file'] },
  ],
  [
    'a failed check with its SQLite code',
    before({
      code: 'restore-check-failed',
      step: 'R5',
      reason: 'error',
      resultCode: 'SQLITE_IOERR',
    }),
    { code: 'restore-check-failed', details: ['R5', 'error', 'SQLITE_IOERR'] },
  ],
  [
    'a failed check without one',
    before({ code: 'restore-check-failed', step: 'R7', reason: 'error', resultCode: null }),
    { code: 'restore-check-failed', details: ['R7', 'error'] },
  ],
  [
    'a corrupted backup, without table and column',
    before({ code: 'backup-corrupted', reason: 'enum', table: 'photo', column: 'stage', count: 2 }),
    { code: 'backup-corrupted', details: ['R1-R7', 'enum'], counts: { count: 2 } },
  ],
  [
    'a corrupted backup without a count',
    before({ code: 'backup-corrupted', reason: 'hash' }),
    { code: 'backup-corrupted', details: ['R1-R7', 'hash'], counts: { count: null } },
  ],
  [
    'a newer backup',
    before({ code: 'backup-newer', formatVersion: 2, schemaVersion: 9, appVersion: '2.0.0' }),
    {
      code: 'backup-newer',
      details: ['R1-R7'],
      counts: { formatVersion: 2, schemaVersion: 9 },
    },
  ],
  [
    'a failed migration',
    before({ code: 'backup-migration-failed', schemaVersion: 3, failedVersion: 4 }),
    {
      code: 'backup-migration-failed',
      details: ['R1-R7'],
      counts: { schemaVersion: 3, failedVersion: 4 },
    },
  ],
  [
    'too little storage',
    before({ code: 'insufficient-storage', bytesNeeded: 5, bytesAvailable: null }),
    {
      code: 'insufficient-storage',
      details: ['R1-R7'],
      counts: { bytesNeeded: 5, bytesAvailable: null },
    },
  ],
  [
    'no backup',
    before({ code: 'backup-not-recognized' }),
    { code: 'backup-not-recognized', details: ['R1-R7'] },
  ],
  [
    'a safety backup',
    safety({ code: 'snapshot-failed', step: 'B3', reason: 'not-closed' }),
    { code: 'snapshot-failed', details: ['R8', 'B3', 'not-closed'] },
  ],
  [
    'the archive of a safety backup',
    safety({ code: 'archive-failed', step: 'B6', reason: 'file-changed' }),
    { code: 'archive-failed', details: ['R8', 'B6', 'file-changed'] },
  ],
  [
    'the marker, without the folders',
    {
      step: 'R9',
      failure: MARKER_NOT_WRITTEN,
      protection: { missingFiles: 0, protectedFolders: ['/documents/backups/1'], warnings: [] },
    },
    { code: 'restoreMarkerWriteFailed', details: ['R9'] },
  ],
];

describe('failedRestoreDiagnosis', () => {
  it.each(RESTORE_CASES)('names code, step and source only: %s', (_case, failure, diagnosis) => {
    expect(failedRestoreDiagnosis(failure)).toEqual(diagnosis);

    const body = decodeURIComponent(supportMailUrl(failedRestoreDiagnosis(failure)));
    expect(body).toContain(`code: ${diagnosis.code}`);
    expect(body).toContain(`details: ${(diagnosis.details ?? []).join(', ')}`);
    expect(body).not.toMatch(/Mein Haus|photo|stage|documents/);
  });
});

describe('blockedBackupDiagnosis', () => {
  it('lists the failed steps of the cleanup, and has nothing to say before a restart', () => {
    expect(
      blockedBackupDiagnosis({
        status: 'cleanup-failed',
        code: 'leftoverCleanupFailed',
        failedSteps: ['backup-work', 'pending-zip'],
      }),
    ).toEqual({ code: 'leftoverCleanupFailed', details: ['backup-work', 'pending-zip'] });
    expect(blockedBackupDiagnosis({ status: 'restart-required' })).toBeUndefined();
  });
});
