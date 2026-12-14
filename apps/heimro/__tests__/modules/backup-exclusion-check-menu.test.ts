import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { Platform } from 'react-native';

import { loadBackupExclusion } from '../../modules/backup-exclusion';
import {
  backupExclusionCheckItem,
  CHECK_MENU_ITEM,
  formatBackupExclusionStates,
  runBackupExclusionCheckAndLog,
} from '../../modules/backup-exclusion/check-menu';
import { loadStoredFileStat } from '../../modules/stored-file-stat';
import type { BackupExclusion } from '../../services/files/backup-exclusion';
import type { FileStat } from '../../services/files/file-stat';
import {
  createFakeBackupExclusion,
  type FakeBackupExclusion,
} from '../../test-support/fake-backup-exclusion';
import { createFakeFileStat, type FakeFileStat } from '../../test-support/fake-file-stat';

// The loaders need the native modules; fakes stand in for them.
jest.mock('../../modules/stored-file-stat', () => ({ loadStoredFileStat: jest.fn() }));
jest.mock('../../modules/backup-exclusion', () => ({ loadBackupExclusion: jest.fn() }));
jest.mock('expo-file-system', () => ({
  Paths: { document: { uri: 'file:///var/mobile/Documents' } },
}));

const mockedLoadStat = jest.mocked<() => FileStat>(loadStoredFileStat);
const mockedLoadExclusion = jest.mocked<() => BackupExclusion>(loadBackupExclusion);

const DOCUMENTS = '/var/mobile/Documents';

let stat: FakeFileStat;
let exclusion: FakeBackupExclusion;
let info: jest.SpiedFunction<typeof console.info>;
let warn: jest.SpiedFunction<typeof console.warn>;

beforeEach(() => {
  jest.clearAllMocks();
  stat = createFakeFileStat();
  exclusion = createFakeBackupExclusion();
  mockedLoadStat.mockImplementation(() => stat);
  mockedLoadExclusion.mockImplementation(() => exclusion);
  info = jest.spyOn(console, 'info').mockImplementation(() => undefined);
  warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  info.mockRestore();
  warn.mockRestore();
  jest.restoreAllMocks();
});

describe('backupExclusionCheckItem', () => {
  it('is a dev-menu item that runs the check and closes the menu', () => {
    expect(backupExclusionCheckItem).toEqual({
      name: CHECK_MENU_ITEM,
      callback: runBackupExclusionCheckAndLog,
      shouldCollapse: true,
    });
  });
});

describe('runBackupExclusionCheckAndLog', () => {
  it('logs the state of the four folders and data/', () => {
    stat.addDirectory(`${DOCUMENTS}/backups`);
    stat.addDirectory(`${DOCUMENTS}/data`);
    exclusion.excluded.add(`${DOCUMENTS}/backups`);

    runBackupExclusionCheckAndLog();

    expect(info).toHaveBeenCalledWith(
      [
        'backup-exclusion check (ADR-0039):',
        '  backups/: excluded',
        '  backup-work/: missing',
        '  restore-staging/: missing',
        '  snapshots/: missing',
        '  data/: included',
      ].join('\n'),
    );
    expect(exclusion.calls.every((call) => call.startsWith('read '))).toBe(true);
  });

  it('says so when a native module is missing in this build', () => {
    mockedLoadExclusion.mockImplementation(() => {
      throw new Error('module missing');
    });

    runBackupExclusionCheckAndLog();

    expect(warn).toHaveBeenCalledWith(expect.stringContaining('not in this build'));
    expect(info).not.toHaveBeenCalled();
  });

  it('loads nothing on Android, which has no such attribute', () => {
    jest.replaceProperty(Platform, 'OS', 'android');

    runBackupExclusionCheckAndLog();

    expect(info).toHaveBeenCalledWith(expect.stringContaining('iOS only'));
    expect(mockedLoadStat).not.toHaveBeenCalled();
    expect(mockedLoadExclusion).not.toHaveBeenCalled();
  });
});

describe('formatBackupExclusionStates', () => {
  it('writes one line per folder after a header', () => {
    expect(formatBackupExclusionStates([{ folder: 'backups', state: 'error' }])).toBe(
      'backup-exclusion check (ADR-0039):\n  backups/: error',
    );
  });
});
