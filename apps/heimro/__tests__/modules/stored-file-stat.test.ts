import { beforeEach, describe, expect, it, jest } from '@jest/globals';

import {
  FileStatFailedError,
  FileStatPathRefusedError,
  FileStatUnavailableError,
  loadStoredFileStat,
} from '../../modules/stored-file-stat';

/** What the fake native module records and returns. */
interface FakeNative {
  readonly calls: string[];
  /** If set, `requireNativeModule` throws it instead of returning the module. */
  loadError: Error | null;
  lstatResult: unknown;
  realpathResult: unknown;
  /** If set, both native functions throw its `thrown`, which may be any value, null included. */
  callError: { readonly thrown: unknown } | null;
}

// No native module in Jest: `expo` is replaced by a fake whose `requireNativeModule` hands out a
// recording stand-in for `StoredFileStat`.
jest.mock('expo', () => {
  const fake: FakeNative = {
    calls: [],
    loadError: null,
    lstatResult: null,
    realpathResult: '/',
    callError: null,
  };
  const native = {
    lstat(path: string): unknown {
      fake.calls.push(`lstat ${path}`);
      if (fake.callError !== null) throw fake.callError.thrown;
      return fake.lstatResult;
    },
    realpath(path: string): unknown {
      fake.calls.push(`realpath ${path}`);
      if (fake.callError !== null) throw fake.callError.thrown;
      return fake.realpathResult;
    },
  };
  return {
    __fake: fake,
    requireNativeModule(name: string): unknown {
      fake.calls.push(`require ${name}`);
      if (fake.loadError !== null) throw fake.loadError;
      return native;
    },
  };
});

const { __fake: fake } = jest.requireMock<{ __fake: FakeNative }>('expo');

const SECRET_PATH = '/var/mobile/Containers/Data/Application/ABC/Documents/data/files/secret.jpg';

/** A native error as Expo hands it to JS: code, message and a stack that name the path. */
function nativeError(message: string, code = 'ERR_FILE_STAT'): Error {
  const error = new Error(message) as Error & { code: string };
  error.code = code;
  error.stack = `Error: ${message}\n    at ${SECRET_PATH}`;
  return error;
}

/** Runs `action` and returns what it threw, failing the test if it did not throw. */
function thrownBy(action: () => unknown): unknown {
  try {
    action();
  } catch (error: unknown) {
    return error;
  }
  throw new Error('expected the call to throw');
}

/** Asserts that `error` carries nothing of the native error and no path. */
function expectNothingNative(error: unknown): void {
  expect(error).toBeInstanceOf(Error);
  const ownError = error as Error;
  expect(ownError.cause).toBeUndefined();
  expect(ownError.message).not.toContain('/');
  expect(ownError.stack ?? '').not.toContain(SECRET_PATH);
  expect(ownError.stack ?? '').not.toContain('denied');
  expect(JSON.stringify(Object.entries(ownError))).not.toContain('/');
}

beforeEach(() => {
  fake.calls.length = 0;
  fake.loadError = null;
  fake.lstatResult = null;
  fake.realpathResult = '/';
  fake.callError = null;
});

describe('loadStoredFileStat', () => {
  it('loads the native module only when called, not when the file is imported', () => {
    // The import at the top ran before `beforeEach` cleared the calls. A fresh module registry
    // evaluates the wrapper again here, so a native call at import would show up in the fake.
    jest.isolateModules(() => {
      const { __fake: isolatedFake } = jest.requireMock<{ __fake: FakeNative }>('expo');
      const wrapper = jest.requireActual<typeof import('../../modules/stored-file-stat')>(
        '../../modules/stored-file-stat',
      );

      expect(isolatedFake.calls).toEqual([]);

      wrapper.loadStoredFileStat();

      expect(isolatedFake.calls).toEqual(['require StoredFileStat']);
    });
  });

  it('throws a fixed error without cause when the native module cannot be loaded', () => {
    fake.loadError = new Error(`Cannot find native module 'StoredFileStat' at ${SECRET_PATH}`);

    const error = thrownBy(() => loadStoredFileStat());

    expect(error).toBeInstanceOf(FileStatUnavailableError);
    expect(error).toMatchObject({
      code: 'fileStatUnavailable',
      message: 'the native file stat module is not available',
    });
    expectNothingNative(error);
  });
});

describe('lstat', () => {
  it.each([
    ['/', '/'],
    ['a plain path', SECRET_PATH],
    ['a name with dots that is no . or .. segment', '/data/files/.hidden/..x/a.b.jpg'],
    ['a name with spaces and umlauts', '/data/files/Küche Ost/foto 1.jpg'],
  ])('passes %s unchanged to the native call', (_name, path) => {
    const fileStat = loadStoredFileStat();

    fileStat.lstat(path);

    expect(fake.calls).toEqual(['require StoredFileStat', `lstat ${path}`]);
  });

  it('returns null when the native code reports no entry', () => {
    fake.lstatResult = null;

    expect(loadStoredFileStat().lstat(SECRET_PATH)).toBeNull();
  });

  it('returns a file with its size', () => {
    fake.lstatResult = { type: 'file', size: 4096 };

    expect(loadStoredFileStat().lstat(SECRET_PATH)).toEqual({ type: 'file', size: 4096 });
  });

  it.each(['directory', 'symlink', 'other'] as const)('returns a %s without a size', (type) => {
    fake.lstatResult = { type, size: 96 };

    expect(loadStoredFileStat().lstat(SECRET_PATH)).toEqual({ type });
  });

  it.each([
    ['undefined', undefined],
    ['a string', 'file'],
    ['an object without type', { size: 1 }],
    ['an unknown type', { type: 'socket' }],
    ['a file without size', { type: 'file' }],
    ['a file with a string size', { type: 'file', size: '1' }],
  ])('throws when the native result is %s', (_name, result) => {
    fake.lstatResult = result;

    const error = thrownBy(() => loadStoredFileStat().lstat(SECRET_PATH));

    expect(error).toBeInstanceOf(FileStatFailedError);
    expect(error).toMatchObject({ operation: 'lstat', diagnostic: null });
  });
});

describe('realpath', () => {
  it.each([
    ['/', '/'],
    ['a name with dots that is no . or .. segment', '/data/files/.hidden/..x/a.b.jpg'],
    ['a name with spaces and umlauts', '/data/files/Küche Ost/foto 1.jpg'],
  ])('passes %s unchanged to the native call', (_name, path) => {
    loadStoredFileStat().realpath(path);

    expect(fake.calls).toEqual(['require StoredFileStat', `realpath ${path}`]);
  });

  it('passes a valid path unchanged and returns the canonical path', () => {
    fake.realpathResult = '/private/var/mobile/data/files';

    const canonical = loadStoredFileStat().realpath('/var/mobile/data/files');

    expect(canonical).toBe('/private/var/mobile/data/files');
    expect(fake.calls).toEqual(['require StoredFileStat', 'realpath /var/mobile/data/files']);
  });

  it.each([
    ['not a string', 42],
    ['null', null],
    ['a relative path', 'data/files'],
  ])('throws when the native result is %s', (_name, result) => {
    fake.realpathResult = result;

    const error = thrownBy(() => loadStoredFileStat().realpath(SECRET_PATH));

    expect(error).toBeInstanceOf(FileStatFailedError);
    expect(error).toMatchObject({ operation: 'realpath', diagnostic: null });
  });
});

describe.each(['lstat', 'realpath'] as const)('%s refuses a path before any native call', (op) => {
  it.each([
    ['an empty path', ''],
    ['a relative path', 'data/files/a.jpg'],
    ['a file:// URI', 'file:///data/files/a.jpg'],
    ['a NUL', '/data/files/a.jpg\0.png'],
    ['a trailing slash', '/data/files/'],
    ['a trailing double slash', '//'],
    ['an empty segment', '/data//files/a.jpg'],
    ['a . segment', '/data/./files/a.jpg'],
    ['a .. segment', '/data/files/../a.jpg'],
    ['a . as last segment', '/data/files/.'],
    ['a .. as last segment', '/data/files/..'],
  ])('%s', (_name, path) => {
    const fileStat = loadStoredFileStat();

    const error = thrownBy(() => fileStat[op](path));

    expect(error).toBeInstanceOf(FileStatPathRefusedError);
    expect(error).toMatchObject({
      code: 'fileStatPathRefused',
      message: 'file stat takes only an absolute path without NUL, trailing slash, empty, . or ..',
    });
    expect(fake.calls).toEqual(['require StoredFileStat']);
  });
});

describe.each(['lstat', 'realpath'] as const)('%s replaces a native error', (op) => {
  it('keeps only the diagnostic, never the native message, stack or the path', () => {
    fake.callError = {
      thrown: nativeError(
        `Calling the '${op}' function has failed\n→ Caused by: ${SECRET_PATH}: Permission denied [diagnostic: EACCES]`,
      ),
    };

    const error = thrownBy(() => loadStoredFileStat()[op](SECRET_PATH));

    expect(error).toBeInstanceOf(FileStatFailedError);
    expect(error).toMatchObject({
      code: 'fileStatFailed',
      message: `file stat ${op} failed`,
      operation: op,
      diagnostic: 'EACCES',
    });
    expectNothingNative(error);
  });

  it('takes an Android exception class name as diagnostic', () => {
    fake.callError = {
      thrown: nativeError('file stat failed [diagnostic: AccessDeniedException]'),
    };

    const error = thrownBy(() => loadStoredFileStat()[op](SECRET_PATH));

    expect(error).toMatchObject({ diagnostic: 'AccessDeniedException' });
  });

  it.each([
    ['another error code', nativeError('denied [diagnostic: EACCES]', 'ERR_UNEXPECTED')],
    ['no marker', nativeError(`${SECRET_PATH}: Permission denied`)],
    ['a marker that holds a path', nativeError(`[diagnostic: ${SECRET_PATH}]`)],
    ['a marker that holds a file name', nativeError('[diagnostic: secret.jpg]')],
    ['no message', { code: 'ERR_FILE_STAT' }],
    ['a message that is no string', { code: 'ERR_FILE_STAT', message: 42 }],
    ['no code', { message: '[diagnostic: EACCES]' }],
    ['a thrown string', `${SECRET_PATH}: Permission denied`],
    ['a thrown null', null],
  ])('keeps no diagnostic for %s', (_name, thrown) => {
    fake.callError = { thrown };

    const error = thrownBy(() => loadStoredFileStat()[op](SECRET_PATH));

    expect(error).toBeInstanceOf(FileStatFailedError);
    expect(error).toMatchObject({ operation: op, diagnostic: null });
    expectNothingNative(error);
  });
});
