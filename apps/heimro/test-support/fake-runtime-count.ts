/**
 * A fake app process that counts its JavaScript runtimes (#351) for Jest, without the native module.
 * As on a device, a runtime is counted when it is created, before any of its JavaScript runs and
 * whether or not it ever asks. The count belongs to the process: it survives `reload()` and starts
 * again with `restart()`. A port belongs to the runtime that loaded it and throws once that runtime
 * has ended.
 * Outside `__tests__/`, because Jest runs every file there as a test file. Import it from tests
 * only.
 */
import type { RuntimeCount } from '../services/backup/earlier-runtime';

/** A call the fake can make fail; `load` stands for `loadRuntimeCount`. */
export type FakeRuntimeCountOperation = 'load' | keyof RuntimeCount;

/** The process whose runtimes tests end and whose calls they make fail. */
export interface FakeRuntimeCountProcess {
  /** Stands in for `loadRuntimeCount` in the current runtime. */
  load(): RuntimeCount;
  /** A JavaScript reload: a new runtime in the same process. */
  reload(): void;
  /** The app's process ends and a new one starts, with its first runtime. */
  restart(): void;
  /** Makes `operation` throw `error` from now on. */
  failOn(operation: FakeRuntimeCountOperation, error: unknown): void;
}

/** A fresh process with its first runtime. */
export function createFakeRuntimeCountProcess(): FakeRuntimeCountProcess {
  const failures = new Map<FakeRuntimeCountOperation, unknown>();
  let count = 1;
  let runtime = {};
  const run = (operation: FakeRuntimeCountOperation): void => {
    if (failures.has(operation)) throw failures.get(operation);
  };
  return {
    load: () => {
      run('load');
      const loadedIn = runtime;
      return {
        read: () => {
          if (loadedIn !== runtime) throw new Error('fake runtime count: the runtime has ended');
          run('read');
          return count;
        },
      };
    },
    reload: () => {
      runtime = {};
      count += 1;
    },
    restart: () => {
      runtime = {};
      count = 1;
    },
    failOn: (operation, error) => {
      failures.set(operation, error);
    },
  };
}
