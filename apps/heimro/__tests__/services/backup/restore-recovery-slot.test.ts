/**
 * What a run tells together with the failed runs before it, for a restore that had no data to replace
 * (ADR-0057 §3). The other cases run through the repair itself in `retry-restore-recovery.test.ts`.
 */
import { describe, expect, it } from '@jest/globals';

import type { RestoreRecoveryNews } from '../../../services/backup/restore-recovery';
import {
  joinOrStartRecovery,
  type RestoreRecoveryScope,
} from '../../../services/backup/restore-recovery-slot';
import type { RestoreRecoveryRunResult } from '../../../services/backup/run-restore-recovery';
import type { StartedDatabase } from '../../../services/database/start-database';

const STARTED: StartedDatabase = {
  status: {
    kind: 'failed',
    reason: 'data-folder-unexpected',
    restartRequired: false,
    storageFull: false,
    bytesNeeded: null,
  },
  connection: null,
  dataFolder: 'unexpected',
};

const failedWith = (news: RestoreRecoveryNews): RestoreRecoveryRunResult => ({
  status: 'failed',
  failure: 'staging-aside',
  news,
  stoppedByGuard: false,
  restartRequired: false,
  started: STARTED,
});

const runsEndingWith = async (
  results: readonly RestoreRecoveryRunResult[],
): Promise<RestoreRecoveryRunResult | undefined> => {
  const scope: RestoreRecoveryScope = {};
  let last: RestoreRecoveryRunResult | undefined;
  for (const result of results) last = await joinOrStartRecovery(async () => result, scope);
  return last;
};

describe('the news of a run after failed runs, without earlier data (ADR-0057 §3)', () => {
  const WITHOUT_DATA = { status: 'undone', entriesAside: true, noEarlierData: true } as const;

  it('keeps "no earlier data" of a failed run for the run that finds nothing to do', async () => {
    const result = await runsEndingWith([
      failedWith(WITHOUT_DATA),
      { status: 'not-needed', started: STARTED },
    ]);

    expect(result).toEqual({ ...WITHOUT_DATA, started: STARTED });
  });

  it('says what the later run found if both undid something', async () => {
    const later = { status: 'undone', entriesAside: false } as const;

    expect(
      await runsEndingWith([failedWith(WITHOUT_DATA), { ...later, started: STARTED }]),
    ).toEqual({ status: 'undone', entriesAside: true, started: STARTED });
    expect(
      await runsEndingWith([
        failedWith(later),
        { status: 'undone', entriesAside: false, noEarlierData: true, started: STARTED },
      ]),
    ).toEqual({ status: 'undone', entriesAside: false, noEarlierData: true, started: STARTED });
  });
});
