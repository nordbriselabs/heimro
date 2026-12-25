import { describe, expect, it } from '@jest/globals';

import { sessionPurgeSkips } from '../../../services/housekeeping/expo-start-housekeeping';
import {
  createKeptPurgedFilesCounter,
  sessionKeptPurgedFiles,
} from '../../../services/housekeeping/kept-purged-files';
import { resetCountersOfReplacedData } from '../../../services/housekeeping/replaced-data-counters';
import {
  createWalCheckpointMissCounter,
  sessionWalCheckpointMisses,
} from '../../../services/housekeeping/wal-checkpoint-misses';

const AT = 1_795_107_600_000;

describe('resetCountersOfReplacedData (#365)', () => {
  it('drops what speaks of the replaced data, the note not shown yet included', () => {
    sessionKeptPurgedFiles.recordManual(2);
    sessionKeptPurgedFiles.recordAutomatic(3);
    sessionWalCheckpointMisses.record('blocked', AT);

    resetCountersOfReplacedData();

    expect(sessionKeptPurgedFiles.read()).toEqual(createKeptPurgedFilesCounter().read());
    expect(sessionKeptPurgedFiles.takePending()).toBe(0);
    expect(sessionWalCheckpointMisses.read()).toEqual(createWalCheckpointMissCounter().read());
  });

  it('keeps the skips of the clock guard, which speak of the session', () => {
    sessionPurgeSkips.record('clock', AT);

    resetCountersOfReplacedData();

    expect(sessionPurgeSkips.read()).toEqual({ count: 1, lastSkippedAt: AT, lastReason: 'clock' });
  });
});
