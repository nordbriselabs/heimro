import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import {
  DatabaseError,
  ensureDeviceId,
  runMigrations,
  type DeviceId,
  type MigratedDatabase,
} from '@nordbrise/home-core';
import type { SQLiteDatabase } from 'expo-sqlite';

import { createDataLock } from '../../../services/backup/data-lock';
import {
  retryRestoreRecovery,
  runRestoreRecovery,
  type RunRestoreRecoveryOptions,
} from '../../../services/backup/run-restore-recovery';
import { closeAfterRollbackFailed } from '../../../services/database/close-after-rollback-failed';
import {
  closeBeforeSwap,
  type CloseBeforeSwapResult,
} from '../../../services/database/close-before-swap';
import {
  closeConfirmed,
  RestoredConnectionNotClosedError,
} from '../../../services/database/close-confirmed';
import { holdRestoreRecoveryFailed } from '../../../services/database/hold-restore-recovery-failed';
import {
  heldDatabase,
  startDatabaseOnce,
  type SlotScope,
} from '../../../services/database/live-database-slot';
import { createDatabaseStartRetry } from '../../../services/database/retry-database-start';
import {
  createRestoredDatabaseStart,
  startDatabaseAfterRestore,
} from '../../../services/database/start-after-restore';
import type {
  OpenedDatabase,
  StartedDatabase,
  SyncDatabase,
} from '../../../services/database/start-database';
import { createFakeDatabaseFiles } from '../../../test-support/fake-database-files';

// As in start-after-restore.test.ts: the home-core steps run on real SQLite in home-core's tests.
jest.mock('@nordbrise/home-core', () => ({
  ...jest.requireActual<typeof import('@nordbrise/home-core')>('@nordbrise/home-core'),
  setUpConnection: jest.fn(),
  runMigrations: jest.fn(),
  ensureDeviceId: jest.fn(),
}));

const DEVICE_ID = '019a0000-0000-7000-8000-0000000000aa' as DeviceId;

/** How a fake native connection behaves on `closeSync()`. */
type Closing = 'closes' | 'throws' | 'still-answers';

interface FakeConnection extends OpenedDatabase {
  readonly calls: string[];
  readonly isOpen: () => boolean;
}

const closeError = new Error('close failed');

/** A connection over a fake expo-sqlite client, closed with the app's own confirmed close. */
function connection(closing: Closing = 'closes'): FakeConnection {
  const calls: string[] = [];
  let open = true;
  const client = {
    closeSync: () => {
      calls.push('closeSync');
      if (closing === 'throws') throw closeError;
      if (closing === 'closes') open = false;
    },
    isInTransactionSync: () => {
      calls.push('isInTransactionSync');
      if (!open) throw new Error('Access to closed resource');
      return false;
    },
  } as unknown as SQLiteDatabase;
  return {
    calls,
    isOpen: () => open,
    database: { client } as unknown as SyncDatabase,
    close: () => closeConfirmed(client),
  };
}

function ready(opened: OpenedDatabase): StartedDatabase {
  return {
    status: {
      kind: 'ready',
      database: opened.database as MigratedDatabase,
      deviceId: DEVICE_ID,
      snapshotPath: null,
    },
    connection: opened,
    dataFolder: 'ready',
  };
}

function failedStart(opened: OpenedDatabase | null, restartRequired = false): StartedDatabase {
  return {
    status: {
      kind: 'failed',
      reason: 'migration-failed',
      restartRequired,
      storageFull: true,
      bytesNeeded: 5,
    },
    connection: opened,
    dataFolder: 'ready',
  };
}

/** What the slot holds after R10: the placeholder, or the lock with `restartRequired`. */
function locked(restartRequired: boolean, opened: OpenedDatabase | null = null): StartedDatabase {
  return {
    status: {
      kind: 'failed',
      reason: 'restore-recovery-failed',
      restartRequired,
      storageFull: false,
      bytesNeeded: null,
    },
    connection: opened,
    dataFolder: 'unexpected',
  };
}

let scope: SlotScope;
let reportError: jest.Mock<(error: unknown) => void>;

function hold(started: StartedDatabase | undefined): void {
  scope.__nordbriseWalloryLiveDatabase = started;
}

function close(safetyBackupConnection: OpenedDatabase | null = null): CloseBeforeSwapResult {
  return closeBeforeSwap({ safetyBackupConnection, reportError, scope });
}

beforeEach(() => {
  scope = {};
  reportError = jest.fn<(error: unknown) => void>();
  jest.mocked(runMigrations).mockImplementation((database) => ({
    fromVersion: 2,
    toVersion: 2,
    appliedVersions: [],
    snapshotPath: null,
    database: database as MigratedDatabase,
  }));
  jest.mocked(ensureDeviceId).mockReturnValue(DEVICE_ID);
});

afterEach(() => {
  globalThis.__nordbriseWalloryLiveDatabase = undefined;
});

describe('closeBeforeSwap, shown closed', () => {
  it('closes the live connection, confirms it and holds the placeholder', () => {
    const live = connection();
    hold(ready(live));

    const result = close();

    expect(live.calls).toEqual(['closeSync', 'isInTransactionSync']);
    expect(result).toEqual({ outcome: 'closed', started: locked(false) });
    expect(heldDatabase(scope)).toEqual(locked(false));
    expect(reportError).not.toHaveBeenCalled();
  });

  it('never leaves the slot empty', () => {
    const live = connection();
    const seen: (StartedDatabase | undefined)[] = [];
    let current: StartedDatabase | undefined = ready(live);
    const watched: SlotScope = Object.defineProperty({}, '__nordbriseWalloryLiveDatabase', {
      get: () => current,
      set: (started: StartedDatabase | undefined) => {
        seen.push(started);
        current = started;
      },
    });

    closeBeforeSwap({ safetyBackupConnection: null, reportError, scope: watched });

    expect(seen).toEqual([locked(false)]);
  });

  it.each([
    ['an empty slot', undefined],
    ['a failed start without a connection', failedStart(null)],
  ])('is done at once with %s', (_label, held) => {
    hold(held);

    expect(close().outcome).toBe('closed');
    expect(heldDatabase(scope)).toEqual(locked(false));
  });

  it('closes the connection of a failed start', () => {
    const live = connection();
    hold(failedStart(live));

    expect(close().outcome).toBe('closed');
    expect(live.isOpen()).toBe(false);
    expect(heldDatabase(scope)).toEqual(locked(false));
  });

  it('closes and confirms a connection opened only for the safety backup', () => {
    const backup = connection();
    hold(failedStart(null));

    expect(close(backup).outcome).toBe('closed');
    expect(backup.calls).toEqual(['closeSync', 'isInTransactionSync']);
    expect(heldDatabase(scope)).toEqual(locked(false));
  });

  it('uses the globalThis slot by default', () => {
    const live = connection();
    globalThis.__nordbriseWalloryLiveDatabase = ready(live);

    closeBeforeSwap({ safetyBackupConnection: null, reportError });

    expect(live.isOpen()).toBe(false);
    expect(heldDatabase()).toEqual(locked(false));
  });
});

describe('while the slot holds the placeholder', () => {
  it('startDatabaseOnce and the retry of safe mode open nothing', async () => {
    hold(ready(connection()));
    close();
    const start = jest.fn(() => ready(connection()));

    expect(startDatabaseOnce(start, scope)).toEqual(locked(false));
    const retry = createDatabaseStartRetry({
      start,
      recoveryNeed: () => 'not-needed',
      lock: createDataLock(),
      reportError,
      scope,
    });
    await expect(retry()).resolves.toMatchObject({ kind: 'retry-cannot-help' });
    expect(start).not.toHaveBeenCalled();
  });

  // "Erneut versuchen" of the repair holds its own, equal start before it waits for the data lock.
  it.each([
    ['as R10 left it', false],
    ['replaced by an equal one', true],
  ])('handOver takes it, %s', (_label, replaced) => {
    hold(ready(connection()));
    const placeholder = close().started;
    if (replaced) {
      holdRestoreRecoveryFailed({ restartRequired: false, scope });
      expect(heldDatabase(scope)).not.toBe(placeholder);
    }
    const files = createFakeDatabaseFiles();
    const syncDeps = { clock: { now: () => new Date(0) }, newId: () => DEVICE_ID };
    const restored = createRestoredDatabaseStart({ files, syncDeps, reportError, scope });
    const checked = connection();
    restored.setUp(checked.database);

    expect(restored.handOver(checked)).toMatchObject({ outcome: 'held', strayConnection: false });
    expect(heldDatabase(scope)).toEqual(ready(checked));
  });

  it.each([
    ['as R10 left it', false],
    ['replaced by an equal one', true],
  ])('startDatabaseAfterRestore takes it, %s', (_label, replaced) => {
    hold(ready(connection()));
    close();
    if (replaced) holdRestoreRecoveryFailed({ restartRequired: false, scope });
    const reopened = ready(connection());

    const result = startDatabaseAfterRestore({ start: () => reopened, reportError, scope });

    expect(result).toEqual({ outcome: 'held', started: reopened, strayConnection: false });
    expect(heldDatabase(scope)).toBe(reopened);
  });
});

describe('closeBeforeSwap, not shown closed', () => {
  it.each([
    ['closing throws', 'throws', closeError],
    ['the connection still answers', 'still-answers', undefined],
  ] as const)('requires a restart and keeps the connection named when %s', (_l, closing, cause) => {
    const live = connection(closing);
    hold(ready(live));

    const result = close();

    expect(result).toEqual({ outcome: 'restart-required', started: locked(true, live) });
    expect(heldDatabase(scope)?.connection).toBe(live);
    expect(heldDatabase(scope)).toEqual(locked(true, live));
    expect(reportError).toHaveBeenCalledTimes(1);
    const reported = reportError.mock.calls[0]?.[0];
    expect(reported).toBeInstanceOf(RestoredConnectionNotClosedError);
    expect((reported as Error).cause).toBe(cause);
  });

  it.each(['throws', 'still-answers'] as const)(
    'names the connection of the safety backup when it %s',
    (closing) => {
      const backup = connection(closing);
      hold(failedStart(null));

      expect(close(backup).outcome).toBe('restart-required');
      expect(heldDatabase(scope)?.connection).toBe(backup);
      expect(heldDatabase(scope)).toEqual(locked(true, backup));
    },
  );

  it('closes the safety backup too when the held connection stays open, and names the held one', () => {
    const live = connection('throws');
    const backup = connection();
    hold(failedStart(live));

    expect(close(backup).outcome).toBe('restart-required');
    expect(backup.isOpen()).toBe(false);
    expect(heldDatabase(scope)?.connection).toBe(live);
  });

  it('names the held connection and reports both when neither closes', () => {
    const live = connection('throws');
    hold(failedStart(live));

    close(connection('still-answers'));

    expect(heldDatabase(scope)?.connection).toBe(live);
    expect(reportError).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['names no connection', null],
    ['names one', connection()],
  ])('never takes back a restart the held start requires, if it %s', (_label, named) => {
    hold(failedStart(named, true));

    expect(close()).toEqual({ outcome: 'restart-required', started: locked(true, named) });
    expect(heldDatabase(scope)?.connection).toBe(named);
    expect(named?.calls ?? []).toEqual([]);
  });

  it('requires a restart for a ready start without a connection, and closes the other one', () => {
    const backup = connection();
    hold({ ...ready(connection()), connection: null });

    expect(close(backup)).toEqual({ outcome: 'restart-required', started: locked(true) });
    expect(backup.isOpen()).toBe(false);
  });

  it('updates the slot before it reports, and drops what the report throws', () => {
    const live = connection('throws');
    hold(ready(live));
    const seen: unknown[] = [];

    const result = closeBeforeSwap({
      safetyBackupConnection: null,
      reportError: () => {
        seen.push(heldDatabase(scope));
        throw new Error('logger');
      },
      scope,
    });

    expect(result.outcome).toBe('restart-required');
    expect(seen).toEqual([locked(true, live)]);
  });

  it('opens home.db no more in this runtime, and starts no repair and no handover', async () => {
    const live = connection('still-answers');
    hold(ready(live));
    close();
    const held = heldDatabase(scope);
    const start = jest.fn(() => ready(connection()));
    const lock = createDataLock();

    expect(startDatabaseOnce(start, scope)).toBe(held);
    const retry = createDatabaseStartRetry({
      start,
      recoveryNeed: () => 'needed',
      lock,
      reportError,
      scope,
    });
    await expect(retry()).resolves.toMatchObject({
      kind: 'restart-required',
      cause: 'status-requires-restart',
    });

    const loadLatch = jest.fn(() => {
      throw new Error('the repair must not start');
    });
    // Only what a refused run reads; every other dependency would throw as undefined.
    const repair = {
      lock,
      noticeDrawn: Promise.resolve(),
      loadLatch,
      startDatabase: start,
      report: () => undefined,
      scope,
    } as unknown as RunRestoreRecoveryOptions;
    await expect(runRestoreRecovery(repair)).resolves.toMatchObject({
      status: 'failed',
      failure: 'database-in-use',
      restartRequired: true,
    });
    await expect(retryRestoreRecovery(repair)).resolves.toMatchObject({
      status: 'not-started',
      reason: 'restart-required',
    });

    expect(startDatabaseAfterRestore({ start, reportError, scope })).toMatchObject({
      outcome: 'refused',
      strayConnection: true,
    });
    expect(start).not.toHaveBeenCalled();
    expect(loadLatch).not.toHaveBeenCalled();
    expect(heldDatabase(scope)).toBe(held);
  });
});

/** Code with a direct connection, such as the final delete, whose ROLLBACK fails after R10. */
describe('a ROLLBACK that fails after R10', () => {
  const rollbackFailedOn = (opened: OpenedDatabase): void =>
    closeAfterRollbackFailed(opened.database as MigratedDatabase, { reportError, scope });

  it('finds the old connection closed and leaves the placeholder', () => {
    const old = connection();
    hold(ready(old));
    close();

    rollbackFailedOn(old);

    expect(old.isOpen()).toBe(false);
    expect(old.calls).toEqual(['closeSync', 'isInTransactionSync']);
    expect(heldDatabase(scope)).toEqual(locked(false));
  });

  it('finds the old connection closed and never closes the new one', () => {
    const old = connection();
    hold(ready(old));
    close();
    const renewed = connection();
    const started = ready(renewed);
    startDatabaseAfterRestore({ start: () => started, reportError, scope });

    rollbackFailedOn(old);

    expect(old.isOpen()).toBe(false);
    expect(renewed.calls).toEqual([]);
    expect(heldDatabase(scope)).toBe(started);
  });

  it('leaves an old connection that stayed open named, with the restart required', () => {
    const old = connection('still-answers');
    hold(ready(old));
    close();

    rollbackFailedOn(old);

    expect(heldDatabase(scope)).toEqual(locked(true, old));
    expect(heldDatabase(scope)?.connection).toBe(old);
  });
});

describe('the error of a connection not shown closed', () => {
  it('is no DatabaseError and names no path', () => {
    const error = new RestoredConnectionNotClosedError();

    expect(error).not.toBeInstanceOf(DatabaseError);
    expect(error.message).not.toContain('/');
  });
});
