import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import {
  DatabaseError,
  ensureDeviceId,
  runMigrations,
  type DatabaseErrorDetail,
  type DeviceId,
  type MigratedDatabase,
  type MigrationRun,
  type RunMigrationsOptions,
  type SyncDeps,
} from '@nordbrise/home-core';

import { createDataLock, type DataLock } from '../../../services/backup/data-lock';
import {
  heldDatabase,
  holdDatabase,
  releaseDatabase,
  type SlotScope,
} from '../../../services/database/live-database-slot';
import {
  createDatabaseStartRetry,
  UNEXPECTED_START,
  type DatabaseStartRetryDeps,
} from '../../../services/database/retry-database-start';
import {
  startDatabase,
  type DatabaseStatus,
  type OpenedDatabase,
  type StartedDatabase,
  type SyncDatabase,
} from '../../../services/database/start-database';
import {
  createFakeDatabaseFiles,
  FAKE_DOCUMENT_DIRECTORY,
  type FakeDatabaseFiles,
} from '../../../test-support/fake-database-files';

// As in start-database.test.ts: the home-core steps run on real SQLite in home-core's own tests.
// Here the retry runs the real `startDatabase` over fakes, so the order of close and open counts.
jest.mock('@nordbrise/home-core', () => ({
  ...jest.requireActual<typeof import('@nordbrise/home-core')>('@nordbrise/home-core'),
  setUpConnection: jest.fn(),
  runMigrations: jest.fn(),
  ensureDeviceId: jest.fn(),
}));

const mockedRun = jest.mocked(runMigrations);
const mockedEnsureDeviceId = jest.mocked(ensureDeviceId);

const DEVICE_ID = '017f22e2-79b0-7cc3-98c4-dc0c0c07398f' as DeviceId;
const FIRST_START = 1795107600000;
const DATA_DIRECTORY = `${FAKE_DOCUMENT_DIRECTORY}/data`;
const SNAPSHOTS_DIRECTORY = `${FAKE_DOCUMENT_DIRECTORY}/snapshots`;

const failedStatus = (overrides: Partial<Extract<DatabaseStatus, { kind: 'failed' }>> = {}) =>
  ({
    kind: 'failed',
    reason: 'migration-failed',
    restartRequired: false,
    storageFull: false,
    bytesNeeded: null,
    ...overrides,
  }) as const;

const readyStatus: DatabaseStatus = {
  kind: 'ready',
  database: { fake: 'migrated' } as unknown as MigratedDatabase,
  deviceId: DEVICE_ID,
  snapshotPath: null,
};

/** A connection whose `close` writes into `events`, or throws `closeError`. */
function connection(events: string[], closeError?: Error): OpenedDatabase {
  return {
    database: { fake: 'database' } as unknown as SyncDatabase,
    close: () => {
      events.push('close');
      if (closeError !== undefined) throw closeError;
    },
  };
}

describe('createDatabaseStartRetry', () => {
  let scope: SlotScope;
  let events: string[];
  let lock: DataLock;
  let reportError: jest.Mock<(error: unknown) => void>;
  let start: jest.Mock<() => StartedDatabase>;
  const newStart: StartedDatabase = {
    status: readyStatus,
    connection: { database: {} as SyncDatabase, close: () => undefined },
    dataFolder: 'ready',
  };

  function retryDeps(overrides: Partial<DatabaseStartRetryDeps> = {}): DatabaseStartRetryDeps {
    return { start, recoveryNeed: () => 'not-needed', lock, reportError, scope, ...overrides };
  }

  beforeEach(() => {
    scope = {};
    events = [];
    lock = createDataLock();
    reportError = jest.fn<(error: unknown) => void>();
    start = jest.fn(() => {
      // The slot must be empty, and the old connection closed, before the start opens home.db.
      events.push(heldDatabase(scope) === undefined ? 'start on an empty slot' : 'start too early');
      return newStart;
    });
  });

  describe('refusals', () => {
    it('refuses while no start ran yet: the first start is startDatabaseOnce’s job', async () => {
      await expect(createDatabaseStartRetry(retryDeps())()).resolves.toEqual({
        kind: 'not-in-safe-mode',
      });
      expect(start).not.toHaveBeenCalled();
      expect(heldDatabase(scope)).toBeUndefined();
    });

    it('refuses on a ready database and leaves its connection open', async () => {
      const held: StartedDatabase = {
        status: readyStatus,
        connection: connection(events),
        dataFolder: 'ready',
      };
      holdDatabase(held, scope);

      await expect(createDatabaseStartRetry(retryDeps())()).resolves.toEqual({
        kind: 'not-in-safe-mode',
      });
      expect(events).toEqual([]);
      expect(heldDatabase(scope)).toBe(held);
    });

    it.each([
      ['without a connection (closed after a failed ROLLBACK)', null],
      ['with the connection a failed close left', 'connection'],
    ] as const)(
      'never runs on a status with restartRequired, %s',
      async (_label, connectionKind) => {
        const held: StartedDatabase = {
          status: failedStatus({ restartRequired: true }),
          connection: connectionKind === null ? null : connection(events),
          dataFolder: 'ready',
        };
        holdDatabase(held, scope);

        await expect(createDatabaseStartRetry(retryDeps())()).resolves.toEqual({
          kind: 'restart-required',
          cause: 'status-requires-restart',
          failure: { status: held.status, hasConnection: connectionKind !== null },
        });
        expect(events).toEqual([]);
        expect(start).not.toHaveBeenCalled();
        expect(heldDatabase(scope)).toBe(held);
      },
    );

    it.each([
      ['database-newer-than-app', 'database-newer-than-app'],
      ['migration-history-mismatch', 'migration-history-mismatch'],
      ['data-folder-unexpected', 'data-folder-unexpected'],
    ] as const)(
      'refuses %s, where safe mode offers no retry, and leaves the connection open',
      async (_label, reason) => {
        const held: StartedDatabase = {
          status: failedStatus({ reason }),
          connection: connection(events),
          dataFolder: 'ready',
        };
        holdDatabase(held, scope);

        await expect(createDatabaseStartRetry(retryDeps())()).resolves.toEqual({
          kind: 'retry-cannot-help',
          failure: { status: held.status, hasConnection: true },
        });
        expect(events).toEqual([]);
        expect(start).not.toHaveBeenCalled();
        expect(heldDatabase(scope)).toBe(held);
      },
    );

    it('retries database-newer-than-app when storage ran out, as safe mode offers', async () => {
      holdDatabase(
        {
          status: failedStatus({ reason: 'database-newer-than-app', storageFull: true }),
          connection: null,
          dataFolder: 'ready',
        },
        scope,
      );

      await expect(createDatabaseStartRetry(retryDeps())()).resolves.toEqual({
        kind: 'retried',
        failure: null,
      });
      expect(start).toHaveBeenCalledTimes(1);
    });
  });

  describe('closing before starting again', () => {
    it('closes the held connection, then starts on an empty slot and holds the new start', async () => {
      holdDatabase(
        { status: failedStatus(), connection: connection(events), dataFolder: 'ready' },
        scope,
      );

      const outcome = await createDatabaseStartRetry(retryDeps())();

      expect(outcome).toEqual({ kind: 'retried', failure: null });
      expect(events).toEqual(['close', 'start on an empty slot']);
      expect(heldDatabase(scope)).toBe(newStart);
      expect(reportError).not.toHaveBeenCalled();
    });

    it('starts without closing when the failed start holds no connection', async () => {
      holdDatabase(
        { status: failedStatus({ reason: 'unexpected' }), connection: null, dataFolder: null },
        scope,
      );

      await expect(createDatabaseStartRetry(retryDeps())()).resolves.toEqual({
        kind: 'retried',
        failure: null,
      });
      expect(events).toEqual(['start on an empty slot']);
    });

    it('starts nothing if close throws, and marks the held status restartRequired', async () => {
      const closeError = new Error('SQLITE_BUSY');
      const stillOpen = connection(events, closeError);
      holdDatabase({ status: failedStatus(), connection: stillOpen, dataFolder: 'ready' }, scope);
      const retry = createDatabaseStartRetry(retryDeps());

      const marked = failedStatus({ restartRequired: true });
      await expect(retry()).resolves.toEqual({
        kind: 'restart-required',
        cause: 'close-failed',
        failure: { status: marked, hasConnection: true },
      });
      expect(start).not.toHaveBeenCalled();
      expect(reportError).toHaveBeenCalledWith(closeError);
      // The connection that may still be open stays the one handle; the screen shows "restart".
      expect(heldDatabase(scope)).toEqual({
        status: marked,
        connection: stillOpen,
        dataFolder: 'ready',
      });

      // A second tap never tries to close or start again.
      await expect(retry()).resolves.toEqual({
        kind: 'restart-required',
        cause: 'status-requires-restart',
        failure: { status: marked, hasConnection: true },
      });
      expect(events).toEqual(['close']);
      expect(start).not.toHaveBeenCalled();
    });

    it('stays in safe mode with the new status when the start fails again', async () => {
      const failedAgain: StartedDatabase = {
        status: failedStatus({ reason: 'snapshot-failed', storageFull: true }),
        connection: connection(events),
        dataFolder: 'ready',
      };
      start.mockReturnValue(failedAgain);
      holdDatabase(
        { status: failedStatus(), connection: connection(events), dataFolder: 'ready' },
        scope,
      );

      await expect(createDatabaseStartRetry(retryDeps())()).resolves.toEqual({
        kind: 'retried',
        failure: { status: failedAgain.status, hasConnection: true },
      });
      expect(heldDatabase(scope)).toBe(failedAgain);
    });

    it('reports a failed start without a connection as such', async () => {
      const failedAgain: StartedDatabase = {
        status: failedStatus({ reason: 'connection-setup-failed' }),
        connection: null,
        dataFolder: 'ready',
      };
      start.mockReturnValue(failedAgain);
      holdDatabase({ status: failedStatus(), connection: null, dataFolder: 'ready' }, scope);

      await expect(createDatabaseStartRetry(retryDeps())()).resolves.toEqual({
        kind: 'retried',
        failure: { status: failedAgain.status, hasConnection: false },
      });
    });

    it('holds a failed unexpected start without a connection if the start itself throws', async () => {
      const wiringError = new Error('wiring');
      start.mockImplementation(() => {
        throw wiringError;
      });
      holdDatabase(
        { status: failedStatus(), connection: connection(events), dataFolder: 'ready' },
        scope,
      );

      const outcome = await createDatabaseStartRetry(retryDeps())();

      const unexpected = failedStatus({ reason: 'unexpected' });
      expect(outcome).toEqual({
        kind: 'retried',
        failure: { status: unexpected, hasConnection: false },
      });
      expect(heldDatabase(scope)).toEqual({
        status: unexpected,
        connection: null,
        dataFolder: null,
      });
      expect(reportError).toHaveBeenCalledWith(wiringError);
    });
  });

  describe('an interrupted restore found by the retry (ADR-0046 §1)', () => {
    const recoveryLock = failedStatus({ reason: 'restore-recovery-failed' });

    it.each([
      ['an open connection', true],
      ['no connection', false],
    ])(
      'opens nothing and locks the slot for the repair, after a start with %s',
      async (_label, isOpen) => {
        const held = isOpen ? connection(events) : null;
        holdDatabase({ status: failedStatus(), connection: held, dataFolder: 'ready' }, scope);
        const recoveryNeed = jest.fn(() => {
          events.push('asked');
          return 'needed' as const;
        });

        const outcome = await createDatabaseStartRetry(retryDeps({ recoveryNeed }))();

        expect(outcome).toEqual({ kind: 'repair-needed' });
        expect(events).toEqual(isOpen ? ['close', 'asked'] : ['asked']);
        expect(start).not.toHaveBeenCalled();
        expect(heldDatabase(scope)).toEqual({
          status: recoveryLock,
          connection: null,
          dataFolder: 'unexpected',
        });
      },
    );

    it('is not repaired while the old connection may still be open', async () => {
      const stillOpen = connection(events, new Error('SQLITE_BUSY'));
      holdDatabase({ status: failedStatus(), connection: stillOpen, dataFolder: 'ready' }, scope);
      const recoveryNeed = jest.fn(() => 'needed' as const);

      const outcome = await createDatabaseStartRetry(retryDeps({ recoveryNeed }))();

      expect(outcome).toMatchObject({ kind: 'restart-required', cause: 'close-failed' });
      expect(recoveryNeed).not.toHaveBeenCalled();
      expect(heldDatabase(scope)?.connection).toBe(stillOpen);
    });

    it('opens nothing while nobody knows, and starts once the folder can be read again', async () => {
      holdDatabase({ status: failedStatus(), connection: null, dataFolder: 'ready' }, scope);
      const recoveryNeed = jest
        .fn<DatabaseStartRetryDeps['recoveryNeed']>()
        .mockReturnValueOnce('unknown')
        .mockReturnValueOnce('not-needed');
      const retry = createDatabaseStartRetry(retryDeps({ recoveryNeed }));

      expect(await retry()).toEqual({
        kind: 'retried',
        failure: { status: failedStatus({ reason: 'unexpected' }), hasConnection: false },
      });
      expect(start).not.toHaveBeenCalled();
      expect(heldDatabase(scope)).toBe(UNEXPECTED_START);

      expect(await retry()).toEqual({ kind: 'retried', failure: null });
      expect(heldDatabase(scope)).toBe(newStart);
    });
  });

  // Architect's finding on #360: a logger that throws must never leave the slot empty or unmarked.
  describe('when reportError itself throws', () => {
    beforeEach(() => {
      reportError.mockImplementation(() => {
        throw new Error('logger');
      });
    });

    it('still holds the status marked restartRequired after a failed close', async () => {
      const closeError = new Error('SQLITE_BUSY');
      const stillOpen = connection(events, closeError);
      holdDatabase({ status: failedStatus(), connection: stillOpen, dataFolder: 'ready' }, scope);

      const outcome = await createDatabaseStartRetry(retryDeps())();

      const marked = failedStatus({ restartRequired: true });
      expect(outcome).toEqual({
        kind: 'restart-required',
        cause: 'close-failed',
        failure: { status: marked, hasConnection: true },
      });
      expect(heldDatabase(scope)).toEqual({
        status: marked,
        connection: stillOpen,
        dataFolder: 'ready',
      });
      expect(reportError).toHaveBeenCalledWith(closeError);
      expect(start).not.toHaveBeenCalled();
    });

    it('still holds the failed unexpected start when the start throws', async () => {
      const wiringError = new Error('wiring');
      start.mockImplementation(() => {
        throw wiringError;
      });
      holdDatabase({ status: failedStatus(), connection: null, dataFolder: 'ready' }, scope);

      const outcome = await createDatabaseStartRetry(retryDeps())();

      const unexpected = failedStatus({ reason: 'unexpected' });
      expect(outcome).toEqual({
        kind: 'retried',
        failure: { status: unexpected, hasConnection: false },
      });
      expect(heldDatabase(scope)).toEqual({
        status: unexpected,
        connection: null,
        dataFolder: null,
      });
      expect(reportError).toHaveBeenCalledWith(wiringError);
    });
  });

  describe('concurrency', () => {
    it('joins a second call while the first runs: one close, one start', async () => {
      holdDatabase(
        { status: failedStatus(), connection: connection(events), dataFolder: 'ready' },
        scope,
      );
      const retry = createDatabaseStartRetry(retryDeps());

      const first = retry();
      const second = retry();

      expect(second).toBe(first);
      await expect(first).resolves.toEqual({ kind: 'retried', failure: null });
      expect(events).toEqual(['close', 'start on an empty slot']);
    });

    it('runs again after the first settled, and refuses once the database is ready', async () => {
      holdDatabase(
        { status: failedStatus(), connection: connection(events), dataFolder: 'ready' },
        scope,
      );
      const retry = createDatabaseStartRetry(retryDeps());

      await retry();

      await expect(retry()).resolves.toEqual({ kind: 'not-in-safe-mode' });
      expect(start).toHaveBeenCalledTimes(1);
    });

    it('waits for an operation that holds the data lock, and blocks writes while it runs', async () => {
      holdDatabase(
        { status: failedStatus(), connection: connection(events), dataFolder: 'ready' },
        scope,
      );
      let releaseBackup: () => void = () => undefined;
      const backup = lock.runExclusive(
        () =>
          new Promise<void>((resolve) => {
            releaseBackup = resolve;
          }),
        { blocksWrites: false },
      );
      let writesBlockedDuringStart: boolean | null = null;
      start.mockImplementation(() => {
        writesBlockedDuringStart = lock.writesBlocked();
        return newStart;
      });

      const retry = createDatabaseStartRetry(retryDeps())();
      await Promise.resolve();
      await Promise.resolve();

      // The backup still reads through the held connection: nothing closed yet.
      expect(events).toEqual([]);
      releaseBackup();
      await backup;
      await expect(retry).resolves.toMatchObject({ kind: 'retried' });
      expect(events).toEqual(['close']);
      expect(writesBlockedDuringStart).toBe(true);
      expect(lock.writesBlocked()).toBe(false);
    });

    it('lets a lock rejection through and can be called again afterwards', async () => {
      const lockError = new Error('lock');
      let lockCalls = 0;
      const failingLock: DatabaseStartRetryDeps['lock'] = {
        runExclusive: <T>(operation: () => Promise<T>): Promise<T> => {
          lockCalls += 1;
          return lockCalls === 1 ? Promise.reject(lockError) : operation();
        },
      };
      holdDatabase(
        { status: failedStatus(), connection: connection(events), dataFolder: 'ready' },
        scope,
      );
      const retry = createDatabaseStartRetry(retryDeps({ lock: failingLock }));

      await expect(retry()).rejects.toBe(lockError);
      await expect(retry()).resolves.toMatchObject({ kind: 'retried' });
    });

    it('uses the globalThis slot when no scope is given', async () => {
      try {
        globalThis.__nordbriseWalloryLiveDatabase = {
          status: failedStatus(),
          connection: connection(events),
          dataFolder: 'ready',
        };

        const recoveryNeed = () => 'not-needed' as const;
        await createDatabaseStartRetry({
          start: () => newStart,
          recoveryNeed,
          lock,
          reportError,
        })();

        expect(globalThis.__nordbriseWalloryLiveDatabase).toBe(newStart);
      } finally {
        globalThis.__nordbriseWalloryLiveDatabase = undefined;
      }
    });
  });

  // Architect's acceptance criterion 3 for #60, step 2: a commit whose outcome is uncertain kept its
  // copy without a cleanupError, so no restart is required. The retry runs the real start again;
  // the migration history decides whether the migration already landed (home-core's runner, mocked
  // here by what it would return).
  describe('after migration-failed with commit-uncertain and no cleanupError', () => {
    const KEPT_COPY = `${SNAPSHOTS_DIRECTORY}/pre-migration-1-2-${FIRST_START}.db`;
    let files: FakeDatabaseFiles;
    let now: number;
    let opened: string[];

    const syncDeps: SyncDeps = {
      clock: { now: () => new Date(now) },
      newId: () => DEVICE_ID,
    };

    function realStart(): StartedDatabase {
      return startDatabase({
        open: (directory) => {
          opened.push(directory);
          return connection(events);
        },
        files,
        syncDeps,
        reportError,
      });
    }

    /** The runner kept its copy and threw commit-uncertain, as home-core does. */
    function commitUncertain(copyPath: string): DatabaseError {
      files.addFile(copyPath);
      const detail: DatabaseErrorDetail = {
        code: 'migration-failed',
        step: 'commit',
        version: 2,
        statementIndex: 0,
        reason: 'error',
        snapshotPath: copyPath,
        snapshotKept: 'commit-uncertain',
      };
      return new DatabaseError(detail, { cause: new Error('driver') });
    }

    function copyOf(options: RunMigrationsOptions): string {
      const copy = options.copyBeforeMigrating;
      if (copy.kind !== 'vacuum-into') throw new Error('expected a vacuum-into copy');
      return copy.pathFor({ fromVersion: 1, toVersion: 2 });
    }

    function migrated(run: Partial<MigrationRun>): MigrationRun {
      return {
        fromVersion: 1,
        toVersion: 2,
        appliedVersions: [],
        snapshotPath: null,
        database: { fake: 'migrated' } as unknown as MigratedDatabase,
        ...run,
      };
    }

    function snapshotEntries(): readonly string[] {
      return files.entries().filter((entry) => entry.startsWith('snapshots/'));
    }

    beforeEach(() => {
      jest.resetAllMocks();
      files = createFakeDatabaseFiles();
      files.addFile(`${DATA_DIRECTORY}/home.db`);
      now = FIRST_START;
      opened = [];
      mockedEnsureDeviceId.mockReturnValue(DEVICE_ID);
      mockedRun.mockImplementationOnce((_db, options) => {
        throw commitUncertain(copyOf(options));
      });
      holdDatabase(realStart(), scope);
    });

    it('starts in safe mode without restartRequired and keeps the copy and the connection', () => {
      const held = heldDatabase(scope);

      expect(held?.status).toEqual(failedStatus());
      expect(held?.connection).not.toBeNull();
      expect(snapshotEntries()).toEqual([`snapshots/pre-migration-1-2-${FIRST_START}.db`]);
    });

    it('leaves safe mode when the history shows the migration landed, and keeps the copy', async () => {
      now = FIRST_START + 1_000;
      mockedRun.mockReturnValueOnce(migrated({ fromVersion: 2, toVersion: 2 }));

      const outcome = await createDatabaseStartRetry(retryDeps({ start: realStart }))();

      expect(outcome).toEqual({ kind: 'retried', failure: null });
      expect(events).toEqual(['close']);
      expect(opened).toEqual([DATA_DIRECTORY, DATA_DIRECTORY]);
      // No new copy was taken, so nothing is pruned: the kept copy stays.
      expect(files.exists(KEPT_COPY)).toBe(true);
      expect(snapshotEntries()).toHaveLength(1);
    });

    it('migrates again with a new copy when the history shows it did not land, keeping both', async () => {
      now = FIRST_START + 1_000;
      mockedRun.mockImplementationOnce((_db, options) => {
        const copyPath = copyOf(options);
        files.addFile(copyPath);
        return migrated({ fromVersion: 1, appliedVersions: [2], snapshotPath: copyPath });
      });

      const outcome = await createDatabaseStartRetry(retryDeps({ start: realStart }))();

      expect(outcome).toEqual({ kind: 'retried', failure: null });
      // The retention keeps the newest three copies: the kept one and the new one both stay.
      expect(snapshotEntries()).toEqual([
        `snapshots/pre-migration-1-2-${FIRST_START}.db`,
        `snapshots/pre-migration-1-2-${FIRST_START + 1_000}.db`,
      ]);
    });

    it('keeps one more copy for each retry that fails commit-uncertain again', async () => {
      const retry = createDatabaseStartRetry(retryDeps({ start: realStart }));
      for (const later of [1_000, 2_000, 3_000]) {
        now = FIRST_START + later;
        mockedRun.mockImplementationOnce((_db, options) => {
          throw commitUncertain(copyOf(options));
        });

        await expect(retry()).resolves.toEqual({
          kind: 'retried',
          failure: { status: failedStatus(), hasConnection: true },
        });
      }

      // No start succeeded, so no retention ran: every copy stays until one does (ADR-0012,
      // amendment 3).
      expect(snapshotEntries()).toHaveLength(4);
      expect(events).toEqual(['close', 'close', 'close']);
    });

    it('with a cleanupError instead, requires a restart: no retry runs and the copy stays', async () => {
      // Replace the held start by one whose commit-uncertain carries a cleanupError.
      releaseDatabase(scope);
      files = createFakeDatabaseFiles();
      files.addFile(`${DATA_DIRECTORY}/home.db`);
      events.length = 0;
      opened = [];
      mockedRun.mockImplementationOnce((_db, options) => {
        const error = commitUncertain(copyOf(options));
        throw new DatabaseError(error.detail, { cleanupError: new Error('rollback') });
      });
      holdDatabase(realStart(), scope);
      const held = heldDatabase(scope);
      expect(held).toEqual({
        status: failedStatus({ restartRequired: true }),
        connection: null,
        dataFolder: 'ready',
      });

      now = FIRST_START + 1_000;
      const outcome = await createDatabaseStartRetry(retryDeps({ start: realStart }))();

      expect(outcome).toEqual({
        kind: 'restart-required',
        cause: 'status-requires-restart',
        failure: { status: failedStatus({ restartRequired: true }), hasConnection: false },
      });
      expect(opened).toEqual([DATA_DIRECTORY]);
      expect(heldDatabase(scope)).toBe(held);
      expect(snapshotEntries()).toEqual([`snapshots/pre-migration-1-2-${FIRST_START}.db`]);
    });
  });
});
