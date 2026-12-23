import { afterEach, describe, expect, it, jest } from '@jest/globals';
import type { DeviceId, MigratedDatabase } from '@nordbrise/home-core';

import { createDataLock } from '../../../services/backup/data-lock';
import { checkpointConnection } from '../../../services/database/checkpoint-connection';
import {
  DatabaseInUseError,
  holdRestoreRecoveryFailed,
} from '../../../services/database/hold-restore-recovery-failed';
import {
  heldDatabase,
  startDatabaseOnce,
  type SlotScope,
} from '../../../services/database/live-database-slot';
import { createDatabaseStartRetry } from '../../../services/database/retry-database-start';
import type {
  OpenedDatabase,
  StartedDatabase,
  StartFailureReason,
} from '../../../services/database/start-database';

type SlotModule = typeof import('../../../services/database/live-database-slot');

const database = { fake: 'database' } as unknown as MigratedDatabase;

function connection(): OpenedDatabase & { close: jest.Mock<() => void> } {
  return { database, close: jest.fn<() => void>() };
}

function failedStart(
  reason: StartFailureReason,
  opened: OpenedDatabase | null,
  restartRequired = false,
): StartedDatabase {
  return {
    status: { kind: 'failed', reason, restartRequired, storageFull: true, bytesNeeded: 5 },
    connection: opened,
    dataFolder: 'ready',
  };
}

function readyStart(opened: OpenedDatabase | null): StartedDatabase {
  const deviceId = '019a0000-0000-7000-8000-0000000000aa' as DeviceId;
  return {
    status: { kind: 'ready', database, deviceId, snapshotPath: null },
    connection: opened,
    dataFolder: 'ready',
  };
}

function slotHolding(started: StartedDatabase | undefined): SlotScope {
  return { __nordbriseWalloryLiveDatabase: started };
}

/** What the slot holds afterwards. */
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

afterEach(() => {
  globalThis.__nordbriseWalloryLiveDatabase = undefined;
});

describe('holdRestoreRecoveryFailed', () => {
  it.each([false, true])('fills an empty slot, with restartRequired %s', (restartRequired) => {
    const scope = slotHolding(undefined);

    const held = holdRestoreRecoveryFailed({ restartRequired, scope });

    expect(held).toEqual(locked(restartRequired));
    expect(heldDatabase(scope)).toBe(held);
  });

  it.each([false, true])(
    'replaces a failed start without a connection, with restartRequired %s',
    (restartRequired) => {
      const scope = slotHolding(failedStart('data-folder-unexpected', null));

      holdRestoreRecoveryFailed({ restartRequired, scope });

      expect(heldDatabase(scope)).toEqual(locked(restartRequired));
    },
  );

  it('keeps the connection of a failed start named and then requires a restart', () => {
    const opened = connection();
    const scope = slotHolding(failedStart('migration-failed', opened));

    holdRestoreRecoveryFailed({ restartRequired: false, scope });

    expect(heldDatabase(scope)).toEqual(locked(true, opened));
    expect(heldDatabase(scope)?.connection).toBe(opened);
    expect(opened.close).not.toHaveBeenCalled();
  });

  it('never takes back a restart the held start already required', () => {
    const scope = slotHolding(failedStart('rollback-failed', null, true));

    holdRestoreRecoveryFailed({ restartRequired: false, scope });
    expect(heldDatabase(scope)).toEqual(locked(true));

    holdRestoreRecoveryFailed({ restartRequired: false, scope });
    expect(heldDatabase(scope)).toEqual(locked(true));
  });

  it('raises its own status to restartRequired', () => {
    const scope = slotHolding(undefined);
    holdRestoreRecoveryFailed({ restartRequired: false, scope });

    holdRestoreRecoveryFailed({ restartRequired: true, scope });

    expect(heldDatabase(scope)).toEqual(locked(true));
  });

  it('replaces a ready start whose connection could not be shown closed, and keeps it named', () => {
    const opened = connection();
    const scope = slotHolding(readyStart(opened));

    holdRestoreRecoveryFailed({ restartRequired: true, scope });

    expect(heldDatabase(scope)).toEqual(locked(true, opened));
    expect(opened.close).not.toHaveBeenCalled();
  });

  it('refuses to replace a database that is in use', () => {
    const ready = readyStart(connection());
    const scope = slotHolding(ready);

    expect(() => holdRestoreRecoveryFailed({ restartRequired: false, scope })).toThrow(
      DatabaseInUseError,
    );
    expect(heldDatabase(scope)).toBe(ready);
    expect(new DatabaseInUseError().code).toBe('databaseInUse');
  });
});

describe('while the slot holds restore-recovery-failed', () => {
  const states = [
    ['without a restart', false, null],
    ['with a restart', true, null],
    ['with a connection that may be open', true, connection()],
  ] as const;

  it.each(states)('startDatabaseOnce opens nothing, %s', (_label, restartRequired, opened) => {
    const start = jest.fn(() => readyStart(connection()));
    globalThis.__nordbriseWalloryLiveDatabase =
      opened === null ? undefined : failedStart('unexpected', opened);
    const held = holdRestoreRecoveryFailed({ restartRequired });

    expect(startDatabaseOnce(start)).toBe(held);

    // Fast Refresh runs the module again; the slot is still there.
    jest.isolateModules(() => {
      const reimported = jest.requireActual<SlotModule>(
        '../../../services/database/live-database-slot',
      );
      expect(reimported.startDatabaseOnce(start)).toBe(held);
    });
    expect(start).not.toHaveBeenCalled();
  });

  it.each(states)(
    'the retry of safe mode closes and opens nothing, %s',
    async (_label, restartRequired, opened) => {
      const start = jest.fn(() => readyStart(connection()));
      const scope = slotHolding(opened === null ? undefined : failedStart('unexpected', opened));
      const held = holdRestoreRecoveryFailed({ restartRequired, scope });
      const retry = createDatabaseStartRetry({
        start,
        recoveryNeed: () => 'not-needed',
        lock: createDataLock(),
        reportError: jest.fn(),
        scope,
      });

      await expect(retry()).resolves.toEqual({
        ...(restartRequired
          ? { kind: 'restart-required', cause: 'status-requires-restart' }
          : { kind: 'retry-cannot-help' }),
        failure: { status: held.status, hasConnection: opened !== null },
      });
      expect(start).not.toHaveBeenCalled();
      if (opened !== null) expect(opened.close).not.toHaveBeenCalled();
      expect(heldDatabase(scope)).toBe(held);
    },
  );

  it('hands out no connection for a WAL checkpoint', () => {
    const scope = slotHolding(failedStart('migration-failed', connection()));

    expect(checkpointConnection(holdRestoreRecoveryFailed({ restartRequired: false, scope }))).toBe(
      null,
    );
  });
});
