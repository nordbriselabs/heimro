import { describe, expect, it, jest } from '@jest/globals';

import { BackupExclusionUnavailableError } from '../../../modules/backup-exclusion';
import type { BackupExclusion } from '../../../services/files/backup-exclusion';
import {
  createDeviceBackupExclusion,
  isBackupExclusionUnavailable,
} from '../../../services/files/expo-backup-exclusion';
import { createFakeBackupExclusion } from '../../../test-support/fake-backup-exclusion';

const BACKUPS = '/var/mobile/Documents/backups';

describe('createDeviceBackupExclusion', () => {
  it('loads the iOS module on the first call, not when the port is created, and only once', () => {
    const native = createFakeBackupExclusion();
    const load = jest.fn<() => BackupExclusion>(() => native);

    const port = createDeviceBackupExclusion('ios', load);
    expect(load).not.toHaveBeenCalled();

    port.setExcluded(BACKUPS, true);
    expect(port.isExcluded(BACKUPS)).toBe(true);

    expect(load).toHaveBeenCalledTimes(1);
    expect(native.calls).toEqual([`set ${BACKUPS} true`, `read ${BACKUPS}`]);
  });

  it('throws a load failure from the call and tries again on the next', () => {
    const native = createFakeBackupExclusion();
    const load = jest
      .fn<() => BackupExclusion>()
      .mockImplementationOnce(() => {
        throw new BackupExclusionUnavailableError();
      })
      .mockImplementation(() => native);
    const port = createDeviceBackupExclusion('ios', load);

    expect(() => port.setExcluded(BACKUPS, true)).toThrow(BackupExclusionUnavailableError);
    port.setExcluded(BACKUPS, true);

    expect(load).toHaveBeenCalledTimes(2);
    expect(native.excluded.has(BACKUPS)).toBe(true);
  });

  it.each(['android', 'web'])('is a no-op on %s and never loads the module', (os) => {
    const load = jest.fn<() => BackupExclusion>();

    const port = createDeviceBackupExclusion(os, load);
    port.setExcluded(BACKUPS, true);

    expect(port.isExcluded(BACKUPS)).toBe(false);
    expect(load).not.toHaveBeenCalled();
  });

  it('defaults to the platform of the device and the module loader', () => {
    // jest-expo runs as iOS; the real loader finds no native module in Jest.
    const port = createDeviceBackupExclusion();

    expect(() => port.isExcluded(BACKUPS)).toThrow(BackupExclusionUnavailableError);
  });
});

describe('isBackupExclusionUnavailable', () => {
  it('is true only for the error of a module that could not be loaded', () => {
    expect(isBackupExclusionUnavailable(new BackupExclusionUnavailableError())).toBe(true);
    expect(isBackupExclusionUnavailable(new Error('other'))).toBe(false);
    expect(isBackupExclusionUnavailable('unavailable')).toBe(false);
  });
});
