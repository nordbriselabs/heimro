/**
 * Adapter: the `FileStat` port over the local Expo module `StoredFileStat` (ADR-0015), and the
 * `FileSync` port over its asynchronous `syncToStorage` (ADR-0035 §2).
 *
 * The native code (`ios/`, `android/`) calls `lstat(2)`, `realpath(3)`, `opendir`/`readdir` and
 * `unlink(2)` on iOS, and `java.nio.file` and `android.system.Os.unlink` on Android. `list`,
 * `unlink` and the `mtimeMs` of a file are the additions of ADR-0026 point 5; `syncToStorage`
 * (`open`, `fstat`, `fsync`, on iOS `fcntl(F_FULLFSYNC)`) is the addition of ADR-0035 §2. This
 * wrapper adds the parts that can be tested in Jest:
 * - It refuses a path before any native call unless it is absolute, holds no NUL and has no
 *   trailing `/`, no empty, `.` or `..` segment (ADR-0015, section 1).
 * - It replaces every native error with its own error that has a fixed message, no `cause` and
 *   none of the native `message` or `stack`, so no path leaves through an error (section 3).
 * - It checks the shape of what the native code returns, so a wrong value can never be taken for
 *   a file fact.
 *
 * The native module loads only when `loadStoredFileStat` or `loadStoredFileSync` is called – on
 * the backup path, on the first save of a stored file (ADR-0035 §2 "Loading") and, at app start,
 * only by the first `FileStat` call inside the start cleanup run (ADR-0015, section 4, as narrowed
 * by ADR-0025). Only the app's wiring imports this file, and the module's own development-only
 * self-test (`self-test.ts`, #205), which loads the module when its dev-menu item is tapped.
 */
import { requireNativeModule } from 'expo';

import type { EntryStat, EntryType, FileTree, ListedEntry } from '../../services/files/file-stat';
import type { FileSync } from '../../services/files/file-sync';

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
/**
 * What Android puts in a name whose bytes are no valid UTF-8. iOS throws `EILSEQ` for such a name;
 * refusing it here makes `list` throw on both platforms instead of returning a name that is not
 * the one on disk.
 */
const REPLACEMENT_CHARACTER = '\uFFFD';
const REFUSED_SEGMENTS: ReadonlySet<string> = new Set(['', '.', '..']);
const ENTRY_TYPES: ReadonlySet<string> = new Set<EntryType>([
  'file',
  'directory',
  'symlink',
  'other',
]);

/**
 * What the native module exposes. Results are typed `unknown` on purpose: they cross the
 * JS–native border and are checked before they count as file facts.
 */
interface NativeStoredFileStat {
  lstat(path: string): unknown;
  realpath(path: string): unknown;
  list(path: string): unknown;
  unlink(path: string): unknown;
  /** Asynchronous (`AsyncFunction`): runs off the JavaScript thread (ADR-0035 §2). */
  syncToStorage(filePath: string, topDirectory: string, expectedSize: number): unknown;
}

/**
 * The operation that failed, for the error. Never the path. `syncToStorage` is the addition of
 * ADR-0035 §2.
 */
export type FileStatOperation = 'lstat' | 'realpath' | 'list' | 'unlink' | 'syncToStorage';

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
 * A native call failed, or returned something that is no valid result. The backup ends with
 * `snapshot-failed` `error` on it. `message` holds no path, and there is no
 * `cause`: native messages can hold the path.
 *
 * For `syncToStorage` (ADR-0035 §2) it is also the rejection for a request refused before any
 * native call – a path against ADR-0015 §1, a file outside the top folder, a size that is no
 * non-negative safe integer – with `diagnostic` null; the file service fails the write with
 * `sync-failed` on it.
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
 * Loads the native module and returns the `FileTree` over it, which callers that need only file
 * facts take as a `FileStat`. Call it on the paths that need it only, so app start never depends on
 * the module (ADR-0015, section 4).
 *
 * @throws {FileStatUnavailableError} if the native module cannot be loaded.
 */
export function loadStoredFileStat(): FileTree {
  const native = requireStoredFileStat();
  return {
    lstat: (path) => toEntryStat(callNative('lstat', path, native)),
    realpath: (path) => toRealpath(callNative('realpath', path, native)),
    list: (path) => toListedEntries(callNative('list', path, native)),
    unlink: (path) => {
      // `unlink` reports nothing; only whether it threw counts.
      callNative('unlink', path, native);
    },
  };
}

/**
 * Loads the native module and returns the `FileSync` port over its `syncToStorage` (ADR-0035 §2),
 * the live adapter for `StoredFilesDeps.loadFileSync`. The file service calls it on a save, so
 * app start never depends on the module (ADR-0015 §4, ADR-0025).
 *
 * @throws {FileStatUnavailableError} if the native module cannot be loaded, or is a build without
 *   `syncToStorage`.
 */
export function loadStoredFileSync(): FileSync {
  const native = requireStoredFileStat();
  if (typeof native.syncToStorage !== 'function') throw new FileStatUnavailableError();
  return {
    syncToStorage: (filePath, topDirectory, expectedSize) =>
      syncToStorage(native, filePath, topDirectory, expectedSize),
  };
}

/**
 * Refuses a bad request, then runs the native sync and replaces any error it gives. Async, so a
 * refusal and a synchronous native throw both come out as a rejection (ADR-0035 §2).
 */
async function syncToStorage(
  native: NativeStoredFileStat,
  filePath: string,
  topDirectory: string,
  expectedSize: number,
): Promise<void> {
  if (!isAcceptedSyncRequest(filePath, topDirectory, expectedSize)) {
    throw new FileStatFailedError('syncToStorage', null);
  }
  let result: unknown;
  try {
    result = await native.syncToStorage(filePath, topDirectory, expectedSize);
  } catch (error: unknown) {
    throw new FileStatFailedError('syncToStorage', nativeDiagnostic(error));
  }
  if (!isNoResult(result)) throw new FileStatFailedError('syncToStorage', null);
}

/**
 * True if both paths pass ADR-0015 §1, the file lies below the top folder (`topDirectory + '/'`,
 * never a bare prefix, so `/a/data-old/x` is not below `/a/data`) and the size is a non-negative
 * safe integer (ADR-0035 §2 "Path and size rules").
 */
function isAcceptedSyncRequest(
  filePath: string,
  topDirectory: string,
  expectedSize: number,
): boolean {
  return (
    isAcceptedPath(filePath) &&
    isAcceptedPath(topDirectory) &&
    filePath.startsWith(topDirectory + SEPARATOR) &&
    Number.isSafeInteger(expectedSize) &&
    expectedSize >= 0
  );
}

/**
 * True for what a native function that returns nothing resolves with: `undefined` on iOS (a Swift
 * `Void`), `null` on Android (Expo resolves a Kotlin `Unit` with `null`). Anything else – a value
 * of any kind – is no valid result.
 */
function isNoResult(result: unknown): boolean {
  return result === undefined || result === null;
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
  operation: Exclude<FileStatOperation, 'syncToStorage'>,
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
 * itself is accepted. A trailing `/` leaves an empty last segment and is refused with it. Exported
 * for the `backup-exclusion` module, which takes paths by the same rule (ADR-0039 §2).
 */
export function isAcceptedPath(path: string): boolean {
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
      return { type: 'file', size: result.size, ...toModificationTime(result) };
    default:
      throw new FileStatFailedError('lstat', null);
  }
}

/**
 * The `mtimeMs` of a native `file` result as an optional field. It is left out when the native
 * code sends none (a build from before ADR-0026 point 5, or a time it cannot represent) and when it
 * is a whole number beyond the safe integers, which a JS number no longer holds exactly: a caller
 * then keeps the file (ADR-0026 D5), and `lstat` keeps working for the backup, which needs no time.
 * A value that is no whole number at all throws.
 */
function toModificationTime(result: object): { mtimeMs?: number } {
  if (!('mtimeMs' in result) || result.mtimeMs === undefined) return {};
  if (typeof result.mtimeMs !== 'number' || !Number.isInteger(result.mtimeMs)) {
    throw new FileStatFailedError('lstat', null);
  }
  if (!Number.isSafeInteger(result.mtimeMs)) return {};
  return { mtimeMs: result.mtimeMs };
}

/** Checks a native `list` result; anything but an array of valid entries throws. */
function toListedEntries(result: unknown): readonly ListedEntry[] {
  if (!Array.isArray(result)) throw new FileStatFailedError('list', null);
  return result.map((entry: unknown) => toListedEntry(entry));
}

/**
 * Checks one entry of a native `list` result: a name that is a single path segment (never empty,
 * `.` or `..`, no `/`, NUL or U+FFFD), so joining it to the folder can never leave the folder, and an
 * `lstat` type.
 */
function toListedEntry(entry: unknown): ListedEntry {
  if (typeof entry !== 'object' || entry === null) throw new FileStatFailedError('list', null);
  if (!('name' in entry) || !isEntryName(entry.name)) throw new FileStatFailedError('list', null);
  if (!('type' in entry) || !isEntryType(entry.type)) throw new FileStatFailedError('list', null);
  return { name: entry.name, type: entry.type };
}

function isEntryName(name: unknown): name is string {
  return (
    typeof name === 'string' &&
    !REFUSED_SEGMENTS.has(name) &&
    !name.includes(SEPARATOR) &&
    !name.includes(NUL) &&
    !name.includes(REPLACEMENT_CHARACTER)
  );
}

function isEntryType(type: unknown): type is EntryType {
  return typeof type === 'string' && ENTRY_TYPES.has(type);
}

/** Checks a native `realpath` result; anything but an absolute path throws. */
function toRealpath(result: unknown): string {
  if (typeof result !== 'string' || !result.startsWith(SEPARATOR)) {
    throw new FileStatFailedError('realpath', null);
  }
  return result;
}
