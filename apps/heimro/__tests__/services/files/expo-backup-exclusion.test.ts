import { describe, expect, it, jest } from '@jest/globals';

import { BackupExclusionUnavailableError } from '../../../modules/backup-exclusion';
import {
  includeStagingInDeviceBackup,
  type BackupExclusion,
} from '../../../services/files/backup-exclusion';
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

  it('keeps a first load failure: every later call throws it, the load is never retried', () => {
    const native = createFakeBackupExclusion();
    const failure = new BackupExclusionUnavailableError();
    const load = jest
      .fn<() => BackupExclusion>()
      .mockImplementationOnce(() => {
        throw failure;
      })
      .mockImplementation(() => native);
    const port = createDeviceBackupExclusion('ios', load);

    expect(() => port.setExcluded(BACKUPS, true)).toThrow(failure);
    expect(() => port.isExcluded(BACKUPS)).toThrow(failure);

    expect(load).toHaveBeenCalledTimes(1);
    expect(native.calls).toEqual([]);
  });

  it('keeps a first successful load, so one instance cannot become unavailable (R2 and R9)', () => {
    const native = createFakeBackupExclusion();
    const load = jest
      .fn<() => BackupExclusion>()
      .mockImplementationOnce(() => native)
      .mockImplementation(() => {
        throw new BackupExclusionUnavailableError();
      });
    const port = createDeviceBackupExclusion('ios', load);

    port.setExcluded(BACKUPS, true);
    port.setExcluded(BACKUPS, false);
    expect(port.isExcluded(BACKUPS)).toBe(false);

    expect(load).toHaveBeenCalledTimes(1);
  });

  it('shares one instance between R2 and R9: R9 clears what R2 set, never skips', () => {
    const native = createFakeBackupExclusion();
    const staging = '/var/mobile/Documents/restore-staging';
    const load = jest
      .fn<() => BackupExclusion>()
      .mockImplementationOnce(() => native)
      .mockImplementation(() => {
        throw new BackupExclusionUnavailableError();
      });
    const port = createDeviceBackupExclusion('ios', load);
    const reports: unknown[] = [];

    port.setExcluded(staging, true); // R2
    const result = includeStagingInDeviceBackup(
      { documentDirectory: '/var/mobile/Documents', exclusion: port },
      isBackupExclusionUnavailable,
      (report) => reports.push(report),
    ); // R9

    expect(result).toBe('cleared');
    expect(native.excluded.has(staging)).toBe(false);
    expect(reports).toEqual([]);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('loads afresh in a new instance', () => {
    const native = createFakeBackupExclusion();
    const load = jest
      .fn<() => BackupExclusion>()
      .mockImplementationOnce(() => {
        throw new BackupExclusionUnavailableError();
      })
      .mockImplementation(() => native);

    expect(() => createDeviceBackupExclusion('ios', load).isExcluded(BACKUPS)).toThrow(
      BackupExclusionUnavailableError,
    );
    expect(createDeviceBackupExclusion('ios', load).isExcluded(BACKUPS)).toBe(false);
    expect(load).toHaveBeenCalledTimes(2);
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
