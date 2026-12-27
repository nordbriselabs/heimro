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
  listResult: unknown;
  unlinkResult: unknown;
  removeEmptyDirectoryResult: unknown;
  /** If set, every native function throws its `thrown`, which may be any value, null included. */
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
    listResult: [],
    unlinkResult: undefined,
    removeEmptyDirectoryResult: undefined,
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
    list(path: string): unknown {
      fake.calls.push(`list ${path}`);
      if (fake.callError !== null) throw fake.callError.thrown;
      return fake.listResult;
    },
    unlink(path: string): unknown {
      fake.calls.push(`unlink ${path}`);
      if (fake.callError !== null) throw fake.callError.thrown;
      return fake.unlinkResult;
    },
    removeEmptyDirectory(path: string): unknown {
      fake.calls.push(`removeEmptyDirectory ${path}`);
      if (fake.callError !== null) throw fake.callError.thrown;
      return fake.removeEmptyDirectoryResult;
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
  fake.listResult = [];
  fake.unlinkResult = undefined;
  fake.removeEmptyDirectoryResult = undefined;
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

  it('returns a file with its size and modification time', () => {
    fake.lstatResult = { type: 'file', size: 4096, mtimeMs: 1_765_500_000_123 };

    expect(loadStoredFileStat().lstat(SECRET_PATH)).toEqual({
      type: 'file',
      size: 4096,
      mtimeMs: 1_765_500_000_123,
    });
  });

  it('keeps a modification time before 1970', () => {
    fake.lstatResult = { type: 'file', size: 1, mtimeMs: -1 };

    expect(loadStoredFileStat().lstat(SECRET_PATH)).toEqual({ type: 'file', size: 1, mtimeMs: -1 });
  });

  it('returns a file without modification time when the native code sends none', () => {
    // A native build from before ADR-0026 point 5: the backup's `lstat` keeps working.
    fake.lstatResult = { type: 'file', size: 4096, mtimeMs: undefined };

    const entry = loadStoredFileStat().lstat(SECRET_PATH);

    expect(entry).toEqual({ type: 'file', size: 4096 });
    expect(entry).not.toHaveProperty('mtimeMs');
  });

  it.each([
    ['above', 2 ** 53],
    ['below', -(2 ** 53)],
  ])(
    'leaves out a whole modification time %s the safe integers, without throwing',
    (_name, mtimeMs) => {
      fake.lstatResult = { type: 'file', size: 1, mtimeMs };

      const entry = loadStoredFileStat().lstat(SECRET_PATH);

      expect(entry).toEqual({ type: 'file', size: 1 });
      expect(entry).not.toHaveProperty('mtimeMs');
    },
  );

  it('keeps the largest safe modification time', () => {
    fake.lstatResult = { type: 'file', size: 1, mtimeMs: Number.MAX_SAFE_INTEGER };

    expect(loadStoredFileStat().lstat(SECRET_PATH)).toEqual({
      type: 'file',
      size: 1,
      mtimeMs: Number.MAX_SAFE_INTEGER,
    });
  });

  it.each(['directory', 'symlink', 'other'] as const)(
    'returns a %s without a size or modification time',
    (type) => {
      fake.lstatResult = { type, size: 96, mtimeMs: 1_765_500_000_123 };

      expect(loadStoredFileStat().lstat(SECRET_PATH)).toEqual({ type });
    },
  );

  it.each([
    ['undefined', undefined],
    ['a string', 'file'],
    ['an object without type', { size: 1 }],
    ['an unknown type', { type: 'socket' }],
    ['a file without size', { type: 'file' }],
    ['a file with a string size', { type: 'file', size: '1' }],
    ['a file with a string modification time', { type: 'file', size: 1, mtimeMs: '1' }],
    ['a file with a null modification time', { type: 'file', size: 1, mtimeMs: null }],
    ['a file with a fractional modification time', { type: 'file', size: 1, mtimeMs: 1.5 }],
    ['a file with a NaN modification time', { type: 'file', size: 1, mtimeMs: Number.NaN }],
    ['a file with an infinite modification time', { type: 'file', size: 1, mtimeMs: Infinity }],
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

describe('list', () => {
  it('passes the path unchanged and returns every entry with its type', () => {
    fake.listResult = [
      { name: 'a.jpg', type: 'file' },
      { name: 'photos', type: 'directory' },
      { name: 'link', type: 'symlink' },
      { name: 'socket', type: 'other' },
      { name: '.hidden', type: 'file' },
      { name: '..x', type: 'file' },
      { name: 'Küche Ost.jpg', type: 'file' },
    ];

    const entries = loadStoredFileStat().list('/data/files');

    expect(entries).toEqual([
      { name: 'a.jpg', type: 'file' },
      { name: 'photos', type: 'directory' },
      { name: 'link', type: 'symlink' },
      { name: 'socket', type: 'other' },
      { name: '.hidden', type: 'file' },
      { name: '..x', type: 'file' },
      { name: 'Küche Ost.jpg', type: 'file' },
    ]);
    expect(fake.calls).toEqual(['require StoredFileStat', 'list /data/files']);
  });

  it('returns no entries for an empty folder', () => {
    fake.listResult = [];

    expect(loadStoredFileStat().list('/')).toEqual([]);
  });

  it('keeps only the name and type of an entry', () => {
    fake.listResult = [{ name: 'a.jpg', type: 'file', size: 3, path: SECRET_PATH }];

    expect(loadStoredFileStat().list('/data/files')).toEqual([{ name: 'a.jpg', type: 'file' }]);
  });

  it.each([
    ['not an array', { name: 'a.jpg', type: 'file' }],
    ['null', null],
    ['an entry that is null', [null]],
    ['an entry that is a string', ['a.jpg']],
    ['an entry without name', [{ type: 'file' }]],
    ['an entry without type', [{ name: 'a.jpg' }]],
    ['a name that is no string', [{ name: 1, type: 'file' }]],
    ['an empty name', [{ name: '', type: 'file' }]],
    ['the name .', [{ name: '.', type: 'directory' }]],
    ['the name ..', [{ name: '..', type: 'directory' }]],
    ['a name with a slash', [{ name: '../secret.jpg', type: 'file' }]],
    ['a name with a NUL', [{ name: 'a\0.jpg', type: 'file' }]],
    ['a name Android decoded from invalid UTF-8', [{ name: 'a\uFFFD.jpg', type: 'file' }]],
    ['an unknown type', [{ name: 'a.jpg', type: 'socket' }]],
    ['a type that is no string', [{ name: 'a.jpg', type: 1 }]],
    [
      'one bad entry among good ones',
      [
        { name: 'a.jpg', type: 'file' },
        { name: '', type: 'file' },
      ],
    ],
  ])('throws when the native result is %s', (_name, result) => {
    fake.listResult = result;

    const error = thrownBy(() => loadStoredFileStat().list('/data/files'));

    expect(error).toBeInstanceOf(FileStatFailedError);
    expect(error).toMatchObject({ operation: 'list', diagnostic: null });
    expectNothingNative(error);
  });
});

describe('unlink', () => {
  it('passes the path unchanged to the native call and returns nothing', () => {
    const result: unknown = loadStoredFileStat().unlink(SECRET_PATH);

    expect(result).toBeUndefined();
    expect(fake.calls).toEqual(['require StoredFileStat', `unlink ${SECRET_PATH}`]);
  });

  it('ignores whatever the native call returns', () => {
    fake.unlinkResult = null;

    expect(() => loadStoredFileStat().unlink(SECRET_PATH)).not.toThrow();
  });

  it('throws when the native code refuses a folder, with the errno name only', () => {
    fake.callError = {
      thrown: nativeError(`unlink ${SECRET_PATH} failed [diagnostic: EISDIR]`),
    };

    const error = thrownBy(() => loadStoredFileStat().unlink('/data/files/photos'));

    expect(error).toBeInstanceOf(FileStatFailedError);
    expect(error).toMatchObject({ operation: 'unlink', diagnostic: 'EISDIR' });
    expectNothingNative(error);
  });
});

describe('removeEmptyDirectory', () => {
  it.each([undefined, null])('passes the path unchanged and returns nothing for %s', (native) => {
    fake.removeEmptyDirectoryResult = native;

    const result: unknown = loadStoredFileStat().removeEmptyDirectory('/data/backup work');

    expect(result).toBeUndefined();
    expect(fake.calls).toEqual([
      'require StoredFileStat',
      'removeEmptyDirectory /data/backup work',
    ]);
  });

  it('throws when the native code refuses a folder with entries, with the errno name only', () => {
    fake.callError = {
      thrown: nativeError(`rmdir ${SECRET_PATH} failed [diagnostic: ENOTEMPTY]`),
    };

    const error = thrownBy(() => loadStoredFileStat().removeEmptyDirectory('/data/backup-work'));

    expect(error).toBeInstanceOf(FileStatFailedError);
    expect(error).toMatchObject({ operation: 'removeEmptyDirectory', diagnostic: 'ENOTEMPTY' });
    expectNothingNative(error);
  });
});

const OPERATIONS = ['lstat', 'realpath', 'list', 'unlink', 'removeEmptyDirectory'] as const;

describe.each(OPERATIONS)('%s refuses a path before any native call', (op) => {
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

describe.each(OPERATIONS)('%s replaces a native error', (op) => {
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
