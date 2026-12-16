/**
 * A fake `FileSync` (ADR-0035 §4) for Jest: records every call, rejects on demand and can hold a
 * call's promise open until the test settles it. Outside `__tests__/`, because Jest runs every
 * file there as a test file. Import it from tests only.
 */
import type { FileSync } from '../services/files/file-sync';

/** One recorded `syncToStorage` call. */
export interface FileSyncCall {
  readonly filePath: string;
  readonly topDirectory: string;
  readonly expectedSize: number;
}

/** A call the fake holds open; the test resolves or rejects it. */
export interface HeldSync {
  /** Resolves once the held call has been made. */
  readonly called: Promise<void>;
  resolve(): void;
  reject(error: Error): void;
}

/** A `FileSync` whose calls tests read and steer. */
export interface FakeFileSync extends FileSync {
  /** Every call so far, in order. */
  readonly calls: readonly FileSyncCall[];
  /** Makes the next call reject with `error`. */
  rejectNext(error: Error): void;
  /** Holds the next call open until the test settles it. */
  holdNext(): HeldSync;
  /** Runs `hook` at the start of every call, e.g. to record an order of events. */
  onCall(hook: (call: FileSyncCall) => void): void;
}

type Plan =
  | { readonly kind: 'reject'; readonly error: Error }
  | { readonly kind: 'hold'; readonly held: Promise<void>; readonly markCalled: () => void };

/** A fake whose calls resolve at once unless a test planned otherwise. */
export function createFakeFileSync(): FakeFileSync {
  const calls: FileSyncCall[] = [];
  const plans: Plan[] = [];
  const hooks: ((call: FileSyncCall) => void)[] = [];

  return {
    calls,
    rejectNext: (error) => {
      plans.push({ kind: 'reject', error });
    },
    holdNext: () => {
      let markCalled: () => void = () => undefined;
      const called = new Promise<void>((resolve) => {
        markCalled = resolve;
      });
      let resolveHeld: () => void = () => undefined;
      let rejectHeld: (error: Error) => void = () => undefined;
      const held = new Promise<void>((resolve, reject) => {
        resolveHeld = resolve;
        rejectHeld = reject;
      });
      plans.push({ kind: 'hold', held, markCalled });
      return { called, resolve: () => resolveHeld(), reject: (error) => rejectHeld(error) };
    },
    onCall: (hook) => {
      hooks.push(hook);
    },
    syncToStorage: (filePath, topDirectory, expectedSize) => {
      const call = { filePath, topDirectory, expectedSize };
      calls.push(call);
      for (const hook of hooks) hook(call);
      const plan = plans.shift();
      if (plan === undefined) return Promise.resolve();
      if (plan.kind === 'reject') return Promise.reject(plan.error);
      plan.markCalled();
      return plan.held;
    },
  };
}
