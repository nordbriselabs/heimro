/**
 * Adapter: the `FileStat` port over the local Expo module `StoredFileStat` (ADR-0015).
 *
 * The native code (`ios/`, `android/`) calls `lstat(2)` and `realpath(3)` on iOS and
 * `java.nio.file` on Android. This wrapper adds the parts that can be tested in Jest:
 * - It refuses a path before any native call unless it is absolute, holds no NUL and has no
 *   trailing `/`, no empty, `.` or `..` segment (ADR-0015, section 1).
 * - It replaces every native error with its own error that has a fixed message, no `cause` and
 *   none of the native `message` or `stack`, so no path leaves through an error (section 3).
 * - It checks the shape of what the native code returns, so a wrong value can never be taken for
 *   a file fact.
 *
 * The native module loads only when `loadStoredFileStat` is called – on the backup path and, at
 * app start, only by the first `FileStat` call inside the start cleanup run (ADR-0015, section 4,
 * as narrowed by ADR-0025). Only the app's wiring imports this file, and the module's own
 * development-only self-test (`self-test.ts`, #205), which loads the module when its dev-menu item
 * is tapped.
 */
import { requireNativeModule } from 'expo';

import type { EntryStat, FileStat } from '../../services/files/file-stat';

/** The name the Swift and Kotlin modules register under (`Name("StoredFileStat")`). */
export const NATIVE_MODULE_NAME = 'StoredFileStat';

/** The code the native code gives every error it throws (ADR-0015, section 3). */
const NATIVE_ERROR_CODE = 'ERR_FILE_STAT';

/**
 * How the native message carries its diagnostic: the errno name on iOS (`EACCES`), the exception's
 * `javaClass.simpleName` on Android (`AccessDeniedException`). Only an identifier is accepted –
 * no `/`, `.` or space – so not even part of a path can come through it.
 */
const NATIVE_DIAGNOSTIC = /\[diagnostic: ([A-Za-z][A-Za-z0-9_]{0,63})\]/;

const SEPARATOR = '/';
const NUL = '\0';
const REFUSED_SEGMENTS: ReadonlySet<string> = new Set(['', '.', '..']);

/**
 * What the native module exposes. Results are typed `unknown` on purpose: they cross the
 * JS–native border and are checked before they count as file facts.
 */
interface NativeStoredFileStat {
  lstat(path: string): unknown;
  realpath(path: string): unknown;
}

/** The operation that failed, for the error. Never the path. */
export type FileStatOperation = 'lstat' | 'realpath';

/**
 * A path was refused before any native call (ADR-0015, section 1). A wiring error, not user
 * input; `message` holds no path.
 */
export class FileStatPathRefusedError extends Error {
  override readonly name = 'FileStatPathRefusedError';
  readonly code = 'fileStatPathRefused';

  constructor() {
    super('file stat takes only an absolute path without NUL, trailing slash, empty, . or ..');
  }
}

/**
 * A native `lstat` or `realpath` failed, or returned something that is no valid result. The
 * backup ends with `snapshot-failed` `error` on it. `message` holds no path, and there is no
 * `cause`: native messages can hold the path.
 */
export class FileStatFailedError extends Error {
  override readonly name = 'FileStatFailedError';
  readonly code = 'fileStatFailed';
  readonly operation: FileStatOperation;
  /**
   * The errno name (iOS) or exception class name (Android) the native code reported, or null if
   * there was none. An identifier only, never a path.
   */
  readonly diagnostic: string | null;

  constructor(operation: FileStatOperation, diagnostic: string | null) {
    super(`file stat ${operation} failed`);
    this.operation = operation;
    this.diagnostic = diagnostic;
  }
}

/**
 * The native module could not be loaded (for example in Expo Go, or a build without it). The
 * backup ends with `snapshot-failed` `error` on it; app start never depends on the module.
 */
export class FileStatUnavailableError extends Error {
  override readonly name = 'FileStatUnavailableError';
  readonly code = 'fileStatUnavailable';

  constructor() {
    super('the native file stat module is not available');
  }
}

/**
 * Loads the native module and returns the `FileStat` over it. Call it on the backup path only,
 * so app start never depends on the module (ADR-0015, section 4).
 *
 * @throws {FileStatUnavailableError} if the native module cannot be loaded.
 */
export function loadStoredFileStat(): FileStat {
  const native = requireStoredFileStat();
  return {
    lstat: (path) => toEntryStat(callNative('lstat', path, native)),
    realpath: (path) => toRealpath(callNative('realpath', path, native)),
  };
}

function requireStoredFileStat(): NativeStoredFileStat {
  try {
    return requireNativeModule<NativeStoredFileStat>(NATIVE_MODULE_NAME);
  } catch {
    // The original is dropped on purpose: a fixed error is all the backup needs, and nothing
    // native leaves this wrapper (ADR-0015, section 3).
    throw new FileStatUnavailableError();
  }
}

/** Refuses a bad path, then runs the native call and replaces any error it throws. */
function callNative(
  operation: FileStatOperation,
  path: string,
  native: NativeStoredFileStat,
): unknown {
  if (!isAcceptedPath(path)) throw new FileStatPathRefusedError();
  try {
    return native[operation](path);
  } catch (error: unknown) {
    throw new FileStatFailedError(operation, nativeDiagnostic(error));
  }
}

/**
 * True for an absolute path without NUL whose segments are neither empty nor `.` or `..`; `/`
 * itself is accepted. A trailing `/` leaves an empty last segment and is refused with it.
 */
function isAcceptedPath(path: string): boolean {
  if (!path.startsWith(SEPARATOR) || path.includes(NUL)) return false;
  if (path === SEPARATOR) return true;
  return path
    .slice(SEPARATOR.length)
    .split(SEPARATOR)
    .every((segment) => !REFUSED_SEGMENTS.has(segment));
}

/**
 * The diagnostic of an error the native code threw with `ERR_FILE_STAT`, or null. Anything else –
 * another code, no message, no marker – gives null, and nothing of the error is kept. Exported for
 * the self-test, which reads raw native errors.
 */
export function nativeDiagnostic(error: unknown): string | null {
  if (typeof error !== 'object' || error === null) return null;
  if (!('code' in error) || error.code !== NATIVE_ERROR_CODE) return null;
  if (!('message' in error) || typeof error.message !== 'string') return null;
  return NATIVE_DIAGNOSTIC.exec(error.message)?.[1] ?? null;
}

/** Checks a native `lstat` result; anything that is not a valid `EntryStat` or null throws. */
function toEntryStat(result: unknown): EntryStat | null {
  if (result === null) return null;
  if (typeof result !== 'object' || !('type' in result)) {
    throw new FileStatFailedError('lstat', null);
  }
  switch (result.type) {
    case 'directory':
    case 'symlink':
    case 'other':
      return { type: result.type };
    case 'file':
      // Only the type is checked: home-core rejects a size that is no safe integer ≥ 0
      // (`InvalidPortResultError`, ADR-0015 section 1).
      if (!('size' in result) || typeof result.size !== 'number') {
        throw new FileStatFailedError('lstat', null);
      }
      return { type: 'file', size: result.size };
    default:
      throw new FileStatFailedError('lstat', null);
  }
}

/** Checks a native `realpath` result; anything but an absolute path throws. */
function toRealpath(result: unknown): string {
  if (typeof result !== 'string' || !result.startsWith(SEPARATOR)) {
    throw new FileStatFailedError('realpath', null);
  }
  return result;
}
