import { beforeEach, describe, expect, it, jest } from '@jest/globals';

import { loadStoredFileStat, loadStoredFileSync } from '../../modules/stored-file-stat';
import {
  formatSelfTestReport,
  runSyncToStorageSelfTest,
  type SelfTestCheck,
  type SelfTestPlatform,
  type SelfTestResult,
  type SyncSelfTestDeps,
} from '../../modules/stored-file-stat/self-test';
import type { FileSync } from '../../services/files/file-sync';
import {
  createFakeSelfTestDevice,
  FAKE_FILE_SIZE,
  FAKE_LARGE_FILE_SIZE,
  fakeNativeError,
  type FakeSelfTestDevice,
} from '../../test-support/fake-self-test-device';

// The port under test is the real wrapper (`loadStoredFileSync`) over the fake device's native
// module, so request refusal and error mapping are the ones the file service uses.
jest.mock('expo', () => {
  const holder: { native: unknown } = { native: null };
  return { __holder: holder, requireNativeModule: () => holder.native };
});
const { __holder: holder } = jest.requireMock<{ __holder: { native: unknown } }>('expo');

/** Every check of the sync run, in the order it runs them. */
const SYNC_CHECKS_IN_ORDER: readonly SelfTestCheck[] = [
  'sync-file',
  'sync-large-file',
  'sync-missing',
  'sync-size-mismatch',
  'sync-symlink-file',
  'sync-directory-file',
  'sync-symlink-folder',
  'sync-native-error-without-path',
  'sync-cleanup',
];

let device: FakeSelfTestDevice;

function useDevice(platform: SelfTestPlatform): FakeSelfTestDevice {
  device = createFakeSelfTestDevice(platform);
  holder.native = device.native;
  return device;
}

/** A clock that advances by `step` milliseconds on each reading. */
function steppingClock(step: number): () => number {
  let time = 1_000;
  return () => {
    time += step;
    return time;
  };
}

function depsFor(
  options: { readonly fileSync?: FileSync; readonly now?: () => number } = {},
): SyncSelfTestDeps {
  return {
    native: device.native,
    fileStat: loadStoredFileStat(),
    fileSync: options.fileSync ?? loadStoredFileSync(),
    now: options.now ?? steppingClock(42),
    platform: device.platform,
    cacheDirectory: device.cacheDirectory,
    dataDirectory: device.dataDirectory,
    openForReading: (path) => device.openForReading(path),
  };
}

function run(
  options: { readonly fileSync?: FileSync; readonly now?: () => number } = {},
): Promise<readonly SelfTestResult[]> {
  return runSyncToStorageSelfTest(depsFor(options));
}

function resultOf(results: readonly SelfTestResult[], check: SelfTestCheck): SelfTestResult {
  const found = results.find((entry) => entry.check === check);
  if (found === undefined) throw new Error(`no result for ${check}`);
  return found;
}

/** The checks that failed, with their details. */
function failures(results: readonly SelfTestResult[]): readonly (readonly [string, string])[] {
  return results.filter((entry) => !entry.passed).map((entry) => [entry.check, entry.detail]);
}

beforeEach(() => {
  useDevice('ios');
});

describe('runSyncToStorageSelfTest on a device that behaves as ADR-0035 says', () => {
  it.each<SelfTestPlatform>(['ios', 'android'])(
    'passes every check on %s, in order, with cleanup last',
    async (platform) => {
      useDevice(platform);

      const results = await run();

      expect(results.map((entry) => entry.check)).toEqual(SYNC_CHECKS_IN_ORDER);
      expect(failures(results)).toEqual([]);
      expect(resultOf(results, 'sync-large-file').detail).toBe('ms:42');
    },
  );

  it('syncs with the scratch folder as top folder, and the sizes of the cases', async () => {
    await run();

    const { root } = device.fixture;
    expect(device.calls.filter((call) => call.startsWith('syncToStorage'))).toEqual([
      `syncToStorage ${device.fixture.file} ${root} ${FAKE_FILE_SIZE}`,
      `syncToStorage ${device.fixture.largeFile} ${root} ${FAKE_LARGE_FILE_SIZE}`,
      `syncToStorage ${device.fixture.missing} ${root} ${FAKE_FILE_SIZE}`,
      `syncToStorage ${device.fixture.file} ${root} ${FAKE_FILE_SIZE + 1}`,
      `syncToStorage ${device.fixture.link} ${root} ${FAKE_FILE_SIZE}`,
      `syncToStorage ${device.fixture.folder} ${root} ${FAKE_FILE_SIZE}`,
      `syncToStorage ${device.fixture.fileBelowFolderLink} ${root} ${FAKE_FILE_SIZE}`,
      `syncToStorage ${device.fixture.missing} ${root} ${FAKE_FILE_SIZE}`,
      `syncToStorage ${device.fixture.fileBelowFolderLink} ${root} ${FAKE_FILE_SIZE}`,
    ]);
    expect(device.calls[0]).toBe('create');
    expect(device.calls.at(-2)).toBe('remove');
  });

  it('runs one call after the other, so the time of the large file is its own', async () => {
    let pending = 0;
    let most = 0;
    const real = loadStoredFileSync();
    const fileSync: FileSync = {
      syncToStorage: async (filePath, topDirectory, expectedSize) => {
        pending += 1;
        most = Math.max(most, pending);
        try {
          await real.syncToStorage(filePath, topDirectory, expectedSize);
        } finally {
          pending -= 1;
        }
      },
    };

    await run({ fileSync });

    expect(most).toBe(1);
  });

  it('records a clock that goes backwards as zero', async () => {
    const results = await run({ now: steppingClock(-5) });

    expect(resultOf(results, 'sync-large-file')).toEqual({
      check: 'sync-large-file',
      passed: true,
      detail: 'ms:0',
    });
  });

  it.each<SelfTestPlatform>(['ios', 'android'])(
    'reports no path on %s, in the results or in the report',
    async (platform) => {
      useDevice(platform);
      device.override('syncToStorage', device.fixture.file, { throws: fakeNativeError('EIO') });

      const results = await run();
      const report = formatSelfTestReport(platform, results);

      expect(failures(results)).toEqual([
        ['sync-file', 'threw:FileStatFailedError:syncToStorage:EIO'],
        ['sync-size-mismatch', 'diagnostic:EIO'],
      ]);
      expect(JSON.stringify(results)).not.toContain('/');
      expect(report).not.toContain('/');
      expect(report).not.toContain('stored-file-stat-self-test');
    },
  );
});

describe('runSyncToStorageSelfTest when a check finds a deviation', () => {
  it('fails sync-large-file with the diagnostic when the large file does not sync', async () => {
    device.override('syncToStorage', device.fixture.largeFile, {
      throws: fakeNativeError('ENOSPC'),
    });

    expect(failures(await run())).toEqual([
      ['sync-large-file', 'threw:FileStatFailedError:syncToStorage:ENOSPC'],
    ]);
  });

  it('fails sync-missing when a missing file syncs', async () => {
    device.override('syncToStorage', device.fixture.missing, { returns: undefined });

    // The raw native call of the error check gets the same wrong answer.
    expect(failures(await run())).toEqual([
      ['sync-missing', 'no-error'],
      ['sync-native-error-without-path', 'no-error'],
    ]);
  });

  it('fails sync-symlink-file when the file link is followed', async () => {
    device.override('syncToStorage', device.fixture.link, { returns: null });

    expect(failures(await run())).toEqual([['sync-symlink-file', 'no-error']]);
  });

  it('fails sync-symlink-folder when a link among the folders is followed', async () => {
    device.override('syncToStorage', device.fixture.fileBelowFolderLink, { returns: undefined });

    expect(failures(await run())).toEqual([
      ['sync-symlink-folder', 'no-error'],
      ['sync-native-error-without-path', 'no-error'],
    ]);
  });

  it('fails sync-directory-file on another diagnostic', async () => {
    device.override('syncToStorage', device.fixture.folder, {
      throws: fakeNativeError('EISDIR'),
    });

    expect(failures(await run())).toEqual([['sync-directory-file', 'diagnostic:EISDIR']]);
  });

  it('fails a failure check when the port throws something else', async () => {
    const real = loadStoredFileSync();
    const fileSync: FileSync = {
      syncToStorage: (filePath, topDirectory, expectedSize) =>
        filePath === device.fixture.link
          ? Promise.reject(new TypeError('not the port error'))
          : real.syncToStorage(filePath, topDirectory, expectedSize),
    };

    expect(failures(await run({ fileSync }))).toEqual([['sync-symlink-file', 'threw:TypeError']]);
  });

  it('fails sync-large-file when the native sync resolves with a value', async () => {
    device.override('syncToStorage', device.fixture.largeFile, { returns: true });

    expect(failures(await run())).toEqual([
      ['sync-large-file', 'threw:FileStatFailedError:syncToStorage:none'],
    ]);
  });
});

describe('runSyncToStorageSelfTest on native errors', () => {
  it('fails sync-native-error-without-path when the message names the case', async () => {
    device.override('syncToStorage', device.fixture.missing, {
      throws: fakeNativeError(`ENOENT] at ${device.fixture.missing} [diagnostic: ENOENT`),
    });

    expect(failures(await run())).toEqual([['sync-native-error-without-path', 'path-in-error']]);
  });

  it('fails sync-native-error-without-path when the message names the folder link', async () => {
    device.override('syncToStorage', device.fixture.fileBelowFolderLink, {
      throws: fakeNativeError(`ELOOP] at ${device.fixture.folderLink} [diagnostic: ELOOP`),
    });

    expect(failures(await run())).toEqual([['sync-native-error-without-path', 'path-in-error']]);
  });

  it('fails sync-native-error-without-path on an error without ERR_FILE_STAT', async () => {
    device.override('syncToStorage', device.fixture.missing, {
      throws: new TypeError('not a file stat error'),
    });

    expect(resultOf(await run(), 'sync-native-error-without-path')).toEqual({
      check: 'sync-native-error-without-path',
      passed: false,
      detail: 'not-file-stat-error:TypeError',
    });
  });
});

describe('runSyncToStorageSelfTest when setting up or cleaning up fails', () => {
  it('reports sync-setup and still removes the cases when creating them fails', async () => {
    device.createError = { thrown: fakeNativeError('EEXIST') };

    expect(await run()).toEqual([
      { check: 'sync-setup', passed: false, detail: 'threw:Error:EEXIST' },
      { check: 'sync-cleanup', passed: true, detail: 'ok' },
    ]);
    expect(device.calls).toEqual(['create', 'remove']);
  });

  it('reports an invalid fixture without the sync cases', async () => {
    const { folderLink: _folderLink, ...withoutLink } = device.fixture;
    device.fixtureResult = { value: withoutLink };

    expect((await run())[0]).toEqual({
      check: 'sync-setup',
      passed: false,
      detail: 'threw:InvalidSelfTestFixtureError',
    });
  });

  it('fails sync-cleanup when the scratch folder is still there afterwards', async () => {
    device.keepScratch = true;

    expect((await run()).at(-1)).toEqual({
      check: 'sync-cleanup',
      passed: false,
      detail: 'scratch-left',
    });
  });
});
