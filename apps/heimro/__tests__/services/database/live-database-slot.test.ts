import { afterEach, describe, expect, it, jest } from '@jest/globals';

import {
  heldDatabase,
  holdDatabase,
  releaseDatabase,
  SecondDatabaseHandleError,
  startDatabaseOnce,
  type SlotScope,
} from '../../../services/database/live-database-slot';
import type { StartedDatabase, SyncDatabase } from '../../../services/database/start-database';

type SlotModule = typeof import('../../../services/database/live-database-slot');

const started = (id: string): StartedDatabase => ({
  status: {
    kind: 'failed',
    reason: 'unexpected',
    restartRequired: false,
    storageFull: false,
    bytesNeeded: null,
  },
  connection: { database: { id } as unknown as SyncDatabase, close: () => undefined },
  dataFolder: 'ready',
});

/** Loads the slot module afresh, as Fast Refresh does when it re-runs a module. */
function reimportSlotModule(): SlotModule {
  let module: SlotModule | undefined;
  jest.isolateModules(() => {
    module = jest.requireActual<SlotModule>('../../../services/database/live-database-slot');
  });
  if (module === undefined) throw new Error('module not loaded');
  return module;
}

describe('the database slot', () => {
  afterEach(() => {
    globalThis.__nordbriseWalloryLiveDatabase = undefined;
  });

  it('is empty before the first start', () => {
    expect(heldDatabase({})).toBeUndefined();
  });

  it('holds what was stored', () => {
    const scope: SlotScope = {};
    const first = started('first');

    holdDatabase(first, scope);

    expect(heldDatabase(scope)).toBe(first);
  });

  it('rejects a second handle and keeps the first', () => {
    const scope: SlotScope = {};
    const first = started('first');
    holdDatabase(first, scope);

    expect(() => holdDatabase(started('second'), scope)).toThrow(SecondDatabaseHandleError);
    expect(heldDatabase(scope)).toBe(first);
  });

  it('releases what it held, so the retry of safe mode can hold a new start', () => {
    const scope: SlotScope = {};
    const first = started('first');
    holdDatabase(first, scope);

    expect(releaseDatabase(scope)).toBe(first);
    expect(heldDatabase(scope)).toBeUndefined();
    const second = started('second');
    holdDatabase(second, scope);
    expect(heldDatabase(scope)).toBe(second);
  });

  it('releases the globalThis slot by default, and nothing when it is empty', () => {
    const first = started('first');
    startDatabaseOnce(() => first);

    expect(releaseDatabase()).toBe(first);
    expect(globalThis.__nordbriseWalloryLiveDatabase).toBeUndefined();
    expect(releaseDatabase()).toBeUndefined();
  });

  it('names the error by code, without a path', () => {
    const error = new SecondDatabaseHandleError();

    expect(error.code).toBe('secondDatabaseHandle');
    expect(error.message).not.toContain('/');
  });

  it('starts once and returns the held result on every later call', () => {
    const scope: SlotScope = {};
    const first = started('first');
    const start = jest.fn(() => first);

    expect(startDatabaseOnce(start, scope)).toBe(first);
    expect(startDatabaseOnce(start, scope)).toBe(first);
    expect(start).toHaveBeenCalledTimes(1);
  });

  it('lives on globalThis by default', () => {
    const first = started('first');

    startDatabaseOnce(() => first);

    expect(globalThis.__nordbriseWalloryLiveDatabase).toBe(first);
  });

  it('survives a Fast Refresh re-import: the handle is still there and not opened again', () => {
    const first = started('first');
    startDatabaseOnce(() => first);
    const reimported = reimportSlotModule();
    const openAgain = jest.fn(() => started('second'));

    expect(reimported.heldDatabase()).toBe(first);
    expect(reimported.startDatabaseOnce(openAgain)).toBe(first);
    expect(openAgain).not.toHaveBeenCalled();
    expect(() => reimported.holdDatabase(started('second'))).toThrow(
      reimported.SecondDatabaseHandleError,
    );
  });
});
