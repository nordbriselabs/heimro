import { describe, expect, it, jest } from '@jest/globals';
import type { DeviceId, MigratedDatabase } from '@nordbrise/home-core';

import { closeAfterRollbackFailed } from '../../../services/database/close-after-rollback-failed';
import { heldDatabase, type SlotScope } from '../../../services/database/live-database-slot';
import type { OpenedDatabase, StartedDatabase } from '../../../services/database/start-database';

const DEVICE_ID = '019a0000-0000-7000-8000-0000000000aa' as DeviceId;

/** A stand-in: closing it is all these tests do with it. */
const database = { fake: 'database' } as unknown as MigratedDatabase;

const ROLLBACK_FAILED_STATUS = {
  kind: 'failed',
  reason: 'rollback-failed',
  restartRequired: true,
  storageFull: false,
  bytesNeeded: null,
} as const;

function connection(close: () => void = () => undefined): OpenedDatabase & {
  close: jest.Mock<() => void>;
} {
  return { database, close: jest.fn(close) };
}

/** A slot that holds a ready start of `database` over `opened`. */
function slotHolding(opened: OpenedDatabase | null): SlotScope {
  const started: StartedDatabase = {
    status: { kind: 'ready', database, deviceId: DEVICE_ID, snapshotPath: null },
    connection: opened,
    dataFolder: 'ready',
  };
  return { __nordbriseWalloryLiveDatabase: started };
}

describe('closeAfterRollbackFailed', () => {
  it('closes the connection and holds rollback-failed with restartRequired, without it', () => {
    const opened = connection();
    const scope = slotHolding(opened);
    const reportError = jest.fn();

    closeAfterRollbackFailed(database, { reportError, scope });

    expect(opened.close).toHaveBeenCalledTimes(1);
    expect(heldDatabase(scope)).toEqual({
      status: ROLLBACK_FAILED_STATUS,
      connection: null,
      dataFolder: 'ready',
    });
    expect(reportError).not.toHaveBeenCalled();
  });

  it('keeps the connection in the slot and reports when close throws, so home.db is never reopened', () => {
    const closeError = new Error('close');
    const opened = connection(() => {
      throw closeError;
    });
    const scope = slotHolding(opened);
    const events: string[] = [];
    const reportError = jest.fn((error: unknown) => {
      // The slot is already marked when the report runs.
      events.push(`report:${String(heldDatabase(scope)?.status.kind)}`);
      expect(error).toBe(closeError);
    });

    closeAfterRollbackFailed(database, { reportError, scope });

    expect(heldDatabase(scope)).toEqual({
      status: ROLLBACK_FAILED_STATUS,
      connection: opened,
      dataFolder: 'ready',
    });
    expect(events).toEqual(['report:failed']);
  });

  it('never throws, even when the report of a failed close throws', () => {
    const opened = connection(() => {
      throw new Error('close');
    });
    const scope = slotHolding(opened);

    expect(() =>
      closeAfterRollbackFailed(database, {
        reportError: () => {
          throw new Error('logger');
        },
        scope,
      }),
    ).not.toThrow();
    expect(heldDatabase(scope)?.status).toEqual(ROLLBACK_FAILED_STATUS);
  });

  it('marks the slot also when it holds no connection to close', () => {
    const scope = slotHolding(null);

    closeAfterRollbackFailed(database, { reportError: jest.fn(), scope });

    expect(heldDatabase(scope)).toEqual({
      status: ROLLBACK_FAILED_STATUS,
      connection: null,
      dataFolder: 'ready',
    });
  });

  it('closes only once when called again', () => {
    const opened = connection();
    const scope = slotHolding(opened);

    closeAfterRollbackFailed(database, { reportError: jest.fn(), scope });
    closeAfterRollbackFailed(database, { reportError: jest.fn(), scope });

    expect(opened.close).toHaveBeenCalledTimes(1);
    expect(heldDatabase(scope)?.status).toEqual(ROLLBACK_FAILED_STATUS);
  });

  it('leaves a slot alone that holds another database, such as a newer start', () => {
    const opened = connection();
    const scope = slotHolding(opened);
    const held = heldDatabase(scope);
    const other = { other: 'database' } as unknown as MigratedDatabase;

    closeAfterRollbackFailed(other, { reportError: jest.fn(), scope });

    expect(opened.close).not.toHaveBeenCalled();
    expect(heldDatabase(scope)).toBe(held);
  });

  describe('when the slot is not ready any more', () => {
    function failedOver(opened: OpenedDatabase | null, restartRequired: boolean): SlotScope {
      const started: StartedDatabase = {
        status: {
          kind: 'failed',
          reason: restartRequired ? 'restore-recovery-failed' : 'unexpected',
          restartRequired,
          storageFull: false,
          bytesNeeded: null,
        },
        connection: opened,
        dataFolder: 'unexpected',
      };
      return { __nordbriseWalloryLiveDatabase: started };
    }

    it('closes the connection a failed start still names, and requires a restart', () => {
      const opened = connection();
      const scope = failedOver(opened, false);

      closeAfterRollbackFailed(database, { reportError: jest.fn(), scope });

      expect(opened.close).toHaveBeenCalledTimes(1);
      expect(heldDatabase(scope)).toEqual({
        status: ROLLBACK_FAILED_STATUS,
        connection: null,
        dataFolder: 'unexpected',
      });
    });

    it('keeps it named and reports when that close throws', () => {
      const opened = connection(() => {
        throw new Error('close');
      });
      const scope = failedOver(opened, false);
      const reportError = jest.fn();

      closeAfterRollbackFailed(database, { reportError, scope });

      expect(heldDatabase(scope)?.status).toEqual(ROLLBACK_FAILED_STATUS);
      expect(heldDatabase(scope)?.connection).toBe(opened);
      expect(reportError).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['names it and already requires a restart', true, true],
      ['names no connection', false, false],
    ])('changes nothing if the slot %s', (_label, names, restartRequired) => {
      const opened = connection();
      const scope = failedOver(names ? opened : null, restartRequired);
      const held = heldDatabase(scope);

      closeAfterRollbackFailed(database, { reportError: jest.fn(), scope });

      expect(opened.close).not.toHaveBeenCalled();
      expect(heldDatabase(scope)).toBe(held);
    });

    it('leaves a failed start alone that names another connection', () => {
      const opened = connection();
      const scope = failedOver(opened, false);
      const held = heldDatabase(scope);
      const other = { other: 'database' } as unknown as MigratedDatabase;

      closeAfterRollbackFailed(other, { reportError: jest.fn(), scope });

      expect(opened.close).not.toHaveBeenCalled();
      expect(heldDatabase(scope)).toBe(held);
    });
  });

  it('does nothing while the slot is empty', () => {
    const scope: SlotScope = {};

    closeAfterRollbackFailed(database, { reportError: jest.fn(), scope });

    expect(heldDatabase(scope)).toBeUndefined();
  });

  it('uses the globalThis slot by default', () => {
    const opened = connection();
    globalThis.__nordbriseWalloryLiveDatabase = slotHolding(opened).__nordbriseWalloryLiveDatabase;
    try {
      closeAfterRollbackFailed(database, { reportError: jest.fn() });

      expect(opened.close).toHaveBeenCalledTimes(1);
      expect(heldDatabase()?.status).toEqual(ROLLBACK_FAILED_STATUS);
    } finally {
      globalThis.__nordbriseWalloryLiveDatabase = undefined;
    }
  });
});
