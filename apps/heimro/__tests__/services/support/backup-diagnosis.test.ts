import { describe, expect, it } from '@jest/globals';

import type { BackupStepsFailure } from '../../../services/backup/backup-service';
import {
  backupFailureDiagnosis,
  blockedBackupDiagnosis,
  failedRepairDiagnosis,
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
