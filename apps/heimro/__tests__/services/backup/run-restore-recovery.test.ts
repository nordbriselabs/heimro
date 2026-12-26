import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { DeviceId, MigratedDatabase } from '@nordbrise/home-core';

import type { BackupReport } from '../../../services/backup/backup-service';
import { createDataLock, type DataLock } from '../../../services/backup/data-lock';
import { runDataOperation } from '../../../services/backup/data-operation';
import type { RestoreMarkerReading } from '../../../services/backup/restore-marker';
import {
  NOTICE_WAIT_CAP_MS,
  runRestoreRecovery,
  type RestoreRecoveryRunFailure,
  type RestoreRecoveryRunResult,
  type RunRestoreRecoveryOptions,
} from '../../../services/backup/run-restore-recovery';
import {
  heldDatabase,
  startDatabaseOnce,
  type SlotScope,
} from '../../../services/database/live-database-slot';
import { restoreRecoveryNeed } from '../../../services/database/restore-recovery-need';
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
  CHECK_STARTED,
  createFakeSwapFiles,
  CREATED_AT,
  DATA,
  dataSetAt,
  DISCARD,
  FAILED,
  InjectedFailure,
  leftoverFilesOf,
  MARKER,
  markerFor,
  PREVIOUS,
  real,
  ROLLBACK,
  setNumber,
  setUpRestore,
  STAGING,
  startUpRow,
  type FakeSwapFiles,
} from '../../../test-support/fake-restore-swap';

const BUILD = '1.4.0';
const OLD_BUILD = '1.3.0';
const DEVICE_ID = '017f22e2-79b0-7cc3-98c4-dc0c0c07398f' as DeviceId;
const NOW = 1_798_999_999_999;

/** One device and what a run reports; fresh before each test. */
let files: FakeSwapFiles;
let latch: FakeRestoreLatchProcess;
let guard: FakeGuardFile;
let scope: SlotScope;
let lock: DataLock;
let marker: RestoreMarkerReading;
let reports: BackupReport[];
let databaseErrors: unknown[];
/** What the slot held each time the latch was released. */
let heldAtRelease: (StartedDatabase | undefined)[];

const log = (): string[] => files.log;

const failedStart = (
  reason: 'unexpected' | 'migration-failed' | 'restore-recovery-failed',
  connection: OpenedDatabase | null = null,
  restartRequired = false,
): StartedDatabase => ({
  status: { kind: 'failed', reason, restartRequired, storageFull: false, bytesNeeded: null },
  connection,
  dataFolder: 'ready',
});

const openedDatabase = (): OpenedDatabase => ({
  database: {} as SyncDatabase,
  close: () => {
    log().push('close other');
  },
});

function readyStart(connection: OpenedDatabase = openedDatabase()): StartedDatabase {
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

function options(changes: Partial<RunRestoreRecoveryOptions> = {}): RunRestoreRecoveryOptions {
  return {
    lock,
    noticeDrawn: Promise.resolve(),
    guardFile: {
      read: () => guard.read(),
      create: (text) => {
        log().push('guard create');
        guard.create(text);
      },
      remove: () => {
        log().push('guard remove');
        guard.remove();
      },
    },
    build: () => BUILD,
    loadLatch: () => {
      const port = latch.load();
      return {
        acquire: () => port.acquire(),
        release: () => {
          heldAtRelease.push(heldDatabase(scope));
          port.release();
        },
      };
    },
    loadRepair: () => {
      log().push('load repair');
      const keepSnapshots = (): void => undefined;
      return { files, readMarker: async () => marker, now: () => NOW, keepSnapshots };
    },
    startDatabase: () => {
      log().push('normal start');
      return readyStart();
    },
    endBlockedNote: () => undefined,
    reportDatabaseError: (error) => databaseErrors.push(error),
    report: (entry) => reports.push(entry),
    scope,
    ...changes,
  };
}

const run = (changes?: Partial<RunRestoreRecoveryOptions>): Promise<RestoreRecoveryRunResult> =>
  runRestoreRecovery(options(changes));

/** Every entry of the document directory a repair may change, to show that nothing did. */
function dataState() {
  const stat = files.fileStat;
  return [DATA, PREVIOUS, STAGING, FAILED, MARKER, ROLLBACK].map((path) => [
    path,
    stat.lstat(path)?.type ?? null,
    dataSetAt(stat, path),
  ]);
}

/** The calls that open, rename or delete something of the data, or start the database. */
const dataCalls = (): string[] =>
  log().filter((call) => !call.startsWith('guard ') && !call.endsWith(' latch'));

const steps = (): string[] => reports.map(({ step }) => step);

const expectFailed = (
  result: RestoreRecoveryRunResult,
  failure: RestoreRecoveryRunFailure,
  { restartRequired = false, stoppedByGuard = false } = {},
): void => {
  expect(result).toMatchObject({ status: 'failed', failure, restartRequired, stoppedByGuard });
  expect(result.started).toBe(heldDatabase(scope));
  expect(result.started).toMatchObject({
    status: { kind: 'failed', reason: 'restore-recovery-failed', restartRequired },
    dataFolder: 'unexpected',
  });
};

/** A state the repair refuses to touch: another entry type at one of the names. */
function unknownState(): void {
  files.fileStat.addOther(real(DISCARD));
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
  marker = { status: 'valid', marker: markerFor('zip') };
  reports = [];
  databaseErrors = [];
  heldAtRelease = [];
});

describe('the begin of a run (ADR-0046 §2)', () => {
  it('asks for the lock and fills the slot in one synchronous step', async () => {
    const running = run();

    expect(lock.isBusy()).toBe(true);
    expect(heldDatabase(scope)).toEqual({
      ...failedStart('restore-recovery-failed'),
      dataFolder: 'unexpected',
    });
    const other = jest.fn(readyStart);
    startDatabaseOnce(other, scope);
    expect(other).not.toHaveBeenCalled();
    expect(log()).toEqual([]);
    await running;
  });

  it('waits for the operation before it, and blocks writes to its end', async () => {
    let finishOther: () => void = () => undefined;
    const other = lock.runExclusive(() => new Promise<void>((resolve) => (finishOther = resolve)), {
      blocksWrites: false,
    });
    const blocked: boolean[] = [];
    const running = run({
      build: () => {
        blocked.push(lock.writesBlocked());
        return BUILD;
      },
      startDatabase: () => readyStart(),
      report: () => undefined,
      loadLatch: () => ({
        acquire: () => true,
        release: () => blocked.push(lock.writesBlocked()),
      }),
    });
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(blocked).toEqual([]);

    finishOther();
    await Promise.all([other, running]);

    expect(blocked).toEqual([true, true]);
    expect(lock.isBusy()).toBe(false);
  });

  it.each<[string, () => StartedDatabase, boolean]>([
    ['a ready database', () => readyStart(), false],
    [
      'a failed start with a connection',
      () => failedStart('migration-failed', openedDatabase()),
      false,
    ],
    ['a required restart', () => failedStart('restore-recovery-failed', null, true), true],
  ])('touches nothing while the slot holds %s', async (_label, createHeld, restartRequired) => {
    const held = createHeld();
    scope.__nordbriseWalloryLiveDatabase = held;

    const result = await run();

    expect(result).toEqual({
      status: 'failed',
      failure: 'database-in-use',
      stoppedByGuard: false,
      restartRequired,
      started: held,
    });
    expect(heldDatabase(scope)).toBe(held);
    expect(log()).toEqual([]);
    expect(guard.changes).toEqual([]);
    expect(steps()).toEqual(['database-in-use']);
  });

  it('checks the slot again under the lock, right before the guard', async () => {
    const held = readyStart();
    let draw: () => void = () => undefined;
    const running = run({ noticeDrawn: new Promise<void>((resolve) => (draw = resolve)) });
    await Promise.resolve();
    scope.__nordbriseWalloryLiveDatabase = held;
    draw();

    expect(await running).toMatchObject({ failure: 'database-in-use', started: held });
    expect(heldDatabase(scope)).toBe(held);
    expect(log()).toEqual([]);
  });

  it('replaces a failed start without a connection', async () => {
    scope.__nordbriseWalloryLiveDatabase = failedStart('unexpected');

    expect((await run()).status).toBe('restored');
  });

  it('goes on if ending the note of a blocked restore throws', async () => {
    const endBlockedNote = jest.fn(() => {
      throw new Error('test: /secret/path');
    });

    expect((await run({ endBlockedNote })).status).toBe('restored');

    expect(endBlockedNote).toHaveBeenCalledTimes(1);
    expect(reports).toEqual([]);
  });

  describe('the note of a blocked restore (ADR-0052)', () => {
    /** `restore.json` cannot be deleted, and then nobody can tell what else is there. */
    function failAtMarker(): Partial<RunRestoreRecoveryOptions> {
      const { loadRepair } = options();
      const removeFile = (path: string): void => {
        if (path === MARKER) {
          files.fileStat.failOn('lstat', STAGING, new InjectedFailure());
          throw new InjectedFailure();
        }
        files.removeFile(path);
      };
      return { loadRepair: () => ({ ...loadRepair(), files: { ...files, removeFile } }) };
    }
    const notRestored = (): void => setNumber(files.fileStat, STAGING, null);

    it.each<[string, object, number, () => Partial<RunRestoreRecoveryOptions> | void]>([
      ['restored', { status: 'restored' }, 1, () => undefined],
      [
        'repaired, with an unreadable marker',
        { status: 'repaired' },
        1,
        () => void (marker = { status: 'unreadable', reason: 'syntax' }),
      ],
      [
        'failed after the restore was finished',
        { status: 'failed', failure: 'delete-marker', news: { status: 'restored' } },
        1,
        failAtMarker,
      ],
      [
        'entries aside, over data that may be restored',
        { status: 'entries-aside' },
        1,
        () => {
          // Next to the restored data that wins, what an earlier restore had rolled back.
          marker = { status: 'unreadable', reason: 'syntax' };
          files.fileStat.addFile(real(`${FAILED}/home.db-wal`), 4152);
        },
      ],
      ['undone', { status: 'undone' }, 0, notRestored],
      [
        'failed after the undo',
        { status: 'failed', failure: 'delete-marker', news: { status: 'undone' } },
        0,
        () => {
          notRestored();
          return failAtMarker();
        },
      ],
      [
        'not needed',
        { status: 'not-needed' },
        0,
        () => {
          files.fileStat.remove(real(MARKER));
          files.fileStat.move(real(PREVIOUS), real(DATA));
        },
      ],
      ['failed with nothing done', { status: 'failed', failure: 'unknown-state' }, 0, unknownState],
    ])('ends only if restored data may have won: %s', async (_label, end, calls, arrange) => {
      const endBlockedNote = jest.fn();
      const changes = arrange() ?? {};

      const result = await run({ ...changes, endBlockedNote });

      expect(result).toMatchObject(end);
      expect('news' in result).toBe('news' in end);
      expect(endBlockedNote).toHaveBeenCalledTimes(calls);
    });
  });

  it('uses the globalThis slot when no scope is given', async () => {
    const { scope: _scope, ...withoutScope } = options();
    try {
      const { started } = await runRestoreRecovery(withoutScope);
      expect(globalThis.__nordbriseWalloryLiveDatabase).toBe(started);
    } finally {
      globalThis.__nordbriseWalloryLiveDatabase = undefined;
    }
  });
});

describe('the wait for the notice', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it('starts when the notice is drawn; until then no attempt is counted', async () => {
    let draw: () => void = () => undefined;
    const running = run({ noticeDrawn: new Promise<void>((resolve) => (draw = resolve)) });
    await jest.advanceTimersByTimeAsync(NOTICE_WAIT_CAP_MS - 1);
    expect(log()).toEqual([]);
    expect(guard.text).toBeNull();

    draw();

    expect((await running).status).toBe('restored');
    expect(jest.getTimerCount()).toBe(0);
  });

  it('starts 5 seconds after it got the lock, not after it asked for it', async () => {
    let finishOther: () => void = () => undefined;
    const other = lock.runExclusive(() => new Promise<void>((resolve) => (finishOther = resolve)), {
      blocksWrites: false,
    });
    const running = run({ noticeDrawn: new Promise(() => undefined) });
    await jest.advanceTimersByTimeAsync(NOTICE_WAIT_CAP_MS * 2);
    finishOther();
    await other;
    await jest.advanceTimersByTimeAsync(NOTICE_WAIT_CAP_MS - 1);
    expect(log()).toEqual([]);

    await jest.advanceTimersByTimeAsync(1);

    expect((await running).status).toBe('restored');
  });

  it('goes on when the signal fails', async () => {
    expect((await run({ noticeDrawn: Promise.reject(new Error('signal')) })).status).toBe(
      'restored',
    );
  });
});

describe('the order and the end of a run', () => {
  it('repairs, opens the database normally once, releases the latch, then deletes the guard', async () => {
    const result = await run();

    expect(result.status).toBe('restored');
    expect(result.started.status.kind).toBe('ready');
    expect(log()).toEqual([
      'guard create',
      'load latch',
      'acquire latch',
      'load repair',
      'read-header restore-staging/home.db',
      'rename restore-staging data',
      `rename data.previous data.damaged-${NOW}`,
      'read-header data/home.db',
      'removeFile restore.json',
      'normal start',
      'release latch',
      'guard remove',
    ]);
    expect(heldAtRelease).toEqual([result.started]);
    expect(heldDatabase(scope)).toBe(result.started);
    expect(startUpRow(files.fileStat)).toBe('normal');
    expect(dataSetAt(files.fileStat, DATA)).toBe('restored');
    expect([latch.held, guard.text]).toEqual([false, null]);
    expect(reports).toEqual([]);
  });

  it.each<[string, RestoreRecoveryRunResult['status'], () => void]>([
    ['the restore had not passed', 'undone', () => setNumber(files.fileStat, STAGING, null)],
    [
      'there is nothing to tell the user',
      'repaired',
      () => void (marker = { status: 'unreadable', reason: 'syntax' }),
    ],
    [
      'nothing is to be done',
      'not-needed',
      () => {
        files.fileStat.remove(real(MARKER));
        files.fileStat.move(real(PREVIOUS), real(DATA));
      },
    ],
  ])('starts the database normally once when %s', async (_label, status, arrange) => {
    arrange();

    const result = await run();

    expect(result.status).toBe(status);
    expect(result.started.status.kind).toBe('ready');
    expect(log().filter((call) => call === 'normal start')).toHaveLength(1);
    expect(log().slice(-3)).toEqual(['normal start', 'release latch', 'guard remove']);
    expect(heldAtRelease).toEqual([result.started]);
    expect([latch.held, guard.text]).toEqual([false, null]);
  });

  it('says what happened to the data also when the database then fails to start', async () => {
    const error = new Error('wiring');

    const result = await run({
      startDatabase: () => {
        throw error;
      },
    });

    expect(result).toMatchObject({
      status: 'restored',
      started: { status: { kind: 'failed', reason: 'unexpected' } },
    });
    expect(databaseErrors).toEqual([error]);
    expect([latch.held, guard.text]).toEqual([false, null]);
  });

  it('says whether entries may be in data that was set aside', async () => {
    setNumber(files.fileStat, STAGING, null);
    files.fileStat.addFile(real(`${STAGING}/home.db-wal`), 4152);

    expect(await run()).toMatchObject({ status: 'undone', entriesAside: true });
  });

  it('keeps the latch when the database start leaves a connection that may be open', async () => {
    const started = failedStart('unexpected', openedDatabase(), true);

    const result = await run({ startDatabase: () => started });

    expect(result).toEqual({ status: 'restored', started });
    expect(log()).not.toContain('release latch');
    expect([latch.held, guard.text]).toEqual([true, null]);
  });

  it('opens nothing after a failed repair, and passes on its step', async () => {
    unknownState();
    const before = dataState();

    const result = await run();

    expectFailed(result, 'unknown-state');
    expect(dataState()).toEqual(before);
    expect(dataCalls()).toEqual(['load repair']);
    expect(heldAtRelease).toEqual([result.started]);
    expect(steps()).toEqual(['unknown-state']);
    expect([latch.held, guard.text]).toEqual([false, null]);
  });

  it('does not count a header it cannot read as one without a number', async () => {
    files.fileStat.failOn('realpath', `${STAGING}/home.db`, new InjectedFailure());
    const before = dataState();

    expectFailed(await run(), 'read-number');

    expect(dataState()).toEqual(before);
    expect(log()).not.toContain('normal start');
  });

  it.each<[string, () => StartedDatabase, boolean]>([
    ['is ready', () => readyStart(), false],
    ['requires a restart', () => failedStart('unexpected', openedDatabase(), true), true],
  ])(
    'never counts a refused database start as a success, when the other start %s',
    async (_label, createHeld, mayBeOpen) => {
      const held = createHeld();
      const { loadRepair } = options();

      const result = await run({
        loadRepair: () => {
          scope.__nordbriseWalloryLiveDatabase = held;
          return loadRepair();
        },
      });

      expect(result).toEqual({
        status: 'failed',
        failure: 'start-refused',
        stoppedByGuard: false,
        restartRequired: mayBeOpen,
        started: held,
      });
      expect(heldDatabase(scope)).toBe(held);
      expect(steps()).toEqual(['start-refused']);
      expect([latch.held, guard.text]).toEqual([mayBeOpen, null]);
    },
  );

  it('asks for a restart when a database became ready next to a failing repair', async () => {
    unknownState();
    const other = openedDatabase();
    const { loadRepair } = options();

    const result = await run({
      loadRepair: () => {
        scope.__nordbriseWalloryLiveDatabase = readyStart(other);
        return loadRepair();
      },
    });

    expectFailed(result, 'unknown-state', { restartRequired: true });
    expect(result.started.connection).toBe(other);
    expect(latch.held).toBe(true);
  });

  it('expects an open connection when a step throws against its contract', async () => {
    Object.defineProperty(files, 'documentDirectory', {
      get: () => {
        throw new Error('/private/secret/path');
      },
    });

    const result = await run();

    expectFailed(result, 'unexpected', { restartRequired: true });
    // The name for the reload needs the same files, so it fails as well and is only reported.
    expect(steps()).toEqual(['unexpected', 'name-for-reload']);
    expect(JSON.stringify(reports)).not.toContain('secret');
    expect([latch.held, guard.text]).toEqual([true, null]);
  });

  it('only reports a failed release', async () => {
    latch.failOn('release', new Error('/private/secret/path'));

    expect((await run()).status).toBe('restored');

    expect(reports).toEqual([
      { name: 'RestoreRecoveryRunFailed', code: 'restoreRecoveryRunFailed', step: 'release-latch' },
    ]);
    expect([latch.held, guard.text]).toEqual([true, null]);
  });

  it('only reports a guard file that cannot be deleted, with its step and no path', async () => {
    guard.failing.add('remove');

    expect((await run()).status).toBe('restored');

    expect(reports).toEqual([
      {
        name: 'RestoreRecoveryGuardError',
        code: 'restoreRecoveryGuardFailed',
        step: 'guard-delete',
      },
    ]);
    expect(guard.text).toBe(guardRecord(BUILD, 1));
  });

  it('ends the same with a throwing logger', async () => {
    unknownState();
    guard.failing.add('remove');

    const result = await run({
      report: () => {
        throw new Error('logger');
      },
    });

    expectFailed(result, 'unknown-state');
    expect(latch.held).toBe(false);
  });
});

describe('the crash guard (ADR-0046 §3)', () => {
  it('counts the run before the first native call', async () => {
    guard.text = guardRecord(BUILD, 2);
    let atLoad: string | null = null;
    const { loadLatch } = options();

    await run({
      loadLatch: () => {
        atLoad = guard.text;
        return loadLatch();
      },
    });

    expect(atLoad).toBe(guardRecord(BUILD, 3));
    expect(guard.text).toBeNull();
  });

  it('stops the run at the limit and leaves the file exactly as it is', async () => {
    guard.text = guardRecord(BUILD, 3);
    const before = dataState();

    const result = await run();

    expectFailed(result, 'crash-guard', { stoppedByGuard: true });
    expect(log()).toEqual([]);
    expect(guard.text).toBe(guardRecord(BUILD, 3));
    expect(dataState()).toEqual(before);
    expect(steps()).toEqual(['crash-guard']);
  });

  it.each<[string, string | null, string | null]>([
    ['no file', null, null],
    ['counter 1', guardRecord(BUILD, 1), guardRecord(BUILD, 1)],
    ['counter 2', guardRecord(BUILD, 2), guardRecord(BUILD, 2)],
    ['another build', guardRecord(OLD_BUILD, 3), guardRecord(OLD_BUILD, 3)],
    ['an unreadable file', '{"bui', guardRecord(BUILD, 1)],
  ])('stops the run if the file cannot be written, and puts back %s', async (_l, text, left) => {
    guard.text = text;
    const { create } = guard;
    let writes = 0;
    guard.create = (content) => {
      writes += 1;
      if (writes > 1) return create(content);
      // Cut short, as when the storage runs out.
      guard.text = content.slice(0, 5);
      throw new Error('ENOSPC');
    };

    const result = await run();

    expectFailed(result, 'crash-guard', { stoppedByGuard: true });
    expect(guard.text).toBe(left);
    expect(steps()).toEqual(['guard-write', 'crash-guard']);
    expect(dataCalls()).toEqual([]);
    expect(latch.calls).not.toContain('load latch');
  });

  it('puts the earlier count back when the new file does not read back', async () => {
    guard.text = guardRecord(BUILD, 2);
    const { create } = guard;
    let writes = 0;
    guard.create = (content) => {
      writes += 1;
      create(writes === 1 ? 'garbage' : content);
    };

    expectFailed(await run(), 'crash-guard', { stoppedByGuard: true });
    expect(guard.text).toBe(guardRecord(BUILD, 2));
  });

  it('leaves a file it cannot delete', async () => {
    guard.text = guardRecord(BUILD, 2);
    guard.failing.add('remove');

    expectFailed(await run(), 'crash-guard', { stoppedByGuard: true });
    expect(guard.text).toBe(guardRecord(BUILD, 2));
    expect(guard.changes).toEqual(['remove']);
  });

  it('only reports it when putting the count back fails too', async () => {
    guard.text = guardRecord(BUILD, 2);
    guard.failing.add('create');

    expectFailed(await run(), 'crash-guard', { stoppedByGuard: true });
    expect(steps()).toEqual(['guard-write', 'guard-write', 'crash-guard']);
  });

  it('touches nothing if the build cannot be read', async () => {
    guard.text = guardRecord(BUILD, 2);

    const result = await run({
      build: () => {
        throw new Error('/private/secret/path');
      },
    });

    expectFailed(result, 'read-build');
    expect(log()).toEqual([]);
    expect(guard.text).toBe(guardRecord(BUILD, 2));
    expect(steps()).toEqual(['read-build']);
  });
});

describe('the restart latch (ADR-0046 §5)', () => {
  /** A running restore whose connection could not be closed, then a JavaScript reload. */
  function leaveLatchHeldAndReload(): void {
    expect(latch.load().acquire()).toBe(true);
    latch.reload();
    files.log.length = 0;
  }

  it.each<[string, string | null, string | null]>([
    ['no file', null, null],
    ['counter 1', guardRecord(BUILD, 1), guardRecord(BUILD, 1)],
    ['counter 2', guardRecord(BUILD, 2), guardRecord(BUILD, 2)],
    ['another build', guardRecord(OLD_BUILD, 3), guardRecord(OLD_BUILD, 3)],
    ['an unreadable file', '{"bui', guardRecord(BUILD, 1)],
  ])('held: repairs and opens nothing, and puts back %s', async (_label, text, left) => {
    leaveLatchHeldAndReload();
    guard.text = text;
    const before = dataState();

    const result = await run();

    expectFailed(result, 'latch-held', { restartRequired: true });
    expect(dataCalls()).toEqual([]);
    expect(dataState()).toEqual(before);
    expect(log()).not.toContain('release latch');
    expect(latch.held).toBe(true);
    expect(guard.text).toBe(left);
    expect(steps()).toEqual(['latch-held']);
  });

  it.each([
    ['remove', 'guard-delete', guardRecord(BUILD, 2)],
    ['create', 'guard-write', null],
  ] as const)('held: only reports it when the %s fails on putting back', async (op, step, left) => {
    leaveLatchHeldAndReload();
    guard.text = guardRecord(BUILD, 1);
    const { loadLatch } = options();

    const result = await run({
      loadLatch: () => {
        guard.failing.add(op);
        return loadLatch();
      },
    });

    expectFailed(result, 'latch-held', { restartRequired: true });
    expect(steps()).toEqual(['latch-held', step]);
    expect(guard.text).toBe(left);
    expect(latch.held).toBe(true);
  });

  it('goes on with the repair after a real restart', async () => {
    leaveLatchHeldAndReload();
    latch.restart();

    const result = await run();

    expect(result.status).toBe('restored');
    expect(dataSetAt(files.fileStat, DATA)).toBe('restored');
    expect([latch.held, guard.text]).toEqual([false, null]);
  });

  it.each([
    ['the module cannot be loaded', 'load', 'load-latch'],
    ['the latch cannot be asked', 'acquire', 'take-latch'],
  ] as const)('repairs nothing and never releases it when %s', async (_label, operation, step) => {
    latch.failOn(operation, new Error('/private/secret/path'));
    const before = dataState();

    const result = await run();

    expectFailed(result, step);
    expect(dataCalls()).toEqual([]);
    expect(dataState()).toEqual(before);
    expect(log()).not.toContain('release latch');
    expect(guard.text).toBeNull();
    expect(reports).toEqual([
      { name: 'RestoreRecoveryRunFailed', code: 'restoreRecoveryRunFailed', step },
    ]);
  });

  it('releases its own latch when the adapters cannot be built', async () => {
    const before = dataState();

    const result = await run({
      loadRepair: () => {
        throw new Error('module');
      },
    });

    expectFailed(result, 'load-repair');
    expect(dataState()).toEqual(before);
    expect(heldAtRelease).toEqual([result.started]);
    expect([latch.held, guard.text]).toEqual([false, null]);
  });
});

describe('a connection that may stay open after the markers are gone (#459)', () => {
  const has = (path: string): boolean => files.fileStat.lstat(path) !== null;
  const needAtNextStart = () =>
    restoreRecoveryNeed({ files: leftoverFilesOf(files), reportError: () => undefined });
  /** The ROLLBACK of the database start failed, and closing its connection too. */
  const strayStart = (): StartedDatabase => failedStart('unexpected', openedDatabase(), true);
  /** The cleanup before a backup, over what the slot holds. */
  const cleanUpBeforeBackup = () =>
    runDataOperation(
      {
        kind: 'backup',
        lock,
        heldStart: () => heldDatabase(scope),
        cleanup: {
          files: leftoverFilesOf(files),
          now: () => NOW,
          reportError: () => undefined,
          snapshotWritesSettled: () => true,
        },
      },
      async () => 'backed up',
    );

  /** Only the name and the latch are left after a JavaScript reload; then a real restart. */
  async function expectClosedUntilRestart(): Promise<void> {
    latch.reload();
    scope = {};
    files.log.length = 0;
    const before = files.fileStat.snapshot();
    expect(needAtNextStart()).toBe('needed');
    expectFailed(await run(), 'latch-held', { restartRequired: true });
    expect(dataCalls()).toEqual([]);
    expect(files.fileStat.snapshot()).toEqual(before);

    latch.restart();
    scope = {};
    expect(needAtNextStart()).toBe('needed');
    expect(await run()).toMatchObject({
      status: 'not-needed',
      started: { status: { kind: 'ready' } },
    });
    expect(latch.held).toBe(false);
    expect(await cleanUpBeforeBackup()).toMatchObject({ status: 'done' });
    expect(needAtNextStart()).toBe('not-needed');
  }

  it.each<['restored' | 'undone' | 'not-needed', () => void]>([
    ['restored', () => undefined],
    ['undone', () => setNumber(files.fileStat, STAGING, null)],
    [
      'not-needed',
      () => {
        files.fileStat.remove(real(MARKER));
        files.fileStat.move(real(PREVIOUS), real(DATA));
        files.fileStat.addFile(real(CHECK_STARTED), 0);
      },
    ],
  ])('%s: a reload finds the latch held, also after a cleanup', async (status, arrange) => {
    arrange();

    expect((await run({ startDatabase: strayStart })).status).toBe(status);

    expect([has(MARKER), has(CHECK_STARTED), latch.held]).toEqual([false, true, true]);
    expect(await cleanUpBeforeBackup()).toMatchObject({ status: 'done' });
    expect(has(CHECK_STARTED)).toBe(true);
    await expectClosedUntilRestart();
  });

  it('leaves the name also after an error no contract names', async () => {
    let held: StartedDatabase | undefined;
    let isBroken = false;
    scope = {
      get __nordbriseWalloryLiveDatabase() {
        if (isBroken) {
          isBroken = false;
          throw new Error('/private/secret/path');
        }
        return held;
      },
      set __nordbriseWalloryLiveDatabase(started) {
        held = started;
      },
    };
    const { loadRepair } = options();
    const removeFile = (path: string): void => {
      files.removeFile(path);
      if (path === MARKER) isBroken = true;
    };

    const result = await run({
      loadRepair: () => ({ ...loadRepair(), files: { ...files, removeFile } }),
    });

    expectFailed(result, 'unexpected', { restartRequired: true });
    expect([has(MARKER), has(CHECK_STARTED), latch.held]).toEqual([false, true, true]);
    await expectClosedUntilRestart();
  });

  it('only reports a name that cannot be created', async () => {
    files.failOn('createEmptyFile', CHECK_STARTED);

    expect((await run({ startDatabase: strayStart })).status).toBe('restored');

    expect(reports).toEqual([{ name: 'Error', code: 'error', step: 'name-for-reload' }]);
    expect([latch.held, guard.text]).toEqual([true, null]);
  });

  it('creates no name once the latch is released', async () => {
    expect((await run()).status).toBe('restored');

    expect([has(CHECK_STARTED), latch.held]).toEqual([false, false]);
  });
});

describe('restore-staging/ is the only data set (ADR-0057 §2 and §3)', () => {
  const SNAPSHOT = '/var/doc/snapshots/home-0007-1798000000000.db';
  /** What the normal start finds without a `data/` next to `snapshots/`. */
  const withoutData: StartedDatabase = {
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

  beforeEach(() => {
    files = createFakeSwapFiles();
    files.fileStat.addFile(real(`${STAGING}/home.db`), 4096);
    files.fileStat.addFile(real(SNAPSHOT), 2048);
    latch = createFakeRestoreLatchProcess(files.log);
  });

  it('sets one without a number aside, starts the database once and tells it', async () => {
    const result = await run({ startDatabase: () => withoutData });

    expect(result).toEqual({
      status: 'undone',
      entriesAside: false,
      noEarlierData: true,
      started: withoutData,
    });
    expect(heldDatabase(scope)).toBe(withoutData);
    expect(dataCalls().filter((call) => !call.startsWith('read-header'))).toEqual([
      'load repair',
      `rename restore-staging data.damaged-${NOW}-unused`,
    ]);
    expect(files.fileStat.lstat(DATA)).toBeNull();
    expect([latch.held, guard.text]).toEqual([false, null]);
  });

  it('makes one with a number data/ and says "restored"', async () => {
    setNumber(files.fileStat, STAGING, CREATED_AT);

    const result = await run();

    expect(result).toMatchObject({ status: 'restored', started: { status: { kind: 'ready' } } });
    expect(dataCalls().filter((call) => !call.startsWith('read-header'))).toEqual([
      'load repair',
      'rename restore-staging data',
      'normal start',
    ]);
  });

  it.each([null, CREATED_AT])(
    'opens and renames nothing while a reload left the latch held, and asks for a restart (%s)',
    async (number) => {
      // The connection of the restore's check may still be open on `restore-staging/`.
      latch.load().acquire();
      latch.reload();
      setNumber(files.fileStat, STAGING, number);
      const before = files.fileStat.snapshot();
      files.log.length = 0;

      expectFailed(await run(), 'latch-held', { restartRequired: true });

      expect(dataCalls()).toEqual([]);
      expect(files.fileStat.snapshot()).toEqual(before);
      expect(latch.held).toBe(true);
    },
  );
});
