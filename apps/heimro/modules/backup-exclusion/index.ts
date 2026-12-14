/**
 * Adapter: the `BackupExclusion` port over the local Expo module `BackupExclusion` (ADR-0039), iOS
 * only.
 *
 * The native code (`ios/`) sets and reads `URLResourceValues.isExcludedFromBackup` on a fresh `URL`
 * per call. This wrapper adds the parts that can be tested in Jest (ADR-0039 §2):
 * - It refuses a path before any native call unless it passes ADR-0015 §1's rule (absolute, no NUL,
 *   no trailing `/`, no empty, `.` or `..` segment) – the checker of `stored-file-stat`, unchanged.
 * - It replaces every native error with its own error that has a fixed message, no `cause` and
 *   none of the native `message` or `stack`, keeping only the diagnostic identifier.
 * - It checks that a read returns a boolean, so nothing else can be taken for the attribute.
 *
 * The native module loads only when `loadBackupExclusion` is called; importing this file loads
 * nothing. Only the app's wiring (`services/files/expo-backup-exclusion.ts`) and the development
 * check (`check-menu.ts`) import it; on Android the wiring never loads it.
 */
import { requireNativeModule } from 'expo';

import type { BackupExclusion } from '../../services/files/backup-exclusion';
import { isAcceptedPath } from '../stored-file-stat';

/** The name the Swift module registers under (`Name("BackupExclusion")`). */
export const NATIVE_MODULE_NAME = 'BackupExclusion';

/** The code the native code gives every error it throws (ADR-0039 §2). */
const NATIVE_ERROR_CODE = 'ERR_BACKUP_EXCLUSION';

/**
 * How the native message carries its diagnostic: `Cocoa<code>`, `Posix<code>` or `Unknown`. Only
 * these forms are accepted, so not even part of a path can come through it.
 */
const NATIVE_DIAGNOSTIC = /\[diagnostic: ((?:Cocoa|Posix)-?\d{1,10}|Unknown)\]/;

/**
 * What the native module exposes. Results are typed `unknown` on purpose: they cross the
 * JS–native border and are checked before they count.
 */
interface NativeBackupExclusion {
  setExcludedFromBackup(path: string, excluded: boolean): unknown;
  isExcludedFromBackup(path: string): unknown;
}

/** The operation that failed, for the error. Never the path. */
export type BackupExclusionOperation = 'set' | 'read';

/** A path was refused before any native call. A wiring error; `message` holds no path. */
export class BackupExclusionPathRefusedError extends Error {
  override readonly name = 'BackupExclusionPathRefusedError';
  readonly code = 'backupExclusionPathRefused';

  constructor() {
    super(
      'backup exclusion takes only an absolute path without NUL, trailing slash, empty, . or ..',
    );
  }
}

/**
 * A native call failed, or a read returned no boolean. `message` holds no path, and there is no
 * `cause`: native messages could hold the path.
 */
export class BackupExclusionFailedError extends Error {
  override readonly name = 'BackupExclusionFailedError';
  readonly code = 'backupExclusionFailed';
  readonly operation: BackupExclusionOperation;
  /** `Cocoa<code>`, `Posix<code>` or `Unknown` as the native code reported it, or null. */
  readonly diagnostic: string | null;

  constructor(operation: BackupExclusionOperation, diagnostic: string | null) {
    super(`backup exclusion ${operation} failed`);
    this.operation = operation;
    this.diagnostic = diagnostic;
  }
}

/** The native module could not be loaded (Expo Go, Android, a build without it). */
export class BackupExclusionUnavailableError extends Error {
  override readonly name = 'BackupExclusionUnavailableError';
  readonly code = 'backupExclusionUnavailable';

  constructor() {
    super('the native backup exclusion module is not available');
  }
}

/**
 * Loads the native module and returns the `BackupExclusion` port over it. Call it on first use
 * only, so app start never depends on the module.
 *
 * @throws {BackupExclusionUnavailableError} if the native module cannot be loaded.
 */
export function loadBackupExclusion(): BackupExclusion {
  const native = requireBackupExclusion();
  return {
    setExcluded: (path, excluded) => {
      // `setExcludedFromBackup` reports nothing; only whether it threw counts.
      callNative('set', path, () => native.setExcludedFromBackup(path, excluded));
    },
    isExcluded: (path) =>
      toExcluded(callNative('read', path, () => native.isExcludedFromBackup(path))),
  };
}

function requireBackupExclusion(): NativeBackupExclusion {
  try {
    return requireNativeModule<NativeBackupExclusion>(NATIVE_MODULE_NAME);
  } catch {
    // The original is dropped on purpose: nothing native leaves this wrapper (ADR-0039 §2).
    throw new BackupExclusionUnavailableError();
  }
}

/** Refuses a bad path, then runs the native call and replaces any error it throws. */
function callNative(
  operation: BackupExclusionOperation,
  path: string,
  call: () => unknown,
): unknown {
  if (!isAcceptedPath(path)) throw new BackupExclusionPathRefusedError();
  try {
    return call();
  } catch (error: unknown) {
    throw new BackupExclusionFailedError(operation, nativeDiagnostic(error));
  }
}

/**
 * The diagnostic of an error the native code threw with `ERR_BACKUP_EXCLUSION`, or null. Anything
 * else – another code, no message, no marker – gives null, and nothing of the error is kept.
 */
function nativeDiagnostic(error: unknown): string | null {
  if (typeof error !== 'object' || error === null) return null;
  if (!('code' in error) || error.code !== NATIVE_ERROR_CODE) return null;
  if (!('message' in error) || typeof error.message !== 'string') return null;
  return NATIVE_DIAGNOSTIC.exec(error.message)?.[1] ?? null;
}

/** Checks a native read; anything but a boolean throws. */
function toExcluded(result: unknown): boolean {
  if (typeof result !== 'boolean') throw new BackupExclusionFailedError('read', null);
  return result;
}
