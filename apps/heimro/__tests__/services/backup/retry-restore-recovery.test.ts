/**
 * "Erneut versuchen" of the start repair (ADR-0046 §4) and what its runs share in one runtime
 * (`restore-recovery-slot.ts`). The run itself is tested in `run-restore-recovery.test.ts`.
 */
import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { DeviceId, MigratedDatabase } from '@nordbrise/home-core';

import { createDataLock, type DataLock } from '../../../services/backup/data-lock';
import {
  undoneInRuntime,
  type RestoreRecoveryScope,
} from '../../../services/backup/restore-recovery-slot';
import {
  retryRestoreRecovery,
  runRestoreRecovery,
  type RunRestoreRecoveryOptions,
} from '../../../services/backup/run-restore-recovery';
import { holdRestoreRecoveryFailed } from '../../../services/database/hold-restore-recovery-failed';
import { heldDatabase, type SlotScope } from '../../../services/database/live-database-slot';
import type {
  OpenedDatabase,
  StartedDatabase,
  SyncDatabase,
} from '../../../services/database/start-database';
import {
  createFakeGuardFile,
  guardRecord,
  type FakeGuardFile,
} from '../../../test-support/fake-guard-file';
import {
  createFakeRestoreLatchProcess,
  type FakeRestoreLatchProcess,
} from '../../../test-support/fake-restore-latch';
import {
  createFakeSwapFiles,
  CREATED_AT,
  DATA,
  dataSetAt,
  DISCARD,
  InjectedFailure,
  MARKER,
  PREVIOUS,
  markerFor,
  real,
  setNumber,
  setUpRestore,
  STAGING,
  type FakeSwapFiles,
} from '../../../test-support/fake-restore-swap';

type Options = RunRestoreRecoveryOptions;

const BUILD = '1.4.0';
const OLD_BUILD = '1.3.0';
const DEVICE_ID = '017f22e2-79b0-7cc3-98c4-dc0c0c07398f' as DeviceId;

/** One device and one runtime; fresh before each test. */
let files: FakeSwapFiles;
let latch: FakeRestoreLatchProcess;
let guard: FakeGuardFile;
let scope: SlotScope & RestoreRecoveryScope;
let lock: DataLock;
let steps: string[];

const log = (): string[] => files.log;
const repairs = (): number => log().filter((call) => call === 'load repair').length;
const normalStarts = (): number => log().filter((call) => call === 'normal start').length;

function readyStart(): StartedDatabase {
  const connection: OpenedDatabase = { database: {} as SyncDatabase, close: () => undefined };
  return {
    status: {
      kind: 'ready',
      database: connection.database as MigratedDatabase,
      deviceId: DEVICE_ID,
      snapshotPath: null,
    },
    connection,
    dataFolder: 'ready',
  };
}

const failedStart = (
  reason: 'unexpected' | 'rollback-failed' | 'restore-recovery-failed',
  restartRequired = false,
): StartedDatabase => ({
  status: { kind: 'failed', reason, restartRequired, storageFull: false, bytesNeeded: null },
  connection: null,
  dataFolder: 'unexpected',
});

function options(changes: Partial<Options> = {}): Options {
  return {
    lock,
    noticeDrawn: Promise.resolve(),
    guardFile: guard,
    build: () => BUILD,
    loadLatch: () => latch.load(),
    loadRepair: () => {
      log().push('load repair');
      return {
        files,
        readMarker: async () => ({ status: 'valid', marker: markerFor('zip') }),
        now: () => 0,
        keepSnapshots: () => undefined,
      };
    },
    startDatabase: () => {
      log().push('normal start');
      return readyStart();
    },
    endBlockedNote: () => undefined,
    reportDatabaseError: () => undefined,
    report: ({ step }) => steps.push(step),
    scope,
    ...changes,
  };
}

const run = (changes?: Partial<Options>) => runRestoreRecovery(options(changes));
const retry = (changes?: Partial<Options>) => retryRestoreRecovery(options(changes));

/** Makes a repair fail without touching anything, until `mend` is called. */
function breakState(): () => void {
  files.fileStat.addOther(real(DISCARD));
  return () => files.fileStat.remove(real(DISCARD));
}

/**
 * Makes the delete of the marker fail, `landed` or not, and nobody can tell what sits at `data/` after
 * it, so the repair fails there. Lasts until the function it returns is called.
 */
function breakLastStep({ landed }: { readonly landed: boolean }): () => void {
  const intact = files;
  let isUnclear = false;
  files = {
    ...intact,
    fileStat: {
      ...intact.fileStat,
      lstat: (path) => {
        if (isUnclear && path === DATA) throw new InjectedFailure();
        return intact.fileStat.lstat(path);
      },
    },
    removeFile: (path) => {
      if (landed) intact.removeFile(path);
      isUnclear = path === MARKER;
      throw new InjectedFailure();
    },
  };
  return () => {
    files = intact;
  };
}

/** `run-restore-recovery.ts` as Fast Refresh leaves it: a new module in the same runtime. */
function afterFastRefresh(): typeof import('../../../services/backup/run-restore-recovery') {
  let fresh: typeof import('../../../services/backup/run-restore-recovery') | undefined;
  jest.isolateModules(() => {
    fresh = jest.requireActual<typeof import('../../../services/backup/run-restore-recovery')>(
      '../../../services/backup/run-restore-recovery',
    );
  });
  if (fresh === undefined) throw new Error('the module did not load');
  expect(fresh.runRestoreRecovery).not.toBe(runRestoreRecovery);
  return fresh;
}

/** What a running restore leaves whose connection could not be closed. */
function leaveLatchHeld(): void {
  expect(latch.load().acquire()).toBe(true);
}

/** A JavaScript reload: `globalThis` is empty, the process and its latch stay. */
function reload(): void {
  latch.reload();
  scope = {};
  lock = createDataLock();
}

beforeEach(() => {
  // The restore had passed, then a power loss undid the renames after R11's first one.
  files = createFakeSwapFiles();
  setUpRestore(files, { row: 'R11-second' });
  setNumber(files.fileStat, STAGING, CREATED_AT);
  latch = createFakeRestoreLatchProcess(files.log);
  guard = createFakeGuardFile();
  scope = {};
  lock = createDataLock();
  steps = [];
});

describe('a retry runs the repair again', () => {
  it('goes on from the state it finds, once the cause is gone', async () => {
    const mend = breakState();
    expect(await run()).toMatchObject({ status: 'failed', failure: 'unknown-state' });

    // The same failure again leaves everything as it was, and the next retry possible.
    expect(await retry()).toMatchObject({
      status: 'failed',
      failure: 'unknown-state',
      restartRequired: false,
    });
    expect([latch.held, guard.text]).toEqual([false, null]);

    mend();
    const result = await retry();

    expect(result).toMatchObject({ status: 'restored', started: { status: { kind: 'ready' } } });
    expect(result.started).toBe(heldDatabase(scope));
    expect(dataSetAt(files.fileStat, DATA)).toBe('restored');
    expect(repairs()).toBe(3);
  });

  it('runs at the limit, leaves the count until the end, then deletes it', async () => {
    guard.text = guardRecord(BUILD, 3);
    expect(await run()).toMatchObject({ failure: 'crash-guard', stoppedByGuard: true });
    let atLoad: string | null = null;

    const result = await retry({
      loadLatch: () => {
        atLoad = guard.text;
        return latch.load();
      },
    });

    expect(result.status).toBe('restored');
    // A crash here leaves the limit, so the next start shows the message again.
    expect(atLoad).toBe(guardRecord(BUILD, 3));
    expect(guard.changes).toEqual(['remove']);
    expect(guard.text).toBeNull();
  });

  it('counts like an automatic run below the limit', async () => {
    guard.text = guardRecord(BUILD, 1);
    holdRestoreRecoveryFailed({ restartRequired: false, scope });
    let atLoad: string | null = null;

    await retry({
      loadLatch: () => {
        atLoad = guard.text;
        return latch.load();
      },
    });

    expect(atLoad).toBe(guardRecord(BUILD, 2));
    expect(guard.text).toBeNull();
  });

  it('deletes the count at the limit also when the repair fails again', async () => {
    breakState();
    guard.text = guardRecord(BUILD, 3);
    await run();

    expect(await retry()).toMatchObject({ failure: 'unknown-state', stoppedByGuard: false });
    expect(guard.text).toBeNull();
  });

  it.each(['create', 'remove'] as const)(
    'runs without a guard file when its %s fails',
    async (operation) => {
      guard.text = guardRecord(BUILD, 2);
      guard.failing.add(operation);
      expect(await run()).toMatchObject({ failure: 'crash-guard' });

      expect((await retry()).status).toBe('restored');
      expect(repairs()).toBe(1);
    },
  );

  it.each([
    ['load', 'load-latch'],
    ['acquire', 'take-latch'],
  ] as const)('runs again after the %s of the latch failed', async (operation, failure) => {
    latch.failOn(operation, new Error('module'));
    expect(await run()).toMatchObject({ failure });
    expect(await retry()).toMatchObject({ failure, restartRequired: false });

    latch.clearFailures();

    expect((await retry()).status).toBe('restored');
    expect(repairs()).toBe(1);
  });

  it('counts a header it still cannot read as one without a number (ADR-0055 §3)', async () => {
    files.fileStat.failOn('realpath', `${STAGING}/home.db`, new InjectedFailure());
    expect(await run()).toMatchObject({ status: 'failed', failure: 'read-number' });

    expect((await retry()).status).toBe('undone');
    expect(dataSetAt(files.fileStat, DATA)).toBe('old');
  });
});

describe('a retry starts nothing', () => {
  it('after a run that succeeded', async () => {
    await run();
    const held = heldDatabase(scope);
    const calls = [...log()];

    expect(await retry()).toEqual({
      status: 'not-started',
      reason: 'no-failed-repair',
      started: held,
    });
    expect(heldDatabase(scope)).toBe(held);
    expect(log()).toEqual(calls);
    expect(lock.isBusy()).toBe(false);
  });

  it.each<[string, StartedDatabase | undefined, string]>([
    ['before any start', undefined, 'no-failed-repair'],
    ['in safe mode for another reason', failedStart('unexpected'), 'no-failed-repair'],
    ['when safe mode needs a restart', failedStart('rollback-failed', true), 'restart-required'],
  ])('%s', async (_label, held, reason) => {
    scope.__nordbriseWalloryLiveDatabase = held;

    expect(await retry()).toEqual({ status: 'not-started', reason, started: held });
    expect(heldDatabase(scope)).toBe(held);
    expect(log()).toEqual([]);
    expect(guard.changes).toEqual([]);
  });

  it('after a run that found a connection perhaps open', async () => {
    leaveLatchHeld();
    expect(await run()).toMatchObject({ failure: 'latch-held', restartRequired: true });
    guard.changes.length = 0;
    const calls = [...log()];

    expect(await retry()).toMatchObject({ status: 'not-started', reason: 'restart-required' });
    expect(log()).toEqual(calls);
    expect(guard.changes).toEqual([]);
  });

  it('when other code requires the restart after a failure that did not', async () => {
    breakState();
    expect(await run()).toMatchObject({ status: 'failed', restartRequired: false });
    const held = holdRestoreRecoveryFailed({ restartRequired: true, scope });

    expect(await retry()).toEqual({
      status: 'not-started',
      reason: 'restart-required',
      started: held,
    });
    expect(repairs()).toBe(1);
  });

  it('handles a signal it does not wait for', async () => {
    const noticeDrawn = Promise.reject<void>(new Error('signal'));
    const caught = jest.spyOn(noticeDrawn, 'catch');

    await retry({ noticeDrawn });

    expect(caught).toHaveBeenCalledTimes(1);
  });
});

describe('a retry after a JavaScript reload with the latch held', () => {
  beforeEach(() => {
    leaveLatchHeld();
    reload();
  });

  it('at the limit: touches nothing, asks for the restart, leaves the file as it is', async () => {
    guard.text = guardRecord(BUILD, 3);
    // The guard stops the automatic run before the latch is asked, so the slot knows nothing.
    expect(await run()).toMatchObject({ failure: 'crash-guard', restartRequired: false });
    log().length = 0;
    guard.changes.length = 0;

    const result = await retry();

    expect(result).toMatchObject({ failure: 'latch-held', restartRequired: true });
    expect(log()).toEqual(['load latch', 'acquire latch']);
    expect(guard.changes).toEqual([]);
    expect(guard.text).toBe(guardRecord(BUILD, 3));
    expect(latch.held).toBe(true);
    expect(await retry()).toMatchObject({ status: 'not-started', reason: 'restart-required' });
  });

  it.each<[string, string | null, string | null]>([
    ['no file', null, null],
    ['counter 2', guardRecord(BUILD, 2), guardRecord(BUILD, 2)],
    ['another build', guardRecord(OLD_BUILD, 3), guardRecord(OLD_BUILD, 3)],
    ['an unreadable file', '{"bui', guardRecord(BUILD, 1)],
  ])('below the limit: puts back %s', async (_label, text, left) => {
    guard.text = text;
    holdRestoreRecoveryFailed({ restartRequired: false, scope });

    expect(await retry()).toMatchObject({ failure: 'latch-held', restartRequired: true });
    expect(guard.text).toBe(left);
  });
});

describe('calls at the same time', () => {
  /** A signal that keeps the run waiting under the lock until `draw`. */
  function heldBack(): { readonly noticeDrawn: Promise<void>; readonly draw: () => void } {
    let draw: () => void = () => undefined;
    const noticeDrawn = new Promise<void>((resolve) => (draw = resolve));
    return { noticeDrawn, draw: () => draw() };
  }

  it('two retries run one repair and get the same result', async () => {
    const mend = breakState();
    await run();
    mend();

    const [first, second] = await Promise.all([retry(), retry()]);

    expect(first.status).toBe('restored');
    expect(second).toBe(first);
    expect(repairs()).toBe(2);
  });

  it('two retries share a failure too, without a second attempt', async () => {
    breakState();
    await run();

    const [first, second] = await Promise.all([retry(), retry()]);

    expect(first).toMatchObject({ status: 'failed', failure: 'unknown-state' });
    expect(second).toBe(first);
    expect(repairs()).toBe(2);
  });

  it('a retry joins the automatic run', async () => {
    breakState();
    const { noticeDrawn, draw } = heldBack();
    const automatic = run({ noticeDrawn });
    const requested = retry();
    draw();

    expect(await requested).toBe(await automatic);
    expect(repairs()).toBe(1);
  });

  it('a retry joins a run that has just put its database into the slot', async () => {
    let requested: ReturnType<typeof retry> | undefined;
    const automatic = run({
      loadLatch: () => {
        const port = latch.load();
        return {
          acquire: () => port.acquire(),
          release: () => {
            expect(heldDatabase(scope)?.status.kind).toBe('ready');
            requested = retry();
            port.release();
          },
        };
      },
    });

    const result = await automatic;

    expect(result.status).toBe('restored');
    expect(await requested).toBe(result);
  });

  it('an automatic run joins a requested one', async () => {
    breakState();
    await run();

    const requested = retry();
    const automatic = run();

    expect(await automatic).toBe(await requested);
    expect(repairs()).toBe(2);
  });

  it('also when Fast Refresh loaded the module again in between', async () => {
    breakState();
    const { noticeDrawn, draw } = heldBack();
    const automatic = run({ noticeDrawn });
    const fresh = afterFastRefresh();
    const requested = fresh.retryRestoreRecovery(options());
    const again = fresh.runRestoreRecovery(options());
    draw();

    const result = await automatic;
    expect(await requested).toBe(result);
    expect(await again).toBe(result);
    expect(repairs()).toBe(1);
  });

  it('uses the globalThis slot when no scope is given', async () => {
    breakState();
    const { scope: _scope, ...withoutScope } = options();
    try {
      const [first, second] = await Promise.all([
        runRestoreRecovery(withoutScope),
        retryRestoreRecovery(withoutScope),
      ]);
      expect(second).toBe(first);
      expect(globalThis.__nordbriseHeimroRestoreRecovery?.running).toBeNull();
    } finally {
      globalThis.__nordbriseHeimroRestoreRecovery = undefined;
      globalThis.__nordbriseWalloryLiveDatabase = undefined;
    }
  });
});

describe('a run that rejects against its contract', () => {
  it('passes the error on to its callers, and the next call starts a new run', async () => {
    const error = new Error('lock');
    const brokenLock: Pick<DataLock, 'runExclusive'> = {
      runExclusive: () => Promise.reject(error),
    };

    const automatic = run({ lock: brokenLock });
    const joined = retry();
    await expect(automatic).rejects.toBe(error);
    await expect(joined).rejects.toBe(error);

    expect((await retry()).status).toBe('restored');
    expect(repairs()).toBe(1);
  });
});

describe('a signal that rejects', () => {
  it('is handled at once, also while the run waits for the lock', async () => {
    let finishOther: () => void = () => undefined;
    const other = lock.runExclusive(() => new Promise<void>((resolve) => (finishOther = resolve)), {
      blocksWrites: false,
    });
    const noticeDrawn = Promise.reject<void>(new Error('signal'));
    const caught = jest.spyOn(noticeDrawn, 'catch');

    const running = run({ noticeDrawn });

    expect(caught).toHaveBeenCalledTimes(1);
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    finishOther();
    await other;
    expect((await running).status).toBe('restored');
  });
});

describe('the last delete landed, but reported a failure, and the state was unclear (ADR-0046 §6)', () => {
  /** The marker is gone, so later runs find a normal start. */
  async function failInLastStep(): Promise<void> {
    const mend = breakLastStep({ landed: true });
    const result = await run();
    mend();
    expect(result).toMatchObject({
      status: 'failed',
      failure: 'delete-marker',
      news: { status: 'restored' },
      restartRequired: false,
    });
    expect(files.fileStat.lstat(MARKER)).toBeNull();
    expect(dataSetAt(files.fileStat, DATA)).toBe('restored');
    expect(normalStarts()).toBe(0);
  }

  it('is restored in the next run, which then opens the database normally', async () => {
    await failInLastStep();

    const result = await retry();

    expect(result).toEqual({ status: 'restored', started: heldDatabase(scope) });
    expect(result.started?.status.kind).toBe('ready');
    expect(normalStarts()).toBe(1);
    expect([latch.held, guard.text]).toEqual([false, null]);
  });

  it('survives Fast Refresh', async () => {
    await failInLastStep();

    expect((await afterFastRefresh().retryRestoreRecovery(options())).status).toBe('restored');
  });

  it('is remembered over a failure in between', async () => {
    await failInLastStep();
    latch.failOn('load', new Error('module'));
    expect(await retry()).toMatchObject({ failure: 'load-latch' });
    latch.clearFailures();

    expect((await retry()).status).toBe('restored');
  });

  it('says what happened to the data also when the database then fails to start', async () => {
    await failInLastStep();

    const result = await retry({
      startDatabase: () => {
        throw new Error('wiring');
      },
    });

    expect(result).toMatchObject({
      status: 'restored',
      started: { status: { kind: 'failed', reason: 'unexpected' } },
    });
  });

  it('is forgotten after the run that reported it', async () => {
    await failInLastStep();
    await retry();
    scope.__nordbriseWalloryLiveDatabase = undefined;

    expect((await run()).status).toBe('not-needed');
  });

  it('is forgotten when the database turns out to be another start’s', async () => {
    await failInLastStep();
    scope.__nordbriseWalloryLiveDatabase = readyStart();
    expect(await run()).toMatchObject({ failure: 'database-in-use' });
    scope.__nordbriseWalloryLiveDatabase = undefined;

    expect((await run()).status).toBe('not-needed');
  });

  it('is unknown after a reload, as ADR-0046 accepts', async () => {
    await failInLastStep();
    reload();

    expect((await run()).status).toBe('not-needed');
  });

  it.each([true, false])(
    'says undone, and still mentions entries that the failed run set aside (%s)',
    async (entriesAside) => {
      setNumber(files.fileStat, STAGING, null);
      if (entriesAside) files.fileStat.addFile(real(`${STAGING}/home.db-wal`), 4152);
      let mend = breakLastStep({ landed: false });
      expect(await run()).toMatchObject({ status: 'failed', failure: 'delete-marker' });
      mend();
      // It fails again: the data is set aside already, and what the first run did stays known.
      mend = breakLastStep({ landed: false });
      expect(await retry()).toMatchObject({ status: 'failed', failure: 'delete-marker' });
      mend();

      expect(await retry()).toMatchObject({ status: 'undone', entriesAside });
      expect(undoneInRuntime(scope)).toBe(true);
    },
  );

  it('does not say undone over the restored data if the failed run set nothing aside', async () => {
    const { loadRepair } = options();
    const unreadableMarker: Partial<Options> = {
      loadRepair: () => ({
        ...loadRepair(),
        readMarker: async () => ({ status: 'unreadable', reason: 'syntax' }),
      }),
    };
    const { rename, readHeader } = files;
    files.readHeader = () => Promise.reject(new InjectedFailure());
    files.rename = (from, to) => {
      if (from === STAGING) throw new InjectedFailure();
      rename(from, to);
    };
    expect(await run(unreadableMarker)).toMatchObject({ failure: 'read-number' });
    expect(await retry(unreadableMarker)).toMatchObject({ failure: 'staging-aside' });

    // Both faults have passed: the number is read now, and the restored data wins.
    files.readHeader = readHeader;
    files.rename = rename;

    expect((await retry(unreadableMarker)).status).toBe('repaired');
    expect(dataSetAt(files.fileStat, DATA)).toBe('restored');
    expect(undoneInRuntime(scope)).toBe(false);
  });

  it('mentions the entries of both runs if each set data aside', async () => {
    setNumber(files.fileStat, STAGING, null);
    files.fileStat.addFile(real(`${STAGING}/home.db-wal`), 4152);
    const mend = breakLastStep({ landed: false });
    expect(await run()).toMatchObject({ status: 'failed', failure: 'delete-marker' });
    mend();
    files.fileStat.addFile(real(`${STAGING}/home.db`), 1);

    expect(await retry()).toMatchObject({ status: 'undone', entriesAside: true });
  });

  it('leaves not-needed alone after any other failure', async () => {
    const mend = breakState();
    await run();
    mend();
    files.fileStat.remove(real(MARKER));
    files.fileStat.move(real(PREVIOUS), real(DATA));

    expect((await retry()).status).toBe('not-needed');
    expect(normalStarts()).toBe(1);
  });
});
