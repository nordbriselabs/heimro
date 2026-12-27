/**
 * Adapter: the `FileStat` port over the local Expo module `StoredFileStat` (ADR-0015).
 *
 * The native code (`ios/`, `android/`) calls `lstat(2)`, `realpath(3)`, `opendir`/`readdir`,
 * `unlink(2)` and `rmdir(2)` on iOS, and `java.nio.file`, `android.system.Os.unlink` and
 * `android.system.Os.remove` on Android. `list`, `unlink`, `removeEmptyDirectory` (#572) and the
 * `mtimeMs` of a file are the additions of ADR-0026 point 5. This wrapper adds the parts that can be
 * tested in Jest:
 * - It refuses a path before any native call unless it is absolute, holds no NUL and has no
 *   trailing `/`, no empty, `.` or `..` segment (ADR-0015, section 1).
 * - It replaces every native error with its own error that has a fixed message, no `cause` and
 *   none of the native `message` or `stack`, so no path leaves through an error (section 3).
 * - It checks the shape of what the native code returns, so a wrong value can never be taken for
 *   a file fact.
 *
 * The native module loads only when `loadStoredFileStat` is called – on the backup path and, at
 * app start, only by the first `FileStat` call inside the start cleanup run (ADR-0015, section 4,
 * as narrowed by ADR-0025) and by the repair of an interrupted restore, after its guard file was
 * written (ADR-0046). Only the app's wiring imports this file, and the module's own
 * development-only self-test (`self-test.ts`, #205), which loads the module when its dev-menu item
 * is tapped.
 *
 * ADR-0040 adds the writing functions `createDirectory` and `writeNewFile`, loaded on their own by
 * `loadStoredFileWrites` (at the end of this file) with the same path refusal and error rules.
 * ADR-0060 §3 adds `copyNewFile` to them, which copies a file without holding it in memory.
 * ADR-0035 §2 adds the asynchronous `syncToStorage` (`open`, `fstat`, `fsync`, on iOS
 * `fcntl(F_FULLFSYNC)`), loaded on its own by `loadStoredFileSync` when a stored file is saved.
 * ADR-0046 §5 adds the restart latch, loaded on its own by `loadRestoreLatch`; it takes no path.
 */
import { requireNativeModule } from 'expo';

import type { RestoreLatch } from '../../services/backup/restore-latch';
import type { EntryStat, EntryType, FileTree, ListedEntry } from '../../services/files/file-stat';
import type { FileSync } from '../../services/files/file-sync';
import type { StoredFileWrites } from '../../services/files/stored-files';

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
  removeEmptyDirectory(path: string): unknown;
}

/**
 * The operation that failed, for the error. Never the path. `createDirectory` and `writeNewFile`
 * are the writing functions of ADR-0040, `copyNewFile` is the one of ADR-0060 §3
 * (`loadStoredFileWrites`), `syncToStorage` is the addition of ADR-0035 §2 (`loadStoredFileSync`).
 */
export type FileStatOperation =
  | 'lstat'
  | 'realpath'
  | 'list'
  | 'unlink'
  | 'removeEmptyDirectory'
  | 'createDirectory'
  | 'writeNewFile'
  | 'copyNewFile'
  | 'syncToStorage';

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
 * `snapshot-failed` `error` on it; the file service maps a failed `createDirectory` or
 * `writeNewFile` to `write-failed` (ADR-0040 §3). A failed `copyNewFile` follows the same contract
 * (ADR-0060 §3). `message` holds no path, and there is no `cause`: native messages can hold the
 * path.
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
    removeEmptyDirectory: (path) => {
      // Like `unlink`. On a build from before #572 the function is missing, and the call throws too.
      callNative('removeEmptyDirectory', path, native);
    },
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
  operation: keyof NativeStoredFileStat,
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

// --- Writing stored files (ADR-0040, ADR-0060 §3) ---

/**
 * The writing functions of the native module (ADR-0040 §1): `createDirectory` is a synchronous
 * `Function`, `writeNewFile` and `copyNewFile` (ADR-0060 §3) are `AsyncFunction`s that return a
 * promise. Results are `unknown`, as above. A build from before ADR-0060 has no `copyNewFile`.
 */
interface NativeStoredFileWrites {
  createDirectory(path: string): unknown;
  writeNewFile(path: string, bytes: Uint8Array): unknown;
  copyNewFile?(sourcePath: string, destinationPath: string, expectedSize: number): unknown;
}

/**
 * `writeNewFile` was given bytes that are no `Uint8Array`, before any native call (ADR-0040 §1).
 * A wiring error, not user input.
 */
export class FileStatBytesRefusedError extends Error {
  override readonly name = 'FileStatBytesRefusedError';
  readonly code = 'fileStatBytesRefused';

  constructor() {
    super('writeNewFile takes only a Uint8Array');
  }
}

/**
 * `copyNewFile` was given a size that is no non-negative safe integer, before any native call
 * (ADR-0060 §3). A wiring error, not user input.
 */
export class FileStatSizeRefusedError extends Error {
  override readonly name = 'FileStatSizeRefusedError';
  readonly code = 'fileStatSizeRefused';

  constructor() {
    super('copyNewFile takes only a non-negative safe integer as the size');
  }
}

/**
 * Loads the native module and returns the `StoredFileWrites` port over its writing functions:
 * `createDirectory` (`mkdir`, mode `0700`, never recursive), `writeNewFile` (an exclusive `open`
 * with `O_CREAT | O_EXCL | O_NOFOLLOW`, mode `0600`, all bytes written, no `fsync`; ADR-0040) and
 * `copyNewFile` (the same `open`, filled from a source opened with `O_NOFOLLOW` through one 64 KiB
 * buffer; ADR-0060 §3). Each refuses a path that breaks ADR-0015 §1 before any native call –
 * `createDirectory` with a throw, the others with a rejected promise – and turns every native error
 * into `FileStatFailedError`. On a build from before ADR-0060 only `copyNewFile` is missing: it
 * rejects with `FileStatUnavailableError`, and the other two keep working.
 *
 * @throws {FileStatUnavailableError} if the native module cannot be loaded, or is a build from
 *   before ADR-0040 without the two functions.
 */
export function loadStoredFileWrites(): StoredFileWrites {
  const native = requireStoredFileWrites();
  return {
    createDirectory: (path) => {
      if (!isAcceptedPath(path)) throw new FileStatPathRefusedError();
      let result: unknown;
      try {
        result = native.createDirectory(path);
      } catch (error: unknown) {
        throw new FileStatFailedError('createDirectory', nativeDiagnostic(error));
      }
      if (!isNoResult(result)) throw new FileStatFailedError('createDirectory', null);
    },
    writeNewFile: async (path, bytes) => {
      // An `async` function: every refusal below is a rejected promise, never a synchronous throw.
      if (!isAcceptedPath(path)) throw new FileStatPathRefusedError();
      if (!(bytes instanceof Uint8Array)) throw new FileStatBytesRefusedError();
      let result: unknown;
      try {
        result = await native.writeNewFile(path, bytes);
      } catch (error: unknown) {
        throw new FileStatFailedError('writeNewFile', nativeDiagnostic(error));
      }
      if (!isNoResult(result)) throw new FileStatFailedError('writeNewFile', null);
    },
    copyNewFile: async (sourcePath, destinationPath, expectedSize) => {
      // `async` for the same reason: every refusal is a rejected promise.
      if (!isAcceptedPath(sourcePath) || !isAcceptedPath(destinationPath)) {
        throw new FileStatPathRefusedError();
      }
      if (!isAcceptedSize(expectedSize)) throw new FileStatSizeRefusedError();
      if (typeof native.copyNewFile !== 'function') throw new FileStatUnavailableError();
      let result: unknown;
      try {
        result = await native.copyNewFile(sourcePath, destinationPath, expectedSize);
      } catch (error: unknown) {
        throw new FileStatFailedError('copyNewFile', nativeDiagnostic(error));
      }
      if (!isNoResult(result)) throw new FileStatFailedError('copyNewFile', null);
    },
  };
}

function requireStoredFileWrites(): NativeStoredFileWrites {
  let native: unknown;
  try {
    native = requireNativeModule(NATIVE_MODULE_NAME);
  } catch {
    // Dropped on purpose, as in `requireStoredFileStat`: nothing native leaves this wrapper.
    throw new FileStatUnavailableError();
  }
  if (!hasWriteFunctions(native)) throw new FileStatUnavailableError();
  return native;
}

/**
 * True if the module has both writing functions of ADR-0040; a build from before it has neither.
 * `copyNewFile` is looked for only when it is called.
 */
function hasWriteFunctions(native: unknown): native is NativeStoredFileWrites {
  if (typeof native !== 'object' || native === null) return false;
  const record = native as Readonly<Record<string, unknown>>;
  return typeof record.createDirectory === 'function' && typeof record.writeNewFile === 'function';
}

/**
 * True for the result of a native function that returns nothing: `undefined`, as Swift's `Void`
 * reaches JS, or `null`, as Kotlin's `Unit` does (expo-modules-core converts `Unit` to `null`).
 * Anything else is no valid result (ADR-0040 §1).
 */
function isNoResult(result: unknown): boolean {
  return result === undefined || result === null;
}

// --- Syncing stored files (ADR-0035 §2) ---

/** The sync function of the native module, an `AsyncFunction`: it runs off the JavaScript thread. */
interface NativeStoredFileSync {
  syncToStorage(filePath: string, topDirectory: string, expectedSize: number): unknown;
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
  const native = requireStoredFileSync();
  return {
    // An `async` function: every refusal and every native error, thrown at once or not, is a
    // rejected promise (ADR-0035 §2).
    syncToStorage: async (filePath, topDirectory, expectedSize) => {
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
    },
  };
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
    isAcceptedSize(expectedSize)
  );
}

/** True for a non-negative safe integer: a file size a JS number holds exactly. */
function isAcceptedSize(size: number): boolean {
  return Number.isSafeInteger(size) && size >= 0;
}

function requireStoredFileSync(): NativeStoredFileSync {
  let native: unknown;
  try {
    native = requireNativeModule(NATIVE_MODULE_NAME);
  } catch {
    // Dropped on purpose, as in `requireStoredFileStat`: nothing native leaves this wrapper.
    throw new FileStatUnavailableError();
  }
  if (!hasSyncFunction(native)) throw new FileStatUnavailableError();
  return native;
}

/** True if the module has `syncToStorage`; a build from before #156 does not. */
function hasSyncFunction(native: unknown): native is NativeStoredFileSync {
  if (typeof native !== 'object' || native === null) return false;
  return typeof (native as Readonly<Record<string, unknown>>).syncToStorage === 'function';
}

// --- The restart latch (ADR-0046 §5) ---

/** The latch functions of the native module: synchronous, no path, no file. */
interface NativeRestoreLatch {
  acquireRestoreLatch(): unknown;
  releaseRestoreLatch(): unknown;
}

/**
 * A native latch call failed, or returned something that is no valid result. The state of the latch
 * is then not known; it never means "free" (ADR-0046 §5). Holds nothing of the native error.
 */
export class RestoreLatchFailedError extends Error {
  override readonly name = 'RestoreLatchFailedError';
  readonly code = 'restoreLatchFailed';
  readonly operation: keyof RestoreLatch;

  constructor(operation: keyof RestoreLatch) {
    super(`restore latch ${operation} failed`);
    this.operation = operation;
  }
}

/**
 * Loads the native module and returns the `RestoreLatch` port over its latch in process memory.
 * Loading does not take the latch.
 *
 * @throws {FileStatUnavailableError} if the native module cannot be loaded, or is a build from
 *   before ADR-0046 without the two functions.
 */
export function loadRestoreLatch(): RestoreLatch {
  const native = requireRestoreLatch();
  return {
    acquire: () => {
      const result = callLatch('acquire', () => native.acquireRestoreLatch());
      if (typeof result !== 'boolean') throw new RestoreLatchFailedError('acquire');
      return result;
    },
    release: () => {
      const result = callLatch('release', () => native.releaseRestoreLatch());
      if (!isNoResult(result)) throw new RestoreLatchFailedError('release');
    },
  };
}

/** Runs a native latch call and replaces any error it throws. */
function callLatch(operation: keyof RestoreLatch, call: () => unknown): unknown {
  try {
    return call();
  } catch {
    // Dropped on purpose, as in `requireStoredFileStat`: nothing native leaves this wrapper.
    throw new RestoreLatchFailedError(operation);
  }
}

function requireRestoreLatch(): NativeRestoreLatch {
  let native: unknown;
  try {
    native = requireNativeModule(NATIVE_MODULE_NAME);
  } catch {
    throw new FileStatUnavailableError();
  }
  if (!hasLatchFunctions(native)) throw new FileStatUnavailableError();
  return native;
}

/** True if the module has both latch functions; a build from before ADR-0046 has neither. */
function hasLatchFunctions(native: unknown): native is NativeRestoreLatch {
  if (typeof native !== 'object' || native === null) return false;
  const record = native as Readonly<Record<string, unknown>>;
  return (
    typeof record.acquireRestoreLatch === 'function' &&
    typeof record.releaseRestoreLatch === 'function'
  );
}
