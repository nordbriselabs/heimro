import { beforeEach, describe, expect, it, jest } from '@jest/globals';

import { loadStoredFileStat, loadStoredFileWrites } from '../../modules/stored-file-stat';
import type { SelfTestPlatform } from '../../modules/stored-file-stat/self-test';
import {
  formatWriteSelfTestReport,
  LARGE_SIZE,
  patternBytes,
  runStoredFileWriteSelfTest,
  type WriteSelfTestCheck,
  type WriteSelfTestDeps,
  type WriteSelfTestResult,
} from '../../modules/stored-file-stat/write-self-test';
import {
  CASE_BYTES,
  createFakeWriteSelfTestDevice,
  LARGE_SOURCE_BYTES,
  TICK_MS,
  type FakeWriteSelfTestDevice,
} from '../../test-support/fake-write-self-test-device';

// The ports under test are the real wrappers (`loadStoredFileWrites`, `loadStoredFileStat`) over
// the fake device's native module, so path refusal and error mapping are the ones the file
// service uses.
jest.mock('expo', () => {
  const holder: { native: unknown } = { native: null };
  return { __holder: holder, requireNativeModule: () => holder.native };
});
const { __holder: holder } = jest.requireMock<{ __holder: { native: unknown } }>('expo');

/** Every check after `setup`, in the order the self-test runs them. */
const CHECKS_IN_ORDER: readonly WriteSelfTestCheck[] = [
  'scratch-in-cache',
  'write-new-file',
  'write-refuses-file',
  'write-refuses-folder',
  'write-refuses-file-link',
  'write-refuses-folder-link',
  'write-refuses-dangling-link',
  'create-directory',
  'create-directory-refuses-existing',
  'native-error-without-path',
  'write-3mb-duration',
  'copy-new-file',
  'copy-refuses-file',
  'copy-refuses-folder',
  'copy-refuses-file-link',
  'copy-refuses-folder-link',
  'copy-refuses-dangling-link',
  'copy-refuses-source-link',
  'copy-refuses-source-folder',
  'copy-refuses-wrong-size',
  'copy-refuses-long-source',
  'copy-50mb-duration',
  'cleanup',
];

let device: FakeWriteSelfTestDevice;

function useDevice(platform: SelfTestPlatform): FakeWriteSelfTestDevice {
  device = createFakeWriteSelfTestDevice(platform);
  holder.native = device.native;
  return device;
}

function deps(): WriteSelfTestDeps {
  return {
    native: device.native,
    writes: loadStoredFileWrites(),
    fileTree: loadStoredFileStat(),
    platform: device.platform,
    cacheDirectory: device.cacheDirectory,
    readFile: (path) => device.readFile(path),
    openForReading: (path) => device.openForReading(path),
    now: () => device.now(),
  };
}

function resultOf(
  results: readonly WriteSelfTestResult[],
  check: WriteSelfTestCheck,
): WriteSelfTestResult | undefined {
  return results.find((entry) => entry.check === check);
}

/** The checks that failed, with their details. */
function failures(results: readonly WriteSelfTestResult[]): Record<string, string> {
  return Object.fromEntries(
    results.filter((entry) => !entry.passed).map((entry) => [entry.check, entry.detail]),
  );
}

beforeEach(() => {
  useDevice('ios');
});

describe('runStoredFileWriteSelfTest', () => {
  it.each(['ios', 'android'] as const)('passes every check on a correct %s module', async (os) => {
    useDevice(os);

    const results = await runStoredFileWriteSelfTest(deps());

    expect(results.map((entry) => entry.check)).toEqual(CHECKS_IN_ORDER);
    expect(failures(results)).toEqual({});
    // Two `now` calls around the write: one tick.
    expect(resultOf(results, 'write-3mb-duration')?.detail).toBe(`ms:${TICK_MS}`);
    expect(resultOf(results, 'copy-50mb-duration')?.detail).toBe(`ms:${TICK_MS}`);
    expect(device.openHandles).toBe(0);
    expect(JSON.stringify(results)).not.toContain('/');
    // The cases were created first and removed last; nothing of them is left.
    expect(device.calls[0]).toBe('create');
    expect(device.calls.at(-1)).toBe('remove');
    expect(device.typeAt(device.fixture.root)).toBeNull();
  });

  it('writes the new files with the exact bytes, 3 MB included', async () => {
    const writes: string[] = [];
    const port = loadStoredFileWrites();
    const recording: WriteSelfTestDeps = {
      ...deps(),
      writes: {
        ...port,
        writeNewFile: (path, bytes) => {
          writes.push(`${path.slice(device.fixture.root.length)} ${bytes.length}`);
          return port.writeNewFile(path, bytes);
        },
      },
    };
    device.keepScratch = true;

    const results = await runStoredFileWriteSelfTest(recording);

    expect(writes).toContain(`/new.bin 1000`);
    expect(writes).toContain(`/large.bin ${LARGE_SIZE}`);
    expect(Array.from(await device.readFile(device.fixture.largeFile)).slice(0, 3)).toEqual([
      0, 1, 2,
    ]);
    expect(resultOf(results, 'cleanup')).toEqual({
      check: 'cleanup',
      passed: false,
      detail: 'scratch-left',
    });
  });

  it('fails every refusal and leaves the bytes changed when the native side writes through', async () => {
    device.writeThroughExisting = true;

    const results = await runStoredFileWriteSelfTest(deps());

    expect(failures(results)).toEqual({
      'write-refuses-file': 'no-error',
      'write-refuses-file-link': 'no-error',
      'write-refuses-folder-link': 'no-error',
      'write-refuses-dangling-link': 'no-error',
      // The fake replaced the linked folder with a file, which a later check finds.
      'create-directory-refuses-existing': 'threw:FileStatFailedError:list:ENOTDIR',
      'native-error-without-path': 'no-error',
      // The copy checks run on the same entries and find what the writes left there.
      'copy-new-file': 'threw:FileStatFailedError:copyNewFile:SizeMismatch',
      'copy-refuses-file': 'got:file:1000',
      'copy-refuses-file-link': 'got:file:1000',
      'copy-refuses-folder-link': 'threw:FileStatFailedError:list:ENOTDIR',
      'copy-refuses-dangling-link': 'got:file:1000',
    });
  });

  it('fails the refusals on another diagnostic than EEXIST', async () => {
    device.refusalDiagnostic = 'EISDIR';

    const results = await runStoredFileWriteSelfTest(deps());

    expect(failures(results)).toEqual({
      'write-refuses-file': 'diagnostic:EISDIR',
      'write-refuses-folder': 'diagnostic:EISDIR',
      'write-refuses-file-link': 'diagnostic:EISDIR',
      'write-refuses-folder-link': 'diagnostic:EISDIR',
      'write-refuses-dangling-link': 'diagnostic:EISDIR',
      'create-directory-refuses-existing': 'diagnostic:EISDIR',
      'copy-refuses-file': 'diagnostic:EISDIR',
      'copy-refuses-folder': 'diagnostic:EISDIR',
      'copy-refuses-file-link': 'diagnostic:EISDIR',
      'copy-refuses-folder-link': 'diagnostic:EISDIR',
      'copy-refuses-dangling-link': 'diagnostic:EISDIR',
    });
  });

  it('fails every refusal of a copy that goes through an existing entry', async () => {
    device.copyThroughExisting = true;

    const results = await runStoredFileWriteSelfTest(deps());

    expect(failures(results)).toMatchObject({
      'native-error-without-path': 'no-error',
      'copy-refuses-file': 'no-error',
      'copy-refuses-file-link': 'no-error',
      'copy-refuses-folder-link': 'no-error',
      'copy-refuses-dangling-link': 'no-error',
    });
  });

  it('fails when a refused copy still changed the entry or the target of its link', async () => {
    const real = loadStoredFileWrites();
    const leaky: WriteSelfTestDeps = {
      ...deps(),
      writes: {
        ...real,
        copyNewFile: async (source, destination, size) => {
          if (destination === device.fixture.danglingLink) {
            await real.copyNewFile(source, device.fixture.danglingTarget, size);
          }
          return real.copyNewFile(source, destination, size);
        },
      },
    };

    const results = await runStoredFileWriteSelfTest(leaky);

    expect(failures(results)).toEqual({
      'copy-refuses-dangling-link': `got:file:${LARGE_SOURCE_BYTES.length}`,
    });
  });

  it('fails when a copy reads through a link at the source', async () => {
    device.copyFromLink = true;

    const results = await runStoredFileWriteSelfTest(deps());

    expect(failures(results)).toMatchObject({ 'copy-refuses-source-link': 'no-error' });
  });

  it('fails when a copy takes a source of another size', async () => {
    device.copyAnySize = true;

    const results = await runStoredFileWriteSelfTest(deps());

    expect(failures(results)).toMatchObject({ 'copy-refuses-wrong-size': 'no-error' });
    expect(resultOf(results, 'copy-refuses-long-source')?.passed).toBe(false);
  });

  it('fails when a copy creates its destination before it refuses the source', async () => {
    device.copyCreatesFirst = true;

    const results = await runStoredFileWriteSelfTest(deps());

    expect(failures(results)).toMatchObject({ 'copy-refuses-source-link': 'got:file:0' });
  });

  it('fails a copy with a changed byte beyond the first compared chunk', async () => {
    const wrong: WriteSelfTestDeps = {
      ...deps(),
      openForReading: (path) => {
        const handle = device.openForReading(path);
        if (path !== device.fixture.largeCopy) return handle;
        let read = 0;
        return {
          close: () => handle.close(),
          readBytes: async (length) => {
            const part = await handle.readBytes(length);
            read += part.length;
            if (read > 1024 * 1024 && part.length > 0) part[0] = (part[0] ?? 0) ^ 0xff;
            return part;
          },
        };
      },
    };

    const changed = await runStoredFileWriteSelfTest(wrong);

    expect(failures(changed)).toEqual({ 'copy-50mb-duration': 'bytes-differ' });
    expect(device.openHandles).toBe(0);
  });

  it('fails when createDirectory does not refuse an existing entry', async () => {
    device.createOverExisting = true;

    const results = await runStoredFileWriteSelfTest(deps());

    expect(failures(results)).toEqual({
      'create-directory-refuses-existing': 'no-error',
      'native-error-without-path': 'no-error',
    });
  });

  it('fails when a native error names the path, and keeps the path out of the report', async () => {
    device.pathInErrors = true;

    const results = await runStoredFileWriteSelfTest(deps());

    expect(failures(results)).toEqual({ 'native-error-without-path': 'path-in-error' });
    expect(formatWriteSelfTestReport('ios', results)).not.toContain('/');
  });

  it('fails when a native error has another code, and describes the port errors', async () => {
    device.foreignErrorCode = true;

    const results = await runStoredFileWriteSelfTest(deps());

    expect(failures(results)).toMatchObject({
      'write-refuses-file': 'diagnostic:none',
      'native-error-without-path': 'not-file-stat-error:Error',
    });
  });

  it('fails the new files when the written bytes differ', async () => {
    device.corruptWrites = true;

    const results = await runStoredFileWriteSelfTest(deps());

    expect(failures(results)).toEqual({
      'write-new-file': 'bytes-differ',
      'write-3mb-duration': 'bytes-differ',
      'copy-new-file': 'bytes-differ',
      'copy-50mb-duration': 'bytes-differ',
    });
  });

  it('fails the new files when a byte is missing', async () => {
    device.shortWrites = true;

    const results = await runStoredFileWriteSelfTest(deps());

    expect(failures(results)).toEqual({
      'write-new-file': 'got:file:999',
      'write-3mb-duration': `got:file:${LARGE_SIZE - 1}`,
      'copy-new-file': `got:file:${CASE_BYTES.length - 1}`,
      'copy-50mb-duration': `got:file:${LARGE_SOURCE_BYTES.length - 1}`,
    });
  });

  it('fails a check whose file cannot be read, naming only the error', async () => {
    device.readFails = true;

    const results = await runStoredFileWriteSelfTest(deps());

    expect(resultOf(results, 'write-new-file')).toEqual({
      check: 'write-new-file',
      passed: false,
      detail: 'threw:Error',
    });
    expect(resultOf(results, 'write-refuses-file')?.detail).toBe('threw:Error');
  });

  it('fails when a link target changed although the write was refused', async () => {
    const real = loadStoredFileWrites();
    const sneaky: WriteSelfTestDeps = {
      ...deps(),
      writes: {
        ...real,
        writeNewFile: async (path, bytes) => {
          if (path === device.fixture.fileLink) {
            // Change the target's bytes but not its size, then refuse: what a write through the
            // link and a late check would do.
            device.writeThroughExisting = true;
            await real.writeNewFile(path, CASE_BYTES.slice().reverse());
            device.writeThroughExisting = false;
          }
          return real.writeNewFile(path, bytes);
        },
      },
    };

    const results = await runStoredFileWriteSelfTest(sneaky);

    expect(failures(results)).toEqual({ 'write-refuses-file-link': 'target-changed' });
  });

  it('fails when a refused write leaves a file in the linked folder', async () => {
    const real = loadStoredFileWrites();
    const leaky: WriteSelfTestDeps = {
      ...deps(),
      writes: {
        ...real,
        writeNewFile: async (path, bytes) => {
          if (path === device.fixture.folderLink) {
            await real.writeNewFile(`${device.fixture.linkTargetFolder}/leak.bin`, bytes);
          }
          return real.writeNewFile(path, bytes);
        },
      },
    };

    const results = await runStoredFileWriteSelfTest(leaky);

    expect(failures(results)).toEqual({
      'write-refuses-folder-link': 'entries:1',
      'create-directory-refuses-existing': 'entries:1',
      'copy-refuses-folder-link': 'entries:1',
    });
  });

  it('fails when a file appears at the dangling link target', async () => {
    const real = loadStoredFileWrites();
    const leaky: WriteSelfTestDeps = {
      ...deps(),
      writes: {
        ...real,
        writeNewFile: async (path, bytes) => {
          if (path === device.fixture.danglingLink) {
            await real.writeNewFile(device.fixture.danglingTarget, bytes);
          }
          return real.writeNewFile(path, bytes);
        },
      },
    };

    const results = await runStoredFileWriteSelfTest(leaky);

    expect(failures(results)).toMatchObject({ 'write-refuses-dangling-link': 'got:file:1000' });
  });

  it('fails the new folder when createDirectory leaves no folder', async () => {
    const real = loadStoredFileWrites();
    const idle: WriteSelfTestDeps = {
      ...deps(),
      writes: { ...real, createDirectory: () => undefined },
    };

    const results = await runStoredFileWriteSelfTest(idle);

    expect(failures(results)).toEqual({
      'create-directory': 'got:null',
      'create-directory-refuses-existing': 'no-error',
    });
  });

  it('reports a path the port refuses by the error name only', async () => {
    device.fixtureResult = {
      value: { ...device.fixture, newFile: `${device.fixture.root}/../new.bin` },
    };

    const results = await runStoredFileWriteSelfTest(deps());

    expect(resultOf(results, 'write-new-file')?.detail).toBe('threw:FileStatPathRefusedError');
  });

  it('fails when the scratch folder is outside the cache, or a case outside the scratch', async () => {
    device.fixtureResult = { value: { ...device.fixture, root: '/elsewhere/scratch' } };
    const outsideCache = await runStoredFileWriteSelfTest(deps());

    useDevice('android');
    device.fixtureResult = { value: { ...device.fixture, newFolder: '/data/user/0/other' } };
    const outsideScratch = await runStoredFileWriteSelfTest(deps());

    expect(resultOf(outsideCache, 'scratch-in-cache')?.detail).toBe('scratch-outside-cache');
    expect(resultOf(outsideScratch, 'scratch-in-cache')?.detail).toBe('case-outside-scratch');
  });

  it.each([
    ['no object', null],
    ['a relative path', { root: 'cache/scratch' }],
    ['a missing size', 'size'],
  ])('reports setup and still cleans up when the fixture is %s', async (_name, value) => {
    device.fixtureResult = {
      value: value === 'size' ? { ...device.fixture, fileSize: '7' } : value,
    };

    const results = await runStoredFileWriteSelfTest(deps());

    expect(results).toEqual([
      { check: 'setup', passed: false, detail: 'threw:InvalidWriteSelfTestFixtureError' },
      { check: 'cleanup', passed: true, detail: 'ok' },
    ]);
  });

  it('reports setup with the diagnostic when creating the cases throws', async () => {
    const error = new Error('file stat failed [diagnostic: EACCES]') as Error & { code: string };
    error.code = 'ERR_FILE_STAT';
    device.createError = { thrown: error };

    const results = await runStoredFileWriteSelfTest(deps());

    expect(results).toEqual([
      { check: 'setup', passed: false, detail: 'threw:Error:EACCES' },
      { check: 'cleanup', passed: true, detail: 'ok' },
    ]);
    expect(device.calls).toEqual(['create', 'remove']);
  });

  it.each([
    ['an Error with a printable name', new RangeError('at /x'), 'threw:RangeError'],
    ['a value that is no Error', 'at /x', 'threw:string'],
    [
      'an Error whose name is no identifier',
      Object.assign(new Error(), { name: 'a/b c' }),
      'threw:Unnamed',
    ],
  ])('fails cleanup when removing throws %s', async (_name, thrown, detail) => {
    device.removeError = { thrown };

    const results = await runStoredFileWriteSelfTest(deps());

    expect(resultOf(results, 'cleanup')).toEqual({ check: 'cleanup', passed: false, detail });
  });
});

describe('formatWriteSelfTestReport', () => {
  it('sums up the results and lists one line per check', () => {
    const report = formatWriteSelfTestReport('android', [
      { check: 'write-new-file', passed: true, detail: 'ok' },
      { check: 'write-3mb-duration', passed: false, detail: 'bytes-differ' },
    ]);

    expect(report).toBe(
      [
        'stored-file-stat write self-test (android): 1 of 2 passed',
        'PASS write-new-file (ok)',
        'FAIL write-3mb-duration (bytes-differ)',
      ].join('\n'),
    );
  });
});

describe('patternBytes', () => {
  it('gives bytes that are not all alike', () => {
    expect(Array.from(patternBytes(3))).toEqual([0, 1, 2]);
    expect(patternBytes(252)[251]).toBe(0);
    expect(patternBytes(0)).toHaveLength(0);
    expect(CASE_BYTES).toHaveLength(7);
  });
});
