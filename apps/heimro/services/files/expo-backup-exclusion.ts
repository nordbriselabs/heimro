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

/**
 * The port for this platform. On iOS the module is loaded on the first call and kept once that
 * succeeded; a load failure throws `BackupExclusionUnavailableError` from that call and is tried
 * again on the next.
 *
 * @param os the platform, `Platform.OS` on the device.
 * @param load loads the iOS port, `loadBackupExclusion` on the device.
 */
export function createDeviceBackupExclusion(
  os: string = Platform.OS,
  load: () => BackupExclusion = loadBackupExclusion,
): BackupExclusion {
  if (os !== IOS) return NO_OP;
  let loaded: BackupExclusion | null = null;
  const port = (): BackupExclusion => {
    loaded ??= load();
    return loaded;
  };
  return {
    setExcluded: (path, excluded) => port().setExcluded(path, excluded),
    isExcluded: (path) => port().isExcluded(path),
  };
}

/** Whether a port error means the native module could not be loaded (R9 then skips its clear). */
export const isBackupExclusionUnavailable: IsUnavailable = (error) =>
  error instanceof BackupExclusionUnavailableError;
