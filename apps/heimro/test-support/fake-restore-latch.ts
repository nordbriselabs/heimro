/**
 * A fake app process that holds the restart latch (ADR-0046 §5) for Jest, so the start repair runs
 * without the native module. The latch belongs to the process: it survives `reload()` and ends with
 * `restart()`. A port belongs to the runtime that loaded it and throws once that runtime has ended,
 * so a test cannot use an old one by mistake.
 * Outside `__tests__/`, because Jest runs every file there as a test file. Import it from tests
 * only.
 */
import type { RestoreLatch } from '../services/backup/restore-latch';

/** A call the fake records and can make fail; `load` stands for `loadRestoreLatch`. */
export type FakeRestoreLatchOperation = 'load' | keyof RestoreLatch;

/** The process whose latch tests read, whose runtime they end and whose calls they make fail. */
export interface FakeRestoreLatchProcess {
  /** True while the latch is held in this process. */
  readonly held: boolean;
  /** Every call so far, as `load latch`, `acquire latch` or `release latch`, in order. */
  readonly calls: string[];
  /** Stands in for `loadRestoreLatch` in the current runtime. */
  load(): RestoreLatch;
  /** A JavaScript reload: a new runtime in the same process. The latch stays as it is. */
  reload(): void;
  /** The app's process ends and a new one starts, with a free latch. */
  restart(): void;
  /** Makes `operation` throw `error` from now on, without changing the latch. */
  failOn(operation: FakeRestoreLatchOperation, error: unknown): void;
  /** Lets every operation work again. */
  clearFailures(): void;
}

/**
 * A fresh process with a free latch.
 *
 * @param log where calls are recorded; pass the log of another fake to see the order of both.
 */
export function createFakeRestoreLatchProcess(log: string[] = []): FakeRestoreLatchProcess {
  const failures = new Map<FakeRestoreLatchOperation, unknown>();
  let held = false;
  let runtime = 0;
  const run = (operation: FakeRestoreLatchOperation): void => {
    log.push(`${operation} latch`);
    if (failures.has(operation)) throw failures.get(operation);
  };
  return {
    get held() {
      return held;
    },
    calls: log,
    load: () => {
      run('load');
      const loadedIn = runtime;
      const runInOwnRuntime = (operation: keyof RestoreLatch): void => {
        if (loadedIn !== runtime) throw new Error('fake restore latch: the runtime has ended');
        run(operation);
      };
      return {
        acquire: () => {
          runInOwnRuntime('acquire');
          if (held) return false;
          held = true;
          return true;
        },
        release: () => {
          runInOwnRuntime('release');
          held = false;
        },
      };
    },
    reload: () => {
      runtime += 1;
    },
    restart: () => {
      runtime += 1;
      held = false;
    },
    failOn: (operation, error) => {
      failures.set(operation, error);
    },
    clearFailures: () => {
      failures.clear();
    },
  };
}
