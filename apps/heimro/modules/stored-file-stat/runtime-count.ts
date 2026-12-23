/**
 * Adapter: the `RuntimeCount` port over the native module `StoredFileStat` (#351). The native code
 * counts a runtime when Expo creates the module for it, also if no JavaScript ever loads it.
 * Importing this file loads nothing; `index.ts` says when the module may be loaded.
 */
import { requireNativeModule } from 'expo';

import type { RuntimeCount } from '../../services/backup/earlier-runtime';
import { FileStatUnavailableError, NATIVE_MODULE_NAME } from './index';

/** The native function: synchronous, no path, no file. */
interface NativeRuntimeCount {
  countJavaScriptRuntimes(): unknown;
}

/**
 * The native call failed, or returned no valid count. That includes 0: then not even this runtime
 * was counted. Holds nothing of the native error.
 */
export class RuntimeCountFailedError extends Error {
  override readonly name = 'RuntimeCountFailedError';
  readonly code = 'runtimeCountFailed';

  constructor() {
    super('the count of JavaScript runtimes failed');
  }
}

/**
 * Loads the native module and returns the `RuntimeCount` port over it. Changes nothing.
 *
 * @throws {FileStatUnavailableError} if the native module cannot be loaded, or is a build from
 *   before #351 without the function.
 */
export function loadRuntimeCount(): RuntimeCount {
  const native = requireRuntimeCount();
  return {
    read: () => {
      const count = callCount(native);
      if (!isRuntimeCount(count)) throw new RuntimeCountFailedError();
      return count;
    },
  };
}

function callCount(native: NativeRuntimeCount): unknown {
  try {
    return native.countJavaScriptRuntimes();
  } catch {
    // Dropped on purpose, as in `index.ts`: nothing native leaves this wrapper.
    throw new RuntimeCountFailedError();
  }
}

function isRuntimeCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}

function requireRuntimeCount(): NativeRuntimeCount {
  let native: unknown;
  try {
    native = requireNativeModule(NATIVE_MODULE_NAME);
  } catch {
    throw new FileStatUnavailableError();
  }
  if (!hasCountFunction(native)) throw new FileStatUnavailableError();
  return native;
}

function hasCountFunction(native: unknown): native is NativeRuntimeCount {
  if (typeof native !== 'object' || native === null) return false;
  return (
    'countJavaScriptRuntimes' in native && typeof native.countJavaScriptRuntimes === 'function'
  );
}
