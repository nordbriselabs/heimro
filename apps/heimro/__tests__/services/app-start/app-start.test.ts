import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { DeviceId, MigratedDatabase } from '@nordbrise/home-core';

import {
  appStartPhase,
  forgetRepairResult,
  noteRestoreStarted,
  onAppStartPhaseChanged,
  repairBehindNotice,
  repairProblem,
  retryRepairBehindNotice,
  showRepairResult,
  startAppOnce,
  type AppStartDeps,
  type AppStartScope,
  type RepairResult,
} from '../../../services/app-start/app-start';
import type {
  RestoreRecoveryRetryResult,
  RestoreRecoveryRunResult,
} from '../../../services/backup/run-restore-recovery';
import type { StartedDatabase } from '../../../services/database/start-database';

const READY: StartedDatabase = {
  status: {
    kind: 'ready',
    database: {} as MigratedDatabase,
    deviceId: '019a0000-0000-7000-8000-0000000000aa' as DeviceId,
    snapshotPath: null,
  },
  connection: null,
  dataFolder: 'ready',
};
const FAILED: StartedDatabase = {
  status: {
    kind: 'failed',
    reason: 'restore-recovery-failed',
    restartRequired: false,
    storageFull: false,
    bytesNeeded: null,
  },
  connection: null,
  dataFolder: 'unexpected',
};

const UNDONE = { status: 'undone', entriesAside: false } as const;

const failedResult = (stoppedByGuard: boolean): RestoreRecoveryRunResult => ({
  status: 'failed',
  failure: stoppedByGuard ? 'crash-guard' : 'delete-marker',
  stoppedByGuard,
  restartRequired: false,
  started: FAILED,
});

let scope: AppStartScope;
let events: string[];
let deps: AppStartDeps;
/** Ends the repair in progress. */
let endRepair: (result: RestoreRecoveryRunResult) => void;
/** Ends the retry in progress. */
let endRetry: (result: RestoreRecoveryRetryResult) => void;
let noticeDrawn: Promise<void> | undefined;

/** A `deps` function that notes its call. */
const noting = (event: string) => () => void events.push(event);

function withNeed(need: ReturnType<AppStartDeps['recoveryNeed']>): AppStartDeps {
  return {
    ...deps,
    recoveryNeed: () => {
      events.push('asked');
      return need;
    },
  };
}

beforeEach(() => {
  scope = {};
  events = [];
  noticeDrawn = undefined;
  deps = {
    recoveryNeed: () => 'not-needed',
    holdUnopenedStart: noting('held an unopened start'),
    runRepair: (drawn) => {
      events.push('repair');
      noticeDrawn = drawn;
      return new Promise((resolve) => (endRepair = resolve));
    },
    retryRepair: (drawn) => {
      events.push('retry');
      noticeDrawn = drawn;
      return new Promise((resolve) => (endRetry = resolve));
    },
    resetCountersOfReplacedData: noting('counters'),
    renewDataAccess: noting('data access'),
    requestStartCleanup: noting('cleanup'),
    requestStartHousekeeping: noting('housekeeping'),
  };
});

describe('startAppOnce', () => {
  it('starts without a repair in one synchronous step, and shows the screens at once', () => {
    startAppOnce(withNeed('not-needed'), scope);

    expect(events).toEqual(['asked', 'data access', 'cleanup', 'housekeeping']);
    expect(appStartPhase(scope)).toEqual({ kind: 'started' });
  });

  it('opens nothing if nobody knows whether a repair is needed', () => {
    startAppOnce(withNeed('unknown'), scope);

    // The held start comes first: the data access would open the database over an empty slot.
    // No housekeeping: it would use up the one request of this runtime.
    expect(events).toEqual(['asked', 'held an unopened start', 'data access', 'cleanup']);
    expect(appStartPhase(scope)).toEqual({ kind: 'started' });
  });

  it('requests only the repair if one is needed, and everything else after it, in order', async () => {
    startAppOnce(withNeed('needed'), scope);

    expect(events).toEqual(['asked', 'repair']);
    expect(appStartPhase(scope).kind).toBe('repairing');
    const changed = jest.fn(() => void events.push(`shows ${appStartPhase(scope).kind}`));
    onAppStartPhaseChanged(changed, scope);

    endRepair({ status: 'restored', started: READY });
    await scope.__nordbriseHeimroAppStart?.repair;

    // The counters first (#365): a screen built anew takes the pending note at once.
    expect(events.slice(2)).toEqual([
      'counters',
      'data access',
      'cleanup',
      'housekeeping',
      'shows started',
    ]);
  });

  it.each(['not-needed', 'needed', 'unknown'] as const)(
    'runs once per runtime, also for a module that Fast Refresh re-ran (%s)',
    (need) => {
      startAppOnce(withNeed(need), scope);
      const once = [...events];

      jest.isolateModules(() => {
        const again = jest.requireActual<typeof import('../../../services/app-start/app-start')>(
          '../../../services/app-start/app-start',
        );
        again.startAppOnce(withNeed(need), scope);
        expect(again.appStartPhase(scope)).toBe(appStartPhase(scope));
      });

      expect(events).toEqual(once);
    },
  );

  it('uses the globalThis slot when no scope is given', () => {
    try {
      startAppOnce(withNeed('needed'));

      expect(globalThis.__nordbriseHeimroAppStart?.phase).toBe(appStartPhase());
      expect(appStartPhase().kind).toBe('repairing');
    } finally {
      globalThis.__nordbriseHeimroAppStart = undefined;
    }
  });
});

describe('retryRepairBehindNotice and repairProblem (#305)', () => {
  /** A start that failed after the repair, for a reason of its own. */
  const failedStart = (restartRequired: boolean): StartedDatabase => ({
    ...FAILED,
    status: {
      kind: 'failed',
      reason: 'rollback-failed',
      restartRequired,
      storageFull: false,
      bytesNeeded: null,
    },
  });
  const problem = (held: StartedDatabase | undefined) => repairProblem(held?.status, scope);

  async function failFirst(result: RestoreRecoveryRunResult): Promise<void> {
    const repair = repairBehindNotice(deps, scope);
    endRepair(result);
    await repair;
    events = [];
  }

  async function retryEndsWith(result: RestoreRecoveryRetryResult): Promise<void> {
    const retry = retryRepairBehindNotice(deps, scope);
    endRetry(result);
    await retry;
  }

  it('says nothing without a repair, unless the slot holds a failed one', () => {
    expect(problem(undefined)).toBeNull();
    expect(problem(READY)).toBeNull();
    expect(problem(failedStart(true))).toBeNull();
    expect(problem(FAILED)).toEqual({ kind: 'failed', failure: null });
  });

  it('runs the retry behind a new notice; a second tap starts nothing', async () => {
    await failFirst(failedResult(false));
    expect(problem(FAILED)).toEqual({ kind: 'failed', failure: 'delete-marker' });

    const first = retryRepairBehindNotice(deps, scope);
    const second = retryRepairBehindNotice(deps, scope);
    expect(events).toEqual(['retry']);
    expect(appStartPhase(scope).kind).toBe('repairing');
    endRetry({ status: 'restored', started: READY });
    await Promise.all([first, second]);

    expect(events).toEqual(['retry', 'counters', 'data access', 'cleanup', 'housekeeping']);
    expect(appStartPhase(scope).kind).toBe('started');
    expect(problem(READY)).toBeNull();
  });

  it('joins the automatic run, and can be used again after it', async () => {
    const automatic = repairBehindNotice(deps, scope);
    const tap = retryRepairBehindNotice(deps, scope);
    endRepair(failedResult(true));
    await Promise.all([automatic, tap]);

    expect(events).toEqual(['repair', 'data access']);
    expect(problem(FAILED)).toEqual({ kind: 'failed', failure: 'crash-guard' });
    void retryRepairBehindNotice(deps, scope);
    expect(events).toEqual(['repair', 'data access', 'retry']);
  });

  it('reads the required restart from the result, whatever the slot holds later', async () => {
    await failFirst({
      status: 'failed',
      failure: 'start-refused',
      stoppedByGuard: false,
      restartRequired: true,
      started: failedStart(false),
    });

    const expected = { kind: 'restart-required', failure: 'start-refused' };
    for (const held of [failedStart(false), FAILED, READY]) expect(problem(held)).toEqual(expected);
    await retryRepairBehindNotice(deps, scope);
    expect(events).toEqual([]);
  });

  it('leaves a start that was refused without a required restart to safe mode', async () => {
    await failFirst({
      status: 'failed',
      failure: 'start-refused',
      stoppedByGuard: false,
      restartRequired: false,
      started: failedStart(false),
    });

    expect(problem(failedStart(false))).toBeNull();
  });

  it('asks for a restart if the retry found that one is required, also in the slot only', async () => {
    const locked: StartedDatabase = {
      ...FAILED,
      status: { ...failedStart(true).status, reason: 'restore-recovery-failed' } as const,
    } as StartedDatabase;
    expect(problem(locked)).toEqual({ kind: 'restart-required', failure: null });
    await failFirst(failedResult(false));

    await retryEndsWith({
      status: 'not-started',
      reason: 'restart-required',
      started: failedStart(true),
    });

    expect(events).toEqual(['retry', 'data access']);
    expect(problem(failedStart(true))).toEqual({
      kind: 'restart-required',
      failure: 'delete-marker',
    });
  });

  it.each<[string, StartedDatabase | undefined, readonly string[]]>([
    ['a ready start', READY, ['retry', 'data access', 'housekeeping']],
    // Handing out a data access over an empty slot would open the database.
    ['nothing', undefined, ['retry']],
  ])('with nothing to repair, reads the slot again: %s', async (_label, started, expected) => {
    await failFirst(failedResult(true));

    await retryEndsWith({ status: 'not-started', reason: 'no-failed-repair', started });

    expect(events).toEqual(expected);
    expect(problem(started)).toBeNull();
    expect(appStartPhase(scope).kind).toBe('started');
  });
});

describe('showRepairResult (#305, ADR-0046 §6)', () => {
  const show = jest.fn((result: RepairResult) => void events.push(`shows ${result}`));
  const recordShown = jest.fn(() => void events.push('recorded'));

  async function repairEndsWith(result: RestoreRecoveryRunResult): Promise<void> {
    const repair = repairBehindNotice(deps, scope);
    endRepair(result);
    await repair;
    events = [];
  }

  const showNow = (held: StartedDatabase | undefined): void =>
    showRepairResult(held?.status, { show, recordShown }, scope);

  it.each<[RepairResult, RestoreRecoveryRunResult]>([
    ['restored', { status: 'restored', started: READY }],
    ['undone', { ...UNDONE, started: READY }],
    ['undoneEntriesAside', { status: 'undone', entriesAside: true, started: READY }],
  ])('shows "%s" once, then records it', async (shown, result) => {
    await repairEndsWith(result);

    showNow(READY);
    showNow(READY);

    expect(events).toEqual([`shows ${shown}`, 'recorded']);
  });

  it.each(['not-needed', 'repaired'] as const)('shows nothing after "%s"', async (status) => {
    showNow(READY);
    await repairEndsWith({ status, started: READY });
    showNow(READY);

    expect(events).toEqual([]);
  });

  it.each(['not-needed', 'repaired'] as const)(
    'keeps a result that waits over a later "%s"',
    async (status) => {
      await repairEndsWith({ status: 'restored', started: FAILED });
      await repairEndsWith({ status, started: READY });

      showNow(READY);

      expect(events).toEqual(['shows restored', 'recorded']);
    },
  );

  it('keeps the result until the database is open', async () => {
    await repairEndsWith({ ...UNDONE, started: FAILED });
    showNow(FAILED);
    showNow(undefined);
    expect(events).toEqual([]);

    showNow(READY);

    expect(events).toEqual(['shows undone', 'recorded']);
  });

  describe('a restore that had no data to replace (ADR-0057 §3)', () => {
    const WITHOUT_DATA: StartedDatabase = {
      ...FAILED,
      status: { ...FAILED.status, reason: 'data-folder-unexpected' } as StartedDatabase['status'],
    };
    const UNDONE_WITHOUT_DATA = { ...UNDONE, noEarlierData: true } as const;

    it.each<[RepairResult, boolean]>([
      ['undoneNoEarlierData', false],
      ['undoneNoEarlierDataEntriesAside', true],
    ])('shows "%s" although no database is open', async (shown, entriesAside) => {
      await repairEndsWith({ ...UNDONE_WITHOUT_DATA, entriesAside, started: WITHOUT_DATA });

      showNow(WITHOUT_DATA);
      showNow(WITHOUT_DATA);

      expect(events).toEqual([`shows ${shown}`, 'recorded']);
    });

    it('shows it over an open database as well', async () => {
      await repairEndsWith({ ...UNDONE_WITHOUT_DATA, started: READY });

      showNow(READY);

      expect(events).toEqual(['shows undoneNoEarlierData', 'recorded']);
    });

    it('waits while the start failed for another reason, or the repair did', async () => {
      await repairEndsWith({ ...UNDONE_WITHOUT_DATA, started: FAILED });

      showNow(FAILED);
      showNow({
        ...FAILED,
        status: { ...FAILED.status, reason: 'unexpected' } as StartedDatabase['status'],
      });
      showNow(undefined);

      expect(events).toEqual([]);
    });

    it('keeps every other result until the database is open', async () => {
      await repairEndsWith({ ...UNDONE, started: WITHOUT_DATA });
      showNow(WITHOUT_DATA);
      expect(events).toEqual([]);
      await repairEndsWith({ status: 'restored', started: WITHOUT_DATA });
      showNow(WITHOUT_DATA);

      expect(events).toEqual([]);
    });
  });

  it('forgets it if a later repair fails', async () => {
    await repairEndsWith({ status: 'restored', started: FAILED });
    await repairEndsWith(failedResult(false));

    showNow(READY);

    expect(events).toEqual([]);
  });

  it('forgets it if a running restore replaced the data it speaks of (#367)', async () => {
    await repairEndsWith({ ...UNDONE, started: FAILED });

    forgetRepairResult(scope);
    showNow(READY);

    expect(events).toEqual([]);
  });

  it('tells of entries aside by the notice, never that a restore was undone (#500)', async () => {
    await repairEndsWith({ ...UNDONE, started: FAILED });

    await repairEndsWith({ status: 'entries-aside', started: READY });
    showNow(READY);

    expect(events).toEqual([]);
    expect(scope.__nordbriseHeimroRestoreNotice?.pending).toBe('earlier-entries-aside');
  });

  describe('after a new restore started in this runtime (#367)', () => {
    const notice = () => scope.__nordbriseHeimroRestoreNotice?.pending ?? null;
    const REPAIRED = { status: 'repaired', started: READY } as const;

    it('no longer says that the earlier backup was restored', async () => {
      await repairEndsWith({ status: 'restored', started: FAILED });

      noteRestoreStarted(scope);
      showNow(READY);

      expect(events).toEqual([]);
    });

    it('keeps an earlier "undone", which stays true if the new one changes nothing', async () => {
      await repairEndsWith({ ...UNDONE, started: FAILED });

      noteRestoreStarted(scope);
      showNow(READY);

      expect(events).toEqual(['shows undone', 'recorded']);
    });

    // The backup's data can have won, so nobody may say that the data before is back.
    it.each([{}, { noEarlierData: true }] as const)('drops it if "repaired": %j', async (data) => {
      await repairEndsWith({ ...UNDONE, ...data, started: FAILED });
      noteRestoreStarted(scope);

      await repairEndsWith(REPAIRED);
      showNow(READY);

      expect(events).toEqual([]);
      expect(notice()).toBeNull();
    });

    it('drops only results from before that restore', async () => {
      noteRestoreStarted(scope);
      await repairEndsWith({ ...UNDONE, started: FAILED });

      await repairEndsWith(REPAIRED);
      showNow(READY);

      expect(events).toEqual(['shows undone', 'recorded']);
    });

    describe.each([{}, { noEarlierData: true }] as const)('with entries aside: %j', (data) => {
      beforeEach(async () => {
        await repairEndsWith({ status: 'undone', entriesAside: true, ...data, started: FAILED });
        noteRestoreStarted(scope);
      });

      it.each<[string, () => Promise<void> | void]>([
        ['repaired', () => repairEndsWith(REPAIRED)],
        ['failed', () => repairEndsWith(failedResult(false))],
        ['restored by the repair', () => repairEndsWith({ status: 'restored', started: READY })],
        ['undone by the repair', () => repairEndsWith({ ...UNDONE, started: READY })],
        ['restored', () => forgetRepairResult(scope)],
      ])('still tells of them once it ended %s', async (_label, end) => {
        await end();

        expect(notice()).toBe('earlier-entries-aside');
      });

      it('tells of them only once if the new result names some as well', async () => {
        await repairEndsWith({ status: 'undone', entriesAside: true, started: READY });
        showNow(READY);

        expect(events).toEqual(['shows undoneEntriesAside', 'recorded']);
        expect(notice()).toBeNull();
      });
    });
  });

  it('shows no result while only a restart helps', async () => {
    await repairEndsWith({ status: 'restored', started: FAILED });
    const retry = retryRepairBehindNotice(deps, scope);
    endRetry({ status: 'not-started', reason: 'restart-required', started: FAILED });
    await retry;
    events = [];

    showNow(READY);

    expect(events).toEqual([]);
  });

  it('records nothing if showing it fails', async () => {
    await repairEndsWith({ ...UNDONE, started: READY });
    show.mockImplementationOnce(() => {
      throw new Error('no window');
    });

    expect(() => showNow(READY)).toThrow('no window');
    expect(events).toEqual([]);
  });
});

describe('repairBehindNotice', () => {
  it('lets the repair wait for the notice of this attempt', async () => {
    const drawn = jest.fn();
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      const repair = repairBehindNotice(deps, scope);
      void noticeDrawn?.then(drawn);
      await Promise.resolve();
      expect(drawn).toHaveBeenCalledTimes(attempt - 1);

      const phase = appStartPhase(scope);
      if (phase.kind !== 'repairing') throw new Error('expected the notice');
      phase.noticeDrawn();
      await Promise.resolve();
      expect(drawn).toHaveBeenCalledTimes(attempt);

      endRepair(failedResult(false));
      await repair;
    }
  });

  it.each<[string, RestoreRecoveryRunResult, readonly string[]]>([
    [
      'restored',
      { status: 'restored', started: READY },
      ['counters', 'data access', 'cleanup', 'housekeeping'],
    ],
    // The restored data can have won without a readable marker (#365).
    [
      'repaired',
      { status: 'repaired', started: READY },
      ['counters', 'data access', 'cleanup', 'housekeeping'],
    ],
    [
      'ended with entries aside, over data that may be restored (#500)',
      { status: 'entries-aside', started: READY },
      ['counters', 'data access', 'cleanup', 'housekeeping'],
    ],
    // From here on the data are the same, so the counters stay (#365).
    ['undone', { ...UNDONE, started: READY }, ['data access', 'cleanup', 'housekeeping']],
    [
      'finished, but the database did not open',
      { status: 'not-needed', started: FAILED },
      ['data access', 'cleanup'],
    ],
    ['failed', failedResult(false), ['data access', 'cleanup']],
    // ADR-0046 §2: the cleanup would load the module that may have crashed.
    ['stopped by the crash guard', failedResult(true), ['data access']],
  ])('after a repair that was %s, requests only what may run', async (_label, result, expected) => {
    const repair = repairBehindNotice(deps, scope);
    endRepair(result);

    expect(await repair).toBe(result);

    expect(events).toEqual(['repair', ...expected]);
    expect(appStartPhase(scope)).toEqual({ kind: 'started' });
  });

  it('is joined by a call while it runs', async () => {
    const first = repairBehindNotice(deps, scope);
    const phase = appStartPhase(scope);

    expect(repairBehindNotice(deps, scope)).toBe(first);

    expect(events).toEqual(['repair']);
    expect(appStartPhase(scope)).toBe(phase);
  });

  it('tells no listener that unsubscribed', () => {
    const listener = jest.fn();
    onAppStartPhaseChanged(listener, scope)();

    void repairBehindNotice(deps, scope);

    expect(listener).not.toHaveBeenCalled();
  });
});
