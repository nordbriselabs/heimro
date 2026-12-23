import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { DeviceId, MigratedDatabase } from '@nordbrise/home-core';

import {
  appStartPhase,
  onAppStartPhaseChanged,
  repairBehindNotice,
  startAppOnce,
  type AppStartDeps,
  type AppStartScope,
} from '../../../services/app-start/app-start';
import type { RestoreRecoveryRunResult } from '../../../services/backup/run-restore-recovery';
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

const failedResult = (stoppedByGuard: boolean): RestoreRecoveryRunResult => ({
  status: 'failed',
  failure: stoppedByGuard ? 'crash-guard' : 'P1',
  stoppedByGuard,
  restartRequired: false,
  started: FAILED,
});

let scope: AppStartScope;
let events: string[];
let deps: AppStartDeps;
/** Ends the repair in progress. */
let endRepair: (result: RestoreRecoveryRunResult) => void;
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

    expect(events.slice(2)).toEqual(['data access', 'cleanup', 'housekeeping', 'shows started']);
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
      ['data access', 'cleanup', 'housekeeping'],
    ],
    ['undone', { status: 'undone', started: READY }, ['data access', 'cleanup', 'housekeeping']],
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
