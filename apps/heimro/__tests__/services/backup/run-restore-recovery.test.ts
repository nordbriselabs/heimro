import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import {
  DatabaseError,
  ensureDeviceId,
  runMigrations,
  setUpConnection,
  type DeviceId,
  type MigratedDatabase,
  type SyncDeps,
} from '@nordbrise/home-core';

import type { BackupReport } from '../../../services/backup/backup-service';
import { createDataLock, type DataLock } from '../../../services/backup/data-lock';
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
import { SnapshotRemovalFailedError } from '../../../services/database/snapshot-retention';
import type {
  OpenedDatabase,
  StartedDatabase,
  SyncDatabase,
} from '../../../services/database/start-database';
import {
  createFakeDatabaseFiles,
  FAKE_DOCUMENT_DIRECTORY,
  type FakeDatabaseFiles,
} from '../../../test-support/fake-database-files';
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
  createFakeDatabase,
  createFakeSwapFiles,
  DATA,
  dataSetAt,
  FAILED,
  MARKER,
  markerFor,
  PREVIOUS,
  real,
  ROLLBACK,
  setUpRestore,
  STAGING,
  startUpRow,
  type FakeConnection,
  type FakeDatabaseBehaviour,
  type FakeSwapFiles,
} from '../../../test-support/fake-restore-swap';

// As in start-after-restore.test.ts: these steps run on real SQLite in home-core's own tests.
jest.mock('@nordbrise/home-core', () => ({
  ...jest.requireActual<typeof import('@nordbrise/home-core')>('@nordbrise/home-core'),
  setUpConnection: jest.fn(),
  runMigrations: jest.fn(),
  ensureDeviceId: jest.fn(),
}));

const BUILD = '1.4.0';
const OLD_BUILD = '1.3.0';
const DEVICE_ID = '017f22e2-79b0-7cc3-98c4-dc0c0c07398f' as DeviceId;
const NOW = 1_798_999_999_999;
const syncDeps: SyncDeps = { clock: { now: () => new Date(NOW) }, newId: () => DEVICE_ID };

/** One device and what a run reports; fresh before each test. */
let files: FakeSwapFiles;
let latch: FakeRestoreLatchProcess;
let guard: FakeGuardFile;
let scope: SlotScope;
let lock: DataLock;
let behaviour: FakeDatabaseBehaviour;
let marker: RestoreMarkerReading;
let reports: BackupReport[];
let databaseErrors: unknown[];
/** What the slot held each time the latch was released. */
let heldAtRelease: (StartedDatabase | undefined)[];

/** One Drizzle database per fake connection, as the real adapter has it. */
const databases = new WeakMap<FakeConnection, SyncDatabase>();
function databaseOf(connection: FakeConnection): SyncDatabase {
  const known = databases.get(connection) ?? ({ connection } as unknown as SyncDatabase);
  databases.set(connection, known);
  return known;
}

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

function options(
  changes: Partial<RunRestoreRecoveryOptions<FakeConnection>> = {},
): RunRestoreRecoveryOptions<FakeConnection> {
  const database = createFakeDatabase(log(), behaviour);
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
    loadRepair: (setUp) => {
      log().push('load repair');
      return {
        files,
        database: {
          ...database,
          open: async () => {
            const connection = await database.open();
            setUp(databaseOf(connection));
            return connection;
          },
        },
        readMarker: async () => marker,
        now: () => NOW,
      };
    },
    asOpenedDatabase: (connection) => ({
      database: databaseOf(connection),
      close: () => database.close(connection),
    }),
    databaseStart: {
      files: createFakeDatabaseFiles(),
      syncDeps,
      reportError: (error) => databaseErrors.push(error),
    },
    startDatabase: () => {
      log().push('normal start');
      return readyStart();
    },
    report: (entry) => reports.push(entry),
    scope,
    ...changes,
  };
}

const run = (
  changes?: Partial<RunRestoreRecoveryOptions<FakeConnection>>,
): Promise<RestoreRecoveryRunResult> => runRestoreRecovery(options(changes));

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

/** The state after a pass whose marker is still there: `restored`, but no connection. */
function onlyThePassIsLeft(): void {
  files = createFakeSwapFiles();
  files.fileStat.addFile(real(`${DATA}/home.db`), 1);
  files.fileStat.addFile(real(MARKER), 200);
  latch = createFakeRestoreLatchProcess(files.log);
}

/** A state recovery refuses to touch: `data.failed/` next to `restore.json`. */
function unknownState(): void {
  files.fileStat.addDirectory(real(FAILED));
}

beforeEach(() => {
  jest.resetAllMocks();
  jest.mocked(setUpConnection).mockImplementation(() => undefined);
  jest.mocked(runMigrations).mockImplementation((database) => ({
    fromVersion: 2,
    toVersion: 2,
    appliedVersions: [],
    snapshotPath: null,
    database: database as MigratedDatabase,
  }));
  jest.mocked(ensureDeviceId).mockReturnValue(DEVICE_ID);
  files = createFakeSwapFiles();
  setUpRestore(files, { row: 'R11-second' });
  latch = createFakeRestoreLatchProcess(files.log);
  guard = createFakeGuardFile();
  scope = {};
  lock = createDataLock();
  behaviour = {};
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
      startDatabase: readyStart,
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
  it('hands over the checked connection, then releases the latch, then deletes the guard', async () => {
    const result = await run();

    expect(result.status).toBe('restored');
    expect(result.started.status.kind).toBe('ready');
    expect(result.started.connection?.database).toBe(
      jest.mocked(setUpConnection).mock.calls[0]?.[0],
    );
    expect(log().slice(0, 4)).toEqual([
      'guard create',
      'load latch',
      'acquire latch',
      'load repair',
    ]);
    expect(log().slice(-2)).toEqual(['release latch', 'guard remove']);
    expect(log().filter((call) => call === 'open')).toHaveLength(1);
    expect(log()).not.toContain('normal start');
    expect(heldAtRelease).toEqual([result.started]);
    expect(heldDatabase(scope)).toBe(result.started);
    expect(startUpRow(files.fileStat)).toBe('normal');
    expect(dataSetAt(files.fileStat, DATA)).toBe('restored');
    expect([latch.held, guard.text]).toEqual([false, null]);
    expect(reports).toEqual([]);
  });

  it.each<[string, RestoreRecoveryRunResult['status'], () => void]>([
    ['the pass was already done', 'restored', onlyThePassIsLeft],
    ['the check fails', 'undone', () => void (behaviour = { quickCheck: false })],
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
    onlyThePassIsLeft();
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

  it('keeps the latch when the handover leaves a connection that may be open', async () => {
    behaviour = { closeError: new Error('close') };
    jest.mocked(ensureDeviceId).mockImplementation(() => {
      throw new DatabaseError({ code: 'rollback-failed' });
    });

    const result = await run();

    expect(result).toMatchObject({
      status: 'restored',
      started: { status: { reason: 'rollback-failed', restartRequired: true } },
    });
    expect(result.started.connection).not.toBeNull();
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

  it('keeps the latch when a connection of the repair may be open', async () => {
    behaviour = { quickCheck: false, closeError: new Error('close') };

    const result = await run();

    expectFailed(result, 'rollback-close', { restartRequired: true });
    expect(log()).not.toContain('normal start');
    expect(log()).not.toContain('release latch');
    expect([latch.held, guard.text]).toEqual([true, null]);
  });

  it.each([
    ['closes', undefined, false],
    ['cannot close', new Error('close'), true],
  ])(
    'never counts a refused handover as a success, when it %s the connection',
    async (_label, closeError, mayBeOpen) => {
      if (closeError !== undefined) behaviour = { closeError };
      const held = readyStart();
      const { asOpenedDatabase } = options();

      const result = await run({
        asOpenedDatabase: (connection) => {
          scope.__nordbriseWalloryLiveDatabase = held;
          return asOpenedDatabase(connection);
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
      loadRepair: (setUp) => {
        scope.__nordbriseWalloryLiveDatabase = readyStart(other);
        return loadRepair(setUp);
      },
    });

    expectFailed(result, 'unknown-state', { restartRequired: true });
    expect(result.started.connection).toBe(other);
    expect(latch.held).toBe(true);
  });

  it('expects an open connection when a step throws against its contract', async () => {
    const result = await run({
      asOpenedDatabase: () => {
        throw new Error('/private/secret/path');
      },
    });

    expectFailed(result, 'unexpected', { restartRequired: true });
    expect(steps()).toEqual(['unexpected']);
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

describe('the copy R12 took before a migration (#353)', () => {
  const COPY = 'snapshots/pre-migration-1-2-500.db';
  const OLD_COPIES = [100, 200, 300].map((ms) => `snapshots/pre-migration-1-2-${ms}.db`);
  const inDocuments = (path: string): string => `${FAKE_DOCUMENT_DIRECTORY}/${path}`;
  let databaseFiles: FakeDatabaseFiles;

  beforeEach(() => {
    databaseFiles = createFakeDatabaseFiles();
    for (const path of ['data/home.db', ...OLD_COPIES]) databaseFiles.addFile(inDocuments(path));
  });

  const copies = (): string[] =>
    databaseFiles.entries().filter((path) => path.startsWith('snapshots/'));

  /** R12 migrates and takes `COPY`. */
  function migrates(): void {
    jest.mocked(runMigrations).mockImplementation((database) => {
      databaseFiles.addFile(inDocuments(COPY));
      return {
        fromVersion: 1,
        toVersion: 2,
        appliedVersions: [2],
        snapshotPath: inDocuments(COPY),
        database: database as MigratedDatabase,
      };
    });
  }

  const runWith = (changes: Partial<RunRestoreRecoveryOptions<FakeConnection>> = {}) =>
    run({
      databaseStart: {
        files: databaseFiles,
        syncDeps,
        reportError: (error) => databaseErrors.push(error),
      },
      ...changes,
    });

  it('is gone after the rollback, before the normal start can count it', async () => {
    migrates();
    behaviour = { quickCheck: false };
    let atStart: string[] = [];

    const result = await runWith({
      startDatabase: () => {
        expect(dataSetAt(files.fileStat, DATA)).toBe('old');
        atStart = copies();
        return readyStart();
      },
    });

    expect(result).toMatchObject({ status: 'undone', started: { status: { kind: 'ready' } } });
    expect(atStart).toEqual(OLD_COPIES);
    expect(databaseErrors).toEqual([]);
  });

  it('is not looked for after a rollback without a migration', async () => {
    behaviour = { quickCheck: false };

    expect((await runWith()).status).toBe('undone');

    expect(copies()).toEqual(OLD_COPIES);
    expect(databaseErrors).toEqual([]);
  });

  it('stays, and the result too, when it cannot be deleted', async () => {
    migrates();
    behaviour = { quickCheck: false };
    databaseFiles = {
      ...databaseFiles,
      remove: () => {
        throw new Error('/private/secret/path');
      },
    };

    const result = await runWith();

    expect(result).toMatchObject({ status: 'undone', started: { status: { kind: 'ready' } } });
    expect(copies()).toEqual([...OLD_COPIES, COPY]);
    expect(databaseErrors).toEqual([expect.any(SnapshotRemovalFailedError)]);
    expect([latch.held, guard.text]).toEqual([false, null]);
  });

  it('stays after a passed restore, with the newest two of the others', async () => {
    migrates();

    expect((await runWith()).status).toBe('restored');

    expect(copies()).toEqual([...OLD_COPIES.slice(1), COPY]);
  });

  it('stays when the rollback did not finish, also after the run that finishes it', async () => {
    migrates();
    behaviour = { quickCheck: false };
    const { rename } = files;
    files.rename = (from, to) => {
      if (to === FAILED) throw new Error('rename');
      rename(from, to);
    };
    expectFailed(await runWith(), 'rollback-failed');
    expect(copies()).toEqual([...OLD_COPIES, COPY]);

    // The next run did not take the copy itself, so it leaves it alone.
    files.rename = rename;
    expect((await runWith()).status).toBe('undone');

    expect(dataSetAt(files.fileStat, DATA)).toBe('old');
    expect(copies()).toEqual([...OLD_COPIES, COPY]);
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
  /** A run whose connection could not be closed, then a JavaScript reload. */
  async function leaveLatchHeldAndReload(): Promise<void> {
    behaviour = { quickCheck: false, closeError: new Error('close') };
    await run();
    expect(latch.held).toBe(true);
    latch.reload();
    scope = {};
    lock = createDataLock();
    behaviour = {};
    files.log.length = 0;
    reports = [];
  }

  it.each<[string, string | null, string | null]>([
    ['no file', null, null],
    ['counter 1', guardRecord(BUILD, 1), guardRecord(BUILD, 1)],
    ['counter 2', guardRecord(BUILD, 2), guardRecord(BUILD, 2)],
    ['another build', guardRecord(OLD_BUILD, 3), guardRecord(OLD_BUILD, 3)],
    ['an unreadable file', '{"bui', guardRecord(BUILD, 1)],
  ])('held: repairs and opens nothing, and puts back %s', async (_label, text, left) => {
    await leaveLatchHeldAndReload();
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
    await leaveLatchHeldAndReload();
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
    await leaveLatchHeldAndReload();
    latch.restart();

    const result = await run();

    expect(result.status).toBe('undone');
    expect(dataSetAt(files.fileStat, DATA)).toBe('old');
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
