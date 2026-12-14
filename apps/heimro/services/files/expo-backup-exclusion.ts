/**
 * Wiring: the `BackupExclusion` port on the device (ADR-0039). On iOS it is the local Expo module
 * `modules/backup-exclusion`, loaded on the port's first call, never when this file is imported or
 * the port is created; on every other platform it is a no-op, because Android keeps the app out of
 * the device backup as a whole (`allowBackup: false`, ADR-0010).
 */
import { Platform } from 'react-native';

import {
  BackupExclusionUnavailableError,
  loadBackupExclusion,
} from '../../modules/backup-exclusion';
import type { BackupExclusion, IsUnavailable } from './backup-exclusion';

/** The platform that has the device backup attribute. */
const IOS = 'ios';

/** Android has no such attribute: setting does nothing, and nothing ever reads as excluded. */
const NO_OP: BackupExclusion = Object.freeze({
  setExcluded: () => undefined,
  isExcluded: () => false,
});

/** The result of the first load: the port, or the error that load threw. */
type LoadResult = { readonly port: BackupExclusion } | { readonly error: unknown };

/**
 * The port for this platform. On iOS the module is loaded on the first call, and the instance
 * keeps the result of that first load for its lifetime – success or failure: a load failure
 * throws from that call and from every later call, never retried. So a load that worked in R2
 * cannot read as "not loaded" in R9 of the same restore, which must share one instance
 * (ADR-0039 §3). A new instance loads afresh.
 *
 * @param os the platform, `Platform.OS` on the device.
 * @param load loads the iOS port, `loadBackupExclusion` on the device.
 */
export function createDeviceBackupExclusion(
  os: string = Platform.OS,
  load: () => BackupExclusion = loadBackupExclusion,
): BackupExclusion {
  if (os !== IOS) return NO_OP;
  let first: LoadResult | null = null;
  const port = (): BackupExclusion => {
    first ??= loadOnce(load);
    if ('error' in first) throw first.error;
    return first.port;
  };
  return {
    setExcluded: (path, excluded) => port().setExcluded(path, excluded),
    isExcluded: (path) => port().isExcluded(path),
  };
}

/** Runs `load` and keeps its outcome, so the caller can return or rethrow it on every call. */
function loadOnce(load: () => BackupExclusion): LoadResult {
  try {
    return { port: load() };
  } catch (error) {
    return { error };
  }
}

/** Whether a port error means the native module could not be loaded (R9 then skips its clear). */
export const isBackupExclusionUnavailable: IsUnavailable = (error) =>
  error instanceof BackupExclusionUnavailableError;
