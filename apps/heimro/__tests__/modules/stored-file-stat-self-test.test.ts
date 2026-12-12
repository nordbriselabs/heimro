import { beforeEach, describe, expect, it, jest } from '@jest/globals';

import { FileStatFailedError, loadStoredFileStat } from '../../modules/stored-file-stat';
import {
  formatSelfTestReport,
  runStoredFileStatSelfTest,
  type SelfTestCheck,
  type SelfTestDeps,
  type SelfTestFixture,
  type SelfTestPlatform,
  type SelfTestResult,
} from '../../modules/stored-file-stat/self-test';
import type { FileStat } from '../../services/files/file-stat';
import {
  createFakeSelfTestDevice,
  FAKE_FILE_SIZE,
  fakeNativeError,
  type FakeSelfTestDevice,
} from '../../test-support/fake-self-test-device';

// The port under test is the real wrapper (`loadStoredFileStat`) over the fake device's native
// module, so path refusal and error mapping are the ones the backup uses.
jest.mock('expo', () => {
  const holder: { native: unknown } = { native: null };
  return { __holder: holder, requireNativeModule: () => holder.native };
});
const { __holder: holder } = jest.requireMock<{ __holder: { native: unknown } }>('expo');

/** Every check after `setup`, in the order the self-test runs them. */
const CHECKS_IN_ORDER: readonly SelfTestCheck[] = [
  'scratch-in-cache',
  'lstat-file',
  'lstat-directory',
  'lstat-symlink',
  'lstat-dangling-symlink',
  'lstat-missing',
  'lstat-unsearchable',
  'realpath-unsearchable',
  'realpath-loop',
  'lstat-unreadable-file',
  'read-unreadable-file',
  'trailing-slash-refused',
  'realpath-data-folder',
  'native-error-without-path',
  'cleanup',
];

let device: FakeSelfTestDevice;

function useDevice(platform: SelfTestPlatform): FakeSelfTestDevice {
  device = createFakeSelfTestDevice(platform);
  holder.native = device.native;
  return device;
}

/** The self-test's dependencies on the current fake device; `fileStat` may be replaced. */
function depsFor(options: { readonly fileStat?: FileStat } = {}): SelfTestDeps {
  return {
    native: device.native,
    fileStat: options.fileStat ?? loadStoredFileStat(),
    platform: device.platform,
    cacheDirectory: device.cacheDirectory,
    dataDirectory: device.dataDirectory,
    openForReading: (path) => device.openForReading(path),
  };
}

function run(options: { readonly fileStat?: FileStat } = {}): readonly SelfTestResult[] {
  return runStoredFileStatSelfTest(depsFor(options));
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

describe('runStoredFileStatSelfTest on a device that behaves as ADR-0015 says', () => {
  it.each<SelfTestPlatform>(['ios', 'android'])(
    'passes every check on %s, in order, with cleanup last',
    (platform) => {
      useDevice(platform);

      const results = run();

      expect(results.map((entry) => entry.check)).toEqual(CHECKS_IN_ORDER);
      expect(failures(results)).toEqual([]);
      expect(resultOf(results, 'lstat-file').detail).toBe('ok');
      expect(resultOf(results, 'realpath-data-folder').detail).toBe('resolved');
      expect(resultOf(results, 'read-unreadable-file').detail).toBe('threw:Error');
    },
  );

  it('creates the cases first and removes them last', () => {
    run();

    expect(device.calls[0]).toBe('create');
    expect(device.calls.at(-2)).toBe('remove');
    // After removing, the cleanup checks that the scratch folder is gone.
    expect(device.calls.at(-1)).toBe(`lstat ${device.fixture.root}`);
  });

  it.each<SelfTestPlatform>(['ios', 'android'])(
    'reports no path on %s, in the results or in the report',
    (platform) => {
      useDevice(platform);
      device.override('lstat', device.fixture.link, {
        throws: fakeNativeError('EIO'),
      });

      const results = run();
      const report = formatSelfTestReport(platform, results);

      expect(failures(results)).toEqual([['lstat-symlink', 'threw:FileStatFailedError:lstat:EIO']]);
      expect(JSON.stringify(results)).not.toContain('/');
      expect(report).not.toContain('/');
      expect(report).not.toContain('stored-file-stat-self-test');
    },
  );
});

describe('runStoredFileStatSelfTest when a check finds a deviation', () => {
  it('fails lstat-symlink when lstat follows the link', () => {
    device.override('lstat', device.fixture.link, {
      returns: { type: 'file', size: FAKE_FILE_SIZE },
    });

    expect(failures(run())).toEqual([['lstat-symlink', `got:file:${FAKE_FILE_SIZE}`]]);
  });

  it('fails lstat-missing when a missing path is reported as an entry', () => {
    device.override('lstat', device.fixture.missing, { returns: { type: 'other' } });

    expect(failures(run())).toEqual([['lstat-missing', 'got:other']]);
  });

  it('fails lstat-file on a wrong size and lstat-directory when the folder is gone', () => {
    device.override('lstat', device.fixture.file, { returns: { type: 'file', size: 1 } });
    device.override('lstat', device.fixture.folder, { returns: null });

    expect(failures(run())).toEqual([
      ['lstat-file', 'got:file:1'],
      ['lstat-directory', 'got:null'],
    ]);
  });

  it('fails lstat-unsearchable when the entry is listed instead of throwing', () => {
    device.override('lstat', device.fixture.unsearchableEntry, {
      returns: { type: 'file', size: FAKE_FILE_SIZE },
    });

    // The raw native call of the error check gets the same wrong answer.
    expect(failures(run())).toEqual([
      ['lstat-unsearchable', 'no-error'],
      ['native-error-without-path', 'no-error'],
    ]);
  });

  it('fails realpath-unsearchable on another diagnostic than EACCES', () => {
    device.override('realpath', device.fixture.unsearchableEntry, {
      throws: fakeNativeError('EPERM'),
    });

    expect(failures(run())).toEqual([['realpath-unsearchable', 'diagnostic:EPERM']]);
  });

  it('expects the Android exception class names on Android', () => {
    useDevice('android');
    device.override('realpath', device.fixture.loop, { throws: fakeNativeError('ELOOP') });

    expect(failures(run())).toEqual([['realpath-loop', 'diagnostic:ELOOP']]);
  });

  it('fails realpath-loop when the native error carries no diagnostic', () => {
    const error = new Error('no marker') as Error & { code: string };
    error.code = 'ERR_FILE_STAT';
    device.override('realpath', device.fixture.loop, { throws: error });

    const results = run();

    expect(resultOf(results, 'realpath-loop')).toEqual({
      check: 'realpath-loop',
      passed: false,
      detail: 'diagnostic:none',
    });
  });

  it('fails a failure check when the port refuses the path instead', () => {
    device.fixtureResult = {
      value: { ...device.fixture, loop: `${device.fixture.root}/folder/../loop-a` },
    };

    expect(resultOf(run(), 'realpath-loop')).toEqual({
      check: 'realpath-loop',
      passed: false,
      detail: 'threw:FileStatPathRefusedError',
    });
  });

  it('fails lstat-unreadable-file when the mode-000 file has another size', () => {
    device.override('lstat', device.fixture.unreadableFile, {
      returns: { type: 'file', size: 0 },
    });

    expect(failures(run())).toEqual([['lstat-unreadable-file', 'got:file:0']]);
  });

  it('fails read-unreadable-file when the mode-000 file opens', () => {
    device.unreadableOpens = true;

    expect(failures(run())).toEqual([['read-unreadable-file', 'opened']]);
  });

  it('fails trailing-slash-refused when a port lets a trailing slash through', () => {
    const real = loadStoredFileStat();
    const fileStat: FileStat = {
      lstat: (path) => (path.endsWith('/') ? { type: 'directory' } : real.lstat(path)),
      realpath: (path) => real.realpath(path),
    };

    expect(failures(run({ fileStat }))).toEqual([['trailing-slash-refused', 'not-refused']]);
  });

  it('fails trailing-slash-refused when the port throws another error for it', () => {
    const real = loadStoredFileStat();
    const fileStat: FileStat = {
      lstat: (path) => real.lstat(path),
      realpath: (path) => {
        if (path.endsWith('/')) throw new FileStatFailedError('realpath', 'EINVAL');
        return real.realpath(path);
      },
    };

    expect(failures(run({ fileStat }))).toEqual([
      ['trailing-slash-refused', 'threw:FileStatFailedError:realpath:EINVAL'],
    ]);
  });
});

describe('runStoredFileStatSelfTest on the data folder', () => {
  it('passes as unchanged when the data folder is already canonical', () => {
    useDevice('android');
    device.override('realpath', device.dataDirectory, { returns: device.dataDirectory });
    device.override('lstat', device.dataDirectory, { returns: { type: 'directory' } });

    expect(resultOf(run(), 'realpath-data-folder')).toEqual({
      check: 'realpath-data-folder',
      passed: true,
      detail: 'unchanged',
    });
  });

  it('fails on iOS when the canonical path is not below /private/var', () => {
    device.override('realpath', device.dataDirectory, { returns: device.dataDirectory });
    device.override('lstat', device.dataDirectory, { returns: { type: 'directory' } });

    expect(failures(run())).toEqual([['realpath-data-folder', 'not-under-private-var']]);
  });

  it('fails when realpath of the result gives yet another path', () => {
    device.override('realpath', device.dataDirectory, { returns: '/private/var/one' });
    device.override('realpath', '/private/var/one', { returns: '/private/var/two' });

    expect(failures(run())).toEqual([['realpath-data-folder', 'not-canonical']]);
  });

  it('fails when the canonical path is no folder', () => {
    const canonical = '/private/var/mobile/Containers/Data/Application/A1B2/Documents/data';
    device.override('lstat', canonical, { returns: { type: 'symlink' } });

    expect(failures(run())).toEqual([['realpath-data-folder', 'not-a-directory']]);
  });

  it('fails with the diagnostic when the data folder does not exist', () => {
    device.override('realpath', device.dataDirectory, { throws: fakeNativeError('ENOENT') });

    expect(failures(run())).toEqual([
      ['realpath-data-folder', 'threw:FileStatFailedError:realpath:ENOENT'],
    ]);
  });
});

describe('runStoredFileStatSelfTest on native errors', () => {
  it('fails native-error-without-path when the message names the case', () => {
    device.override('lstat', device.fixture.unsearchableEntry, {
      throws: fakeNativeError(`EACCES] at ${device.fixture.unsearchableEntry} [diagnostic: EACCES`),
    });

    expect(failures(run())).toEqual([['native-error-without-path', 'path-in-error']]);
  });

  it('fails native-error-without-path when the realpath message names the scratch folder', () => {
    device.override('realpath', device.fixture.loop, {
      throws: fakeNativeError(`ELOOP] in ${device.fixture.root} [diagnostic: ELOOP`),
    });

    expect(failures(run())).toEqual([['native-error-without-path', 'path-in-error']]);
  });

  it('checks the message only, not the stack with its JS frames', () => {
    // Jest's own stack names this test file, whose name contains the scratch folder's name.
    const error = fakeNativeError('ELOOP');
    error.stack = `Error\n    at ${device.fixture.root}`;
    device.override('realpath', device.fixture.loop, { throws: error });

    expect(failures(run())).toEqual([]);
  });

  it('checks a thrown value that is no Error by its text', () => {
    const thrown = { code: 'ERR_FILE_STAT', message: 'file stat failed [diagnostic: ELOOP]' };
    device.override('realpath', device.fixture.loop, { throws: thrown });

    const results = run();

    // The port cannot read it as an Error either, but it keeps the diagnostic.
    expect(resultOf(results, 'native-error-without-path').passed).toBe(true);
    expect(resultOf(results, 'realpath-loop').passed).toBe(true);
  });

  it('fails native-error-without-path on an error without ERR_FILE_STAT', () => {
    device.override('lstat', device.fixture.unsearchableEntry, {
      throws: new TypeError('not a file stat error'),
    });

    expect(resultOf(run(), 'native-error-without-path')).toEqual({
      check: 'native-error-without-path',
      passed: false,
      detail: 'not-file-stat-error:TypeError',
    });
  });

  it('fails native-error-without-path when the native call does not throw', () => {
    device.override('realpath', device.fixture.loop, { returns: '/somewhere' });

    expect(resultOf(run(), 'native-error-without-path')).toEqual({
      check: 'native-error-without-path',
      passed: false,
      detail: 'no-error',
    });
  });
});

describe('runStoredFileStatSelfTest on the scratch folder', () => {
  it('fails scratch-in-cache when the cases lie outside the cache directory', () => {
    const root = `${device.documentDirectory}/stored-file-stat-self-test`;
    device.fixtureResult = { value: { ...device.fixture, root } };

    expect(resultOf(run(), 'scratch-in-cache')).toEqual({
      check: 'scratch-in-cache',
      passed: false,
      detail: 'scratch-outside-cache',
    });
  });

  it('fails scratch-in-cache when a case lies outside the scratch folder', () => {
    const missing = `${device.dataDirectory}/missing`;
    device.fixtureResult = { value: { ...device.fixture, missing } };

    expect(resultOf(run(), 'scratch-in-cache')).toEqual({
      check: 'scratch-in-cache',
      passed: false,
      detail: 'case-outside-scratch',
    });
  });

  it('does not take a sibling folder with the same prefix for the cache directory', () => {
    const root = `${device.cacheDirectory}-old/stored-file-stat-self-test`;
    device.fixtureResult = { value: { ...device.fixture, root } };

    expect(resultOf(run(), 'scratch-in-cache').detail).toBe('scratch-outside-cache');
  });
});

describe('runStoredFileStatSelfTest when setting up or cleaning up fails', () => {
  it('reports setup and still removes the cases when creating them fails', () => {
    device.createError = { thrown: fakeNativeError('EEXIST') };

    const results = run();

    expect(results).toEqual([
      { check: 'setup', passed: false, detail: 'threw:Error:EEXIST' },
      { check: 'cleanup', passed: true, detail: 'ok' },
    ]);
    expect(device.calls).toEqual(['create', 'remove']);
  });

  it.each<readonly [string, (fixture: SelfTestFixture) => unknown]>([
    ['not an object', () => null],
    ['a string', () => 'fixture'],
    ['no paths', () => ({})],
    ['a relative path', (fixture) => ({ ...fixture, root: 'cache/stored-file-stat-self-test' })],
  ])('reports an invalid fixture (%s) and still cleans up', (_name, fixtureOf) => {
    device.fixtureResult = { value: fixtureOf(device.fixture) };

    const results = run();

    expect(results).toEqual([
      { check: 'setup', passed: false, detail: 'threw:InvalidSelfTestFixtureError' },
      { check: 'cleanup', passed: true, detail: 'ok' },
    ]);
    expect(device.calls).toEqual(['create', 'remove']);
  });

  it('reports an invalid fixture whose size is no number', () => {
    device.fixtureResult = { value: { ...device.fixture, fileSize: '27' } };

    expect(run()[0]).toEqual({
      check: 'setup',
      passed: false,
      detail: 'threw:InvalidSelfTestFixtureError',
    });
  });

  it('names a thrown value that is no Error by its type, and an unprintable name as Unnamed', () => {
    device.createError = { thrown: 'a string' };
    expect(run()[0]?.detail).toBe('threw:string');

    const error = new Error('with a path in its name');
    error.name = '/var/mobile/bad name';
    device.createError = { thrown: error };
    expect(run()[0]?.detail).toBe('threw:Unnamed');
  });

  it('fails cleanup when removing the cases throws', () => {
    device.removeError = { thrown: fakeNativeError('EACCES') };

    const results = run();

    expect(results.at(-1)).toEqual({
      check: 'cleanup',
      passed: false,
      detail: 'threw:Error:EACCES',
    });
    expect(results.slice(0, -1).every((entry) => entry.passed)).toBe(true);
  });

  it('fails cleanup when the scratch folder is still there afterwards', () => {
    device.keepScratch = true;

    expect(run().at(-1)).toEqual({ check: 'cleanup', passed: false, detail: 'scratch-left' });
  });
});

describe('formatSelfTestReport', () => {
  it('gives a summary line, then one line per check', () => {
    const results: readonly SelfTestResult[] = [
      { check: 'lstat-file', passed: true, detail: 'ok' },
      { check: 'realpath-loop', passed: false, detail: 'diagnostic:EACCES' },
    ];

    expect(formatSelfTestReport('android', results)).toBe(
      [
        'stored-file-stat self-test (android): 1 of 2 passed',
        'PASS lstat-file (ok)',
        'FAIL realpath-loop (diagnostic:EACCES)',
      ].join('\n'),
    );
  });
});
