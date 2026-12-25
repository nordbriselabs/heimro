/**
 * Opens a database copy for its checks as ADR-0012 R4 (a) and amendment 8 require: B3 of a backup
 * (the working copy) and R4 of a restore (the staged copy). The platform parts – reading the
 * header bytes, opening a connection – are injected (`OpenCheckCopyDeps`), so this file holds only
 * the order of the steps and the timeout handling; `expo-check-copy.ts` wires them to expo.
 */
import type { CheckCopy, OpenCheckCopy, OpenedCheckCopy, SyncDatabase } from '@nordbrise/home-core';

import { atMostOnce, orStuck } from './stuck-call';

/**
 * The calls the opener makes on a connection, as expo-sqlite's `SQLiteDatabase` has them. Only
 * the database's own methods, each of which finishes its statement (#127): no `prepare*`, no
 * `getEach` iterator.
 */
export interface CheckConnection {
  runAsync(source: string): Promise<unknown>;
  getFirstAsync(source: string): Promise<unknown>;
  /** Interrupts the running async calls; returns at once (`sqlite3_interrupt`). */
  interruptSync(): void;
  closeAsync(): Promise<void>;
}

/** A new connection to a copy, and the same connection wrapped with Drizzle for home-core. */
export interface OpenedConnection {
  readonly connection: CheckConnection;
  readonly db: SyncDatabase;
}

/** What `createOpenCheckCopy` needs. */
export interface OpenCheckCopyDeps {
  /**
   * Up to `SQLITE_HEADER_BYTES` from the start of the closed file at `path`; fewer if the file is
   * shorter. Rejects if the file cannot be read.
   */
  readHeader(path: string): Promise<Uint8Array>;
  /**
   * A new connection to the file at `path`, never a cached one (`useNewConnection: true`), with
   * no extension loaded. Nothing has run on it yet. The file must exist: expo-sqlite opens
   * read-write and creates a missing file.
   */
  openConnection(path: string): Promise<OpenedConnection>;
  /**
   * Called at most once per open: when the schema load has timed out and still not settled after the
   * grace period, or when opening or closing the connection never ends (`orStuck`). The open, or the
   * close of the copy, then stays pending for good, and the app asks the user to close the app; the
   * next normal start's cleanup removes the copy (ADR-0012 R4 (a)). If it throws, the error is
   * dropped: the open has no one left to report it to.
   */
  onStuck(): void;
  /**
   * Called every time closing the connection failed, before the failure is passed on: the
   * connection may still be open, so a restore must not delete the copy (ADR-0012 R9). Must not
   * throw.
   */
  onNotClosed?(): void;
  /** Overrides of the timing; by default `CHECK_COPY_TIMING`. */
  readonly timing?: CheckCopyTiming;
}

/** The timing of the schema load and its interrupts, in ms. */
export interface CheckCopyTiming {
  /** How long the schema load may take before the copy counts as `timed-out`. */
  readonly schemaLoadTimeoutMs: number;
  /** How often a timed-out load is interrupted, since one interrupt can be lost. */
  readonly interruptIntervalMs: number;
  /** How long after the timeout the load may take to settle before `onStuck` is called. */
  readonly gracePeriodMs: number;
}

/**
 * The default timing. The interval and the grace period are the examples of ADR-0012 R4 (a).
 * The timeout is the app's choice: loading the schema of a sound copy takes milliseconds, so 10 s
 * leaves a slow device ample room and still ends a crafted schema within a bearable wait.
 */
export const CHECK_COPY_TIMING: CheckCopyTiming = Object.freeze({
  schemaLoadTimeoutMs: 10_000,
  interruptIntervalMs: 100,
  gracePeriodMs: 30_000,
});

/** The two hardening pragmas, set before the schema loads; neither of them loads it. */
const HARDENING_PRAGMAS = Object.freeze([
  'PRAGMA trusted_schema = OFF',
  'PRAGMA cell_size_check = ON',
] as const);

/** Loads the schema: the first statement that reads `sqlite_schema`. */
const SCHEMA_LOAD = 'SELECT count(*) FROM sqlite_schema';

/** How a call on the connection settled: without an error, or with the one it threw. */
type Settled = { readonly failed: false } | { readonly failed: true; readonly error: unknown };

/** What `withinTimeout` resolves with when the timeout came first. */
const TIMED_OUT = 'timed-out';

/**
 * Template Method: the `OpenCheckCopy` port of home-core, in this fixed order:
 * 1. the header bytes, read while the file is still closed;
 * 2. a new connection;
 * 3. `PRAGMA trusted_schema = OFF`, then `PRAGMA cell_size_check = ON`;
 * 4. `SELECT count(*) FROM sqlite_schema` through `getFirstAsync`, off the JS thread, with
 *    `timing.schemaLoadTimeoutMs`. Never through `prepareSync` or Drizzle, which prepare on the
 *    JS thread.
 *
 * On a timeout the load is interrupted at once and then every `timing.interruptIntervalMs`
 * until it settles; no other call is made on the connection. Once it settled, the connection is
 * closed and the open resolves `timed-out`. If it has not settled `timing.gracePeriodMs` after
 * the timeout, `onStuck` is called and the open stays pending; should the load settle later
 * after all, the connection is closed then.
 *
 * If step 3 or 4 fails, the connection is closed before the open rejects with the error, so no
 * connection stays open (ADR-0012 R9). `setUpConnection` is not run: home-core runs it.
 *
 * If step 2 or a close of the connection never ends, `onStuck` is called after
 * `CONNECTION_CALL_TIMEOUT_MS` and the call stays pending (#366). A connection that opens after that is
 * closed at once.
 *
 * @throws what `readHeader`, `openConnection`, the pragmas or the schema load throw; a failing
 *   close after one of them joins it in an `AggregateError` whose `cause` is the first error. A
 *   failing interrupt or close after a timeout rejects too, once the load has settled.
 */
export function createOpenCheckCopy(deps: OpenCheckCopyDeps): OpenCheckCopy {
  const timing = deps.timing ?? CHECK_COPY_TIMING;
  return async (path) => {
    const header = await deps.readHeader(path);
    const onStuck = atMostOnce(() => deps.onStuck());
    const { connection: opened, db } = await orStuck(() => deps.openConnection(path), {
      onStuck,
      onLate: (late) => late.connection.closeAsync(),
    });
    const connection = watchingClose(opened, { onStuck, onNotClosed: () => deps.onNotClosed?.() });
    const hardened = await settle(() => setHardeningPragmas(connection));
    if (hardened.failed) throw await closeAfterFailure(connection, hardened.error);
    const load = settle(() => connection.getFirstAsync(SCHEMA_LOAD));
    const loaded = await withinTimeout(load, timing.schemaLoadTimeoutMs);
    if (loaded === TIMED_OUT) {
      return interruptUntilSettled({ connection, load, timing, onStuck });
    }
    if (loaded.failed) throw await closeAfterFailure(connection, loaded.error);
    const copy: CheckCopy = { header, db, close: () => connection.closeAsync() };
    return { status: 'opened', copy };
  };
}

/**
 * Decorator: `connection`, which calls `onNotClosed` whenever its close fails and `onStuck` if the
 * close never ends.
 */
function watchingClose(
  connection: CheckConnection,
  { onStuck, onNotClosed }: { readonly onStuck: () => void; readonly onNotClosed: () => void },
): CheckConnection {
  return {
    runAsync: (source) => connection.runAsync(source),
    getFirstAsync: (source) => connection.getFirstAsync(source),
    interruptSync: () => connection.interruptSync(),
    closeAsync: async () => {
      try {
        await orStuck(() => connection.closeAsync(), { onStuck });
      } catch (error) {
        onNotClosed();
        throw error;
      }
    },
  };
}

/** Step 3, one pragma after the other. */
async function setHardeningPragmas(connection: CheckConnection): Promise<void> {
  for (const pragma of HARDENING_PRAGMAS) await connection.runAsync(pragma);
}

/** How `call` settled; the returned promise never rejects. */
async function settle(call: () => Promise<unknown>): Promise<Settled> {
  try {
    await call();
    return { failed: false };
  } catch (error) {
    return { failed: true, error };
  }
}

/** `load`'s outcome, or `TIMED_OUT` if it took longer than `timeoutMs`. */
function withinTimeout(load: Promise<Settled>, timeoutMs: number): Promise<Settled | 'timed-out'> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(TIMED_OUT), timeoutMs);
    void load.then((outcome) => {
      clearTimeout(timer);
      resolve(outcome);
    });
  });
}

/** What `interruptUntilSettled` works on. */
interface TimedOutLoad {
  readonly connection: CheckConnection;
  /** The schema load that timed out, still running. */
  readonly load: Promise<Settled>;
  readonly timing: CheckCopyTiming;
  /** Never throws. */
  readonly onStuck: () => void;
}

/**
 * After a timeout: interrupts the load until it settles, then closes the connection and resolves
 * `timed-out`. A failing interrupt or close rejects the open instead, after the load settled.
 * Past the grace period it calls `onStuck` and never settles; a load that settles after that still
 * gets its connection closed.
 */
function interruptUntilSettled(timedOut: TimedOutLoad): Promise<OpenedCheckCopy> {
  const { connection, timing } = timedOut;
  return new Promise<OpenedCheckCopy>((resolve, reject) => {
    let interruptError: Settled = { failed: false };
    let stuck = false;
    const interrupt = (): void => {
      try {
        connection.interruptSync();
      } catch (error) {
        // Kept, not dropped: the open rejects with the first one once the load has settled.
        if (!interruptError.failed) interruptError = { failed: true, error };
      }
    };
    interrupt();
    const interval = setInterval(interrupt, timing.interruptIntervalMs);
    const grace = setTimeout(() => {
      stuck = true;
      timedOut.onStuck();
    }, timing.gracePeriodMs);
    void timedOut.load.then(async () => {
      clearInterval(interval);
      clearTimeout(grace);
      // Past the grace period the app has asked the user to close the app: nothing waits for this
      // open any more, so it stays pending. The connection is still closed, so it does not stay
      // open until the app ends; a failing close has no one to report to and is dropped.
      if (stuck) {
        await settle(() => connection.closeAsync());
        return;
      }
      const closed = await settle(() => connection.closeAsync());
      if (interruptError.failed) {
        reject(
          closed.failed ? joinErrors(interruptError.error, closed.error) : interruptError.error,
        );
      } else if (closed.failed) {
        reject(closed.error);
      } else {
        resolve({ status: 'timed-out' });
      }
    });
  });
}

/** Closes `connection` after `error` and returns what the open rejects with. */
async function closeAfterFailure(connection: CheckConnection, error: unknown): Promise<unknown> {
  const closed = await settle(() => connection.closeAsync());
  return closed.failed ? joinErrors(error, closed.error) : error;
}

/** Both errors, the first as `cause`, as home-core joins a failure and its cleanup. */
function joinErrors(error: unknown, later: unknown): AggregateError {
  return new AggregateError([error, later], 'opening the check copy failed', { cause: error });
}
