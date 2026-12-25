import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { OpenedCheckCopy, SyncDatabase } from '@nordbrise/home-core';

import {
  CHECK_COPY_TIMING,
  createOpenCheckCopy,
  type CheckConnection,
  type OpenCheckCopyDeps,
} from '../../../services/backup/check-copy';
import { CONNECTION_CALL_TIMEOUT_MS } from '../../../services/backup/stuck-call';

const COPY_PATH = '/doc/backup-work/home.db';
const HEADER = new Uint8Array([83, 81, 76]);
/** Stands in for the Drizzle wrapper; the opener only hands it on. */
const DRIZZLE_DB = { wrapped: true } as unknown as SyncDatabase;
const { schemaLoadTimeoutMs, interruptIntervalMs, gracePeriodMs } = CHECK_COPY_TIMING;

/** A promise the test settles by hand. */
interface Deferred {
  readonly promise: Promise<unknown>;
  resolve(value: unknown): void;
  reject(error: unknown): void;
}

function deferred(): Deferred {
  let resolve: (value: unknown) => void = () => undefined;
  let reject: (error: unknown) => void = () => undefined;
  const promise = new Promise<unknown>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** A fake connection that records every call in order. */
interface FakeConnection extends CheckConnection {
  readonly calls: string[];
  /** The schema load, settled by the test; by default it answers at once. */
  load: Deferred | null;
  runError: unknown;
  interruptError: unknown;
  closeError: unknown;
}

function fakeConnection(): FakeConnection {
  const connection: FakeConnection = {
    calls: [],
    load: null,
    runError: undefined,
    interruptError: undefined,
    closeError: undefined,
    runAsync(source) {
      connection.calls.push(`run ${source}`);
      return connection.runError === undefined
        ? Promise.resolve({ changes: 0 })
        : Promise.reject(connection.runError);
    },
    getFirstAsync(source) {
      connection.calls.push(`getFirst ${source}`);
      return connection.load === null
        ? Promise.resolve({ 'count(*)': 12 })
        : connection.load.promise;
    },
    interruptSync() {
      connection.calls.push('interrupt');
      if (connection.interruptError !== undefined) throw connection.interruptError;
    },
    closeAsync() {
      connection.calls.push('close');
      return connection.closeError === undefined
        ? Promise.resolve()
        : Promise.reject(connection.closeError);
    },
  };
  return connection;
}

interface Harness {
  readonly connection: FakeConnection;
  readonly deps: OpenCheckCopyDeps;
  readonly events: string[];
  readonly onStuck: jest.Mock<() => void>;
}

function harness(overrides: Partial<OpenCheckCopyDeps> = {}): Harness {
  const connection = fakeConnection();
  const events: string[] = [];
  const onStuck = jest.fn(() => {
    events.push('stuck');
  });
  const deps: OpenCheckCopyDeps = {
    readHeader: (path) => {
      events.push(`header ${path}`);
      return Promise.resolve(HEADER);
    },
    openConnection: (path) => {
      events.push(`open ${path}`);
      return Promise.resolve({ connection, db: DRIZZLE_DB });
    },
    onStuck,
    ...overrides,
  };
  return { connection, deps, events, onStuck };
}

/** Tracks how an open settled, so a test can assert that it is still pending. */
function track(open: Promise<OpenedCheckCopy>): {
  readonly state: () => 'pending' | 'resolved' | 'rejected';
  readonly result: Promise<OpenedCheckCopy>;
} {
  let state: 'pending' | 'resolved' | 'rejected' = 'pending';
  open.then(
    () => {
      state = 'resolved';
    },
    () => {
      state = 'rejected';
    },
  );
  return { state: () => state, result: open };
}

const countOf = (calls: readonly string[], call: string): number =>
  calls.filter((entry) => entry === call).length;

describe('createOpenCheckCopy', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('reads the header before it opens, sets both pragmas first, then loads the schema', async () => {
    const { connection, deps, events } = harness();

    const opened = await createOpenCheckCopy(deps)(COPY_PATH);

    expect(events).toEqual([`header ${COPY_PATH}`, `open ${COPY_PATH}`]);
    expect(connection.calls).toEqual([
      'run PRAGMA trusted_schema = OFF',
      'run PRAGMA cell_size_check = ON',
      'getFirst SELECT count(*) FROM sqlite_schema',
    ]);
    expect(opened.status).toBe('opened');
    if (opened.status !== 'opened') return;
    expect(opened.copy.header).toBe(HEADER);
    expect(opened.copy.db).toBe(DRIZZLE_DB);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('closes the connection through the copy', async () => {
    const { connection, deps } = harness();
    const opened = await createOpenCheckCopy(deps)(COPY_PATH);
    if (opened.status !== 'opened') throw new Error('expected an opened copy');

    await opened.copy.close();

    expect(connection.calls.at(-1)).toBe('close');
  });

  it('opens nothing when the header cannot be read', async () => {
    const readError = new Error('EIO');
    const openConnection = jest.fn<OpenCheckCopyDeps['openConnection']>();
    const { deps } = harness({ readHeader: () => Promise.reject(readError), openConnection });

    await expect(createOpenCheckCopy(deps)(COPY_PATH)).rejects.toBe(readError);

    expect(openConnection).not.toHaveBeenCalled();
  });

  it('passes on a failure to open the connection', async () => {
    const openError = new Error('unable to open database file');
    const { deps } = harness({ openConnection: () => Promise.reject(openError) });

    await expect(createOpenCheckCopy(deps)(COPY_PATH)).rejects.toBe(openError);
  });

  it('closes the connection and never loads the schema when a pragma fails', async () => {
    const { connection, deps } = harness();
    const pragmaError = new Error('SQLITE_IOERR');
    connection.runError = pragmaError;

    await expect(createOpenCheckCopy(deps)(COPY_PATH)).rejects.toBe(pragmaError);

    expect(connection.calls).toEqual(['run PRAGMA trusted_schema = OFF', 'close']);
  });

  it('closes the connection when the schema load fails in time', async () => {
    const { connection, deps } = harness();
    const loadError = new Error('malformed database schema');
    connection.load = deferred();
    connection.load.reject(loadError);

    await expect(createOpenCheckCopy(deps)(COPY_PATH)).rejects.toBe(loadError);

    expect(connection.calls.at(-1)).toBe('close');
    expect(countOf(connection.calls, 'interrupt')).toBe(0);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('joins a failing close with the error before it, the earlier one as cause', async () => {
    const { connection, deps } = harness();
    const loadError = new Error('SQLITE_CORRUPT');
    const closeError = new Error('close failed');
    connection.load = deferred();
    connection.load.reject(loadError);
    connection.closeError = closeError;

    const rejection = await createOpenCheckCopy(deps)(COPY_PATH).catch((error: unknown) => error);

    expect(rejection).toBeInstanceOf(AggregateError);
    expect((rejection as AggregateError).errors).toEqual([loadError, closeError]);
    expect((rejection as AggregateError).cause).toBe(loadError);
  });

  describe('after a timeout', () => {
    it('interrupts at once and every 100 ms until the load settles, then closes', async () => {
      const { connection, deps, onStuck } = harness();
      connection.load = deferred();
      const open = track(createOpenCheckCopy(deps)(COPY_PATH));

      await jest.advanceTimersByTimeAsync(schemaLoadTimeoutMs - 1);
      expect(countOf(connection.calls, 'interrupt')).toBe(0);
      await jest.advanceTimersByTimeAsync(1);
      expect(countOf(connection.calls, 'interrupt')).toBe(1);
      await jest.advanceTimersByTimeAsync(interruptIntervalMs * 3);
      expect(countOf(connection.calls, 'interrupt')).toBe(4);
      // No close while the call has not settled.
      expect(connection.calls).not.toContain('close');
      expect(open.state()).toBe('pending');

      connection.load.reject(new Error('interrupted'));
      await expect(open.result).resolves.toEqual({ status: 'timed-out' });

      expect(connection.calls.slice(-2)).toEqual(['interrupt', 'close']);
      expect(countOf(connection.calls, 'interrupt')).toBe(4);
      expect(onStuck).not.toHaveBeenCalled();
      expect(jest.getTimerCount()).toBe(0);
    });

    it('is still timed-out when the load completes after all', async () => {
      const { connection, deps } = harness();
      connection.load = deferred();
      const open = createOpenCheckCopy(deps)(COPY_PATH);

      await jest.advanceTimersByTimeAsync(schemaLoadTimeoutMs);
      connection.load.resolve({ 'count(*)': 12 });

      await expect(open).resolves.toEqual({ status: 'timed-out' });
      expect(connection.calls.at(-1)).toBe('close');
    });

    it('makes no call on the connection but interrupts and the final close', async () => {
      const { connection, deps } = harness();
      connection.load = deferred();
      const open = createOpenCheckCopy(deps)(COPY_PATH);

      await jest.advanceTimersByTimeAsync(schemaLoadTimeoutMs + interruptIntervalMs * 5);
      connection.load.reject(new Error('interrupted'));
      await open;

      const afterLoad = connection.calls.slice(3);
      expect(afterLoad.every((call) => call === 'interrupt' || call === 'close')).toBe(true);
      expect(countOf(afterLoad, 'close')).toBe(1);
    });

    it('asks to close the app after the grace period and stays pending', async () => {
      const { connection, deps, onStuck } = harness();
      connection.load = deferred();
      const open = track(createOpenCheckCopy(deps)(COPY_PATH));

      await jest.advanceTimersByTimeAsync(schemaLoadTimeoutMs + gracePeriodMs - 1);
      expect(onStuck).not.toHaveBeenCalled();
      await jest.advanceTimersByTimeAsync(1);
      expect(onStuck).toHaveBeenCalledTimes(1);
      const interruptsAtGrace = countOf(connection.calls, 'interrupt');
      expect(interruptsAtGrace).toBe(gracePeriodMs / interruptIntervalMs + 1);

      // It keeps interrupting until the call settles.
      await jest.advanceTimersByTimeAsync(interruptIntervalMs * 2);
      expect(countOf(connection.calls, 'interrupt')).toBe(interruptsAtGrace + 2);

      connection.load.reject(new Error('interrupted'));
      await jest.advanceTimersByTimeAsync(interruptIntervalMs * 10);

      expect(open.state()).toBe('pending');
      expect(onStuck).toHaveBeenCalledTimes(1);
      expect(countOf(connection.calls, 'interrupt')).toBe(interruptsAtGrace + 2);
      expect(jest.getTimerCount()).toBe(0);
    });

    it('closes the connection while stuck only once the load settles, and stays pending', async () => {
      const { connection, deps } = harness();
      connection.load = deferred();
      const open = track(createOpenCheckCopy(deps)(COPY_PATH));

      await jest.advanceTimersByTimeAsync(schemaLoadTimeoutMs + gracePeriodMs);
      expect(connection.calls).not.toContain('close');

      connection.load.resolve({ 'count(*)': 12 });
      await jest.advanceTimersByTimeAsync(interruptIntervalMs);

      expect(countOf(connection.calls, 'close')).toBe(1);
      expect(connection.calls.at(-1)).toBe('close');
      expect(open.state()).toBe('pending');
    });

    it('stays pending when the close after a stuck load fails', async () => {
      const { connection, deps } = harness();
      connection.load = deferred();
      connection.closeError = new Error('close failed');
      const open = track(createOpenCheckCopy(deps)(COPY_PATH));

      await jest.advanceTimersByTimeAsync(schemaLoadTimeoutMs + gracePeriodMs);
      connection.load.reject(new Error('interrupted'));
      await jest.advanceTimersByTimeAsync(interruptIntervalMs);

      expect(countOf(connection.calls, 'close')).toBe(1);
      expect(open.state()).toBe('pending');
    });

    it('keeps going when `onStuck` throws, and still closes once the load settles', async () => {
      const onStuck = jest.fn(() => {
        throw new Error('onStuck failed');
      });
      const { connection, deps } = harness({ onStuck });
      connection.load = deferred();
      const open = track(createOpenCheckCopy(deps)(COPY_PATH));

      // A throw out of the grace timer would fail this advance as an uncaught error.
      await jest.advanceTimersByTimeAsync(schemaLoadTimeoutMs + gracePeriodMs);
      expect(onStuck).toHaveBeenCalledTimes(1);
      const interruptsAtGrace = countOf(connection.calls, 'interrupt');
      await jest.advanceTimersByTimeAsync(interruptIntervalMs);
      expect(countOf(connection.calls, 'interrupt')).toBe(interruptsAtGrace + 1);

      connection.load.reject(new Error('interrupted'));
      await jest.advanceTimersByTimeAsync(interruptIntervalMs);

      expect(countOf(connection.calls, 'close')).toBe(1);
      expect(open.state()).toBe('pending');
      expect(jest.getTimerCount()).toBe(0);
    });

    it('rejects with a failing close instead of resolving timed-out', async () => {
      const { connection, deps } = harness();
      const closeError = new Error('close failed');
      connection.load = deferred();
      connection.closeError = closeError;
      const open = createOpenCheckCopy(deps)(COPY_PATH);

      await jest.advanceTimersByTimeAsync(schemaLoadTimeoutMs);
      connection.load.reject(new Error('interrupted'));

      await expect(open).rejects.toBe(closeError);
    });

    it('keeps interrupting after a failing interrupt and rejects with it once closed', async () => {
      const { connection, deps } = harness();
      const interruptError = new Error('closing in progress');
      connection.load = deferred();
      connection.interruptError = interruptError;
      const open = track(createOpenCheckCopy(deps)(COPY_PATH));

      await jest.advanceTimersByTimeAsync(schemaLoadTimeoutMs + interruptIntervalMs * 2);
      expect(countOf(connection.calls, 'interrupt')).toBe(3);
      expect(open.state()).toBe('pending');
      connection.load.reject(new Error('interrupted'));

      await expect(open.result).rejects.toBe(interruptError);
      expect(connection.calls.at(-1)).toBe('close');
    });

    it('joins a failing interrupt and a failing close, the interrupt as cause', async () => {
      const { connection, deps } = harness();
      const interruptError = new Error('closing in progress');
      const closeError = new Error('close failed');
      connection.load = deferred();
      connection.interruptError = interruptError;
      connection.closeError = closeError;
      const open = createOpenCheckCopy(deps)(COPY_PATH).catch((error: unknown) => error);

      await jest.advanceTimersByTimeAsync(schemaLoadTimeoutMs);
      connection.load.reject(new Error('interrupted'));
      const rejection = await open;

      expect(rejection).toBeInstanceOf(AggregateError);
      expect((rejection as AggregateError).errors).toEqual([interruptError, closeError]);
      expect((rejection as AggregateError).cause).toBe(interruptError);
    });
  });

  // The data lock stays held then, so the user has to hear of it (#366).
  describe('a connection that never opens or closes', () => {
    it('asks to close the app, stays pending and closes a connection that opens later', async () => {
      const late = deferred();
      const connection = fakeConnection();
      const { deps, onStuck } = harness({
        openConnection: () => late.promise.then(() => ({ connection, db: DRIZZLE_DB })),
      });
      const open = track(createOpenCheckCopy(deps)(COPY_PATH));

      await jest.advanceTimersByTimeAsync(CONNECTION_CALL_TIMEOUT_MS - 1);
      expect(onStuck).not.toHaveBeenCalled();
      await jest.advanceTimersByTimeAsync(1);
      expect(onStuck).toHaveBeenCalledTimes(1);

      late.resolve(undefined);
      await jest.advanceTimersByTimeAsync(CONNECTION_CALL_TIMEOUT_MS);

      expect(connection.calls).toEqual(['close']);
      expect(open.state()).toBe('pending');
      expect(onStuck).toHaveBeenCalledTimes(1);
    });

    /** `harness` whose connection never ends its close. */
    function hangingClose(): Harness & { readonly onNotClosed: jest.Mock<() => void> } {
      const onNotClosed = jest.fn();
      const made = harness({ onNotClosed });
      made.connection.closeAsync = () => {
        made.connection.calls.push('close');
        return new Promise(() => undefined);
      };
      return { ...made, onNotClosed };
    }

    it('asks to close the app if the close of the copy never ends', async () => {
      const { deps, onStuck, onNotClosed } = hangingClose();
      const opened = await createOpenCheckCopy(deps)(COPY_PATH);
      if (opened.status !== 'opened') throw new Error('expected an opened copy');
      const settled = jest.fn();
      void opened.copy.close().then(settled, settled);

      await jest.advanceTimersByTimeAsync(CONNECTION_CALL_TIMEOUT_MS);

      expect(onStuck).toHaveBeenCalledTimes(1);
      expect([settled.mock.calls, onNotClosed.mock.calls]).toEqual([[], []]);
    });

    it.each([
      ['a load that timed out', gracePeriodMs - 1],
      ['a load that hung', gracePeriodMs],
    ])('asks only once if the close after %s never ends', async (_label, settlesAfterMs) => {
      const { connection, deps, onStuck } = hangingClose();
      connection.load = deferred();
      const open = track(createOpenCheckCopy(deps)(COPY_PATH));
      await jest.advanceTimersByTimeAsync(schemaLoadTimeoutMs + settlesAfterMs);
      connection.load.reject(new Error('interrupted'));

      await jest.advanceTimersByTimeAsync(CONNECTION_CALL_TIMEOUT_MS);

      expect(connection.calls.at(-1)).toBe('close');
      expect(onStuck).toHaveBeenCalledTimes(1);
      expect(open.state()).toBe('pending');
    });
  });

  describe('onNotClosed', () => {
    const closeError = new Error('close failed');

    it('is called when the copy cannot be closed, and the close still rejects', async () => {
      const onNotClosed = jest.fn();
      const { connection, deps } = harness({ onNotClosed });
      connection.closeError = closeError;
      const opened = await createOpenCheckCopy(deps)(COPY_PATH);
      if (opened.status !== 'opened') throw new Error('expected an opened copy');
      expect(onNotClosed).not.toHaveBeenCalled();

      await expect(opened.copy.close()).rejects.toBe(closeError);

      expect(onNotClosed).toHaveBeenCalledTimes(1);
    });

    it.each([true, false])(
      'is called after a failed pragma only if the close fails too (%p)',
      async (closeFails) => {
        const onNotClosed = jest.fn();
        const { connection, deps } = harness({ onNotClosed });
        connection.runError = new Error('SQLITE_IOERR');
        if (closeFails) connection.closeError = closeError;

        await expect(createOpenCheckCopy(deps)(COPY_PATH)).rejects.toBeInstanceOf(Error);

        expect(onNotClosed).toHaveBeenCalledTimes(closeFails ? 1 : 0);
      },
    );

    it('is called when the close after a timeout fails', async () => {
      const onNotClosed = jest.fn();
      const { connection, deps } = harness({ onNotClosed });
      connection.load = deferred();
      connection.closeError = closeError;
      const open = createOpenCheckCopy(deps)(COPY_PATH);

      await jest.advanceTimersByTimeAsync(schemaLoadTimeoutMs);
      connection.load.reject(new Error('interrupted'));

      await expect(open).rejects.toBe(closeError);
      expect(onNotClosed).toHaveBeenCalledTimes(1);
    });
  });

  it('uses the timing it is given', async () => {
    const timing = { schemaLoadTimeoutMs: 50, interruptIntervalMs: 10, gracePeriodMs: 1_000 };
    const { connection, deps } = harness({ timing });
    connection.load = deferred();
    const open = createOpenCheckCopy(deps)(COPY_PATH);

    await jest.advanceTimersByTimeAsync(50 + 10 * 2);
    expect(countOf(connection.calls, 'interrupt')).toBe(3);
    connection.load.reject(new Error('interrupted'));

    await expect(open).resolves.toEqual({ status: 'timed-out' });
  });

  it('defaults to a 10 s timeout, interrupts every 100 ms and a 30 s grace period', () => {
    expect(CHECK_COPY_TIMING).toEqual({
      schemaLoadTimeoutMs: 10_000,
      interruptIntervalMs: 100,
      gracePeriodMs: 30_000,
    });
    expect(Object.isFrozen(CHECK_COPY_TIMING)).toBe(true);
  });
});
