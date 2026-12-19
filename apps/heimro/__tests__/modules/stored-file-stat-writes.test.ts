import { beforeEach, describe, expect, it, jest } from '@jest/globals';

import {
  FileStatBytesRefusedError,
  FileStatFailedError,
  FileStatPathRefusedError,
  FileStatUnavailableError,
  loadStoredFileWrites,
} from '../../modules/stored-file-stat';

/** What the fake native module records and returns. */
interface FakeNative {
  readonly calls: string[];
  /** The `bytes` each `writeNewFile` call received, in order. */
  readonly writtenBytes: unknown[];
  /** If set, `requireNativeModule` throws it instead of returning the module. */
  loadError: Error | null;
  /** If false, the module lacks the two writing functions (a build from before ADR-0040). */
  hasWrites: boolean;
  /** If set, `requireNativeModule` returns its `value` instead of the module. */
  moduleOverride: { readonly value: unknown } | null;
  createDirectoryResult: unknown;
  /** What `writeNewFile` resolves with. */
  writeNewFileResult: unknown;
  /** If set, every native function throws (or, for `writeNewFile`, rejects with) its `thrown`. */
  callError: { readonly thrown: unknown } | null;
  /** If true, `writeNewFile` throws synchronously instead of returning a rejected promise. */
  throwSynchronously: boolean;
}

// No native module in Jest: `expo` is replaced by a fake whose `requireNativeModule` hands out a
// recording stand-in for `StoredFileStat`.
jest.mock('expo', () => {
  const fake: FakeNative = {
    calls: [],
    writtenBytes: [],
    loadError: null,
    hasWrites: true,
    moduleOverride: null,
    createDirectoryResult: undefined,
    writeNewFileResult: undefined,
    callError: null,
    throwSynchronously: false,
  };
  const writes = {
    createDirectory(path: string): unknown {
      fake.calls.push(`createDirectory ${path}`);
      if (fake.callError !== null) throw fake.callError.thrown;
      return fake.createDirectoryResult;
    },
    writeNewFile(path: string, bytes: unknown): unknown {
      fake.calls.push(`writeNewFile ${path}`);
      fake.writtenBytes.push(bytes);
      if (fake.callError !== null) {
        if (fake.throwSynchronously) throw fake.callError.thrown;
        return Promise.reject(fake.callError.thrown);
      }
      return Promise.resolve(fake.writeNewFileResult);
    },
  };
  const readOnly = { lstat: () => null, realpath: () => '/', list: () => [], unlink: () => null };
  return {
    __fake: fake,
    requireNativeModule(name: string): unknown {
      fake.calls.push(`require ${name}`);
      if (fake.loadError !== null) throw fake.loadError;
      if (fake.moduleOverride !== null) return fake.moduleOverride.value;
      return fake.hasWrites ? { ...readOnly, ...writes } : readOnly;
    },
  };
});

const { __fake: fake } = jest.requireMock<{ __fake: FakeNative }>('expo');

const SECRET_PATH = '/var/mobile/Containers/Data/Application/ABC/Documents/data/files/secret.jpg';
const FOLDER = '/var/mobile/Containers/Data/Application/ABC/Documents/data/files/photo';
const FILE = `${FOLDER}/0190a3c4-5d6e-7f80-9a1b-2c3d4e5f6a7b.jpg`;

/** The paths ADR-0015 §1 refuses before any native call. */
const REFUSED_PATHS: readonly (readonly [string, string])[] = [
  ['a relative path', 'data/files/photo'],
  ['an empty path', ''],
  ['a path with NUL', '/data/files/pho\0to'],
  ['a trailing slash', '/data/files/photo/'],
  ['an empty segment', '/data//files'],
  ['a . segment', '/data/./files'],
  ['a .. segment', '/data/files/../home.db'],
];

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

/** The rejection of `promise`, failing the test if it resolved. */
async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error: unknown) {
    return error;
  }
  throw new Error('expected the promise to reject');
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
  fake.writtenBytes.length = 0;
  fake.loadError = null;
  fake.hasWrites = true;
  fake.moduleOverride = null;
  fake.createDirectoryResult = undefined;
  fake.writeNewFileResult = undefined;
  fake.callError = null;
  fake.throwSynchronously = false;
});

describe('loadStoredFileWrites', () => {
  it('loads the native module only when called, not when the file is imported', () => {
    jest.isolateModules(() => {
      const { __fake: isolatedFake } = jest.requireMock<{ __fake: FakeNative }>('expo');
      const wrapper = jest.requireActual<typeof import('../../modules/stored-file-stat')>(
        '../../modules/stored-file-stat',
      );

      expect(isolatedFake.calls).toEqual([]);

      wrapper.loadStoredFileWrites();

      expect(isolatedFake.calls).toEqual(['require StoredFileStat']);
    });
  });

  it('throws a fixed error without cause when the native module cannot be loaded', () => {
    fake.loadError = new Error(`Cannot find native module 'StoredFileStat' at ${SECRET_PATH}`);

    const error = thrownBy(() => loadStoredFileWrites());

    expect(error).toBeInstanceOf(FileStatUnavailableError);
    expectNothingNative(error);
  });

  it('throws the same error when the module has no writing functions (a build before ADR-0040)', () => {
    fake.hasWrites = false;

    const error = thrownBy(() => loadStoredFileWrites());

    expect(error).toBeInstanceOf(FileStatUnavailableError);
    expectNothingNative(error);
  });

  it.each([null, 'StoredFileStat', { createDirectory: () => undefined }])(
    'throws the same error when the module is %p',
    (value) => {
      fake.moduleOverride = { value };

      expect(() => loadStoredFileWrites()).toThrow(FileStatUnavailableError);
    },
  );
});

describe('createDirectory', () => {
  it('passes a valid path unchanged and returns nothing', () => {
    const writes = loadStoredFileWrites();

    expect(writes.createDirectory(FOLDER)).toBeUndefined();

    expect(fake.calls).toEqual(['require StoredFileStat', `createDirectory ${FOLDER}`]);
  });

  it('accepts null as the result, which Android gives for a Kotlin `Unit`', () => {
    fake.createDirectoryResult = null;

    expect(loadStoredFileWrites().createDirectory(FOLDER)).toBeUndefined();
  });

  it.each(REFUSED_PATHS)('refuses %s with a throw before any native call', (_name, path) => {
    const writes = loadStoredFileWrites();
    fake.calls.length = 0;

    const error = thrownBy(() => writes.createDirectory(path));

    expect(error).toBeInstanceOf(FileStatPathRefusedError);
    expect(fake.calls).toEqual([]);
  });

  it('turns a native error that names the path into the fixed error with its diagnostic', () => {
    fake.callError = {
      thrown: nativeError(`mkdir ${SECRET_PATH} denied [diagnostic: EEXIST]`),
    };

    const error = thrownBy(() => loadStoredFileWrites().createDirectory(FOLDER));

    expect(error).toBeInstanceOf(FileStatFailedError);
    expect(error).toMatchObject({
      code: 'fileStatFailed',
      operation: 'createDirectory',
      diagnostic: 'EEXIST',
      message: 'file stat createDirectory failed',
    });
    expectNothingNative(error);
  });

  it('keeps no diagnostic of an error with another code', () => {
    fake.callError = { thrown: nativeError(`${SECRET_PATH} denied [diagnostic: EEXIST]`, 'ERR_X') };

    const error = thrownBy(() => loadStoredFileWrites().createDirectory(FOLDER));

    expect(error).toMatchObject({ operation: 'createDirectory', diagnostic: null });
    expectNothingNative(error);
  });

  it.each([0, false, '', 'done', {}, []])('refuses the result %p as the fixed error', (result) => {
    fake.createDirectoryResult = result;

    const error = thrownBy(() => loadStoredFileWrites().createDirectory(FOLDER));

    expect(error).toBeInstanceOf(FileStatFailedError);
    expect(error).toMatchObject({ operation: 'createDirectory', diagnostic: null });
  });
});

describe('writeNewFile', () => {
  it('passes a valid path and the same Uint8Array unchanged and resolves to nothing', async () => {
    const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);

    await expect(loadStoredFileWrites().writeNewFile(FILE, bytes)).resolves.toBeUndefined();

    expect(fake.calls).toEqual(['require StoredFileStat', `writeNewFile ${FILE}`]);
    expect(fake.writtenBytes).toHaveLength(1);
    expect(fake.writtenBytes[0]).toBe(bytes);
    expect(Array.from(bytes)).toEqual([0xff, 0xd8, 0xff, 0xd9]);
  });

  it('passes zero bytes through', async () => {
    const bytes = new Uint8Array(0);

    await expect(loadStoredFileWrites().writeNewFile(FILE, bytes)).resolves.toBeUndefined();

    expect(fake.writtenBytes[0]).toBe(bytes);
  });

  it('accepts null as the result, which Android gives for a Kotlin `Unit`', async () => {
    fake.writeNewFileResult = null;

    await expect(
      loadStoredFileWrites().writeNewFile(FILE, new Uint8Array([1])),
    ).resolves.toBeUndefined();
  });

  it.each(REFUSED_PATHS)(
    'refuses %s as a rejected promise before any native call',
    async (_name, path) => {
      const writes = loadStoredFileWrites();
      fake.calls.length = 0;

      let promise: Promise<void> | undefined;
      expect(() => {
        promise = writes.writeNewFile(path, new Uint8Array([1]));
      }).not.toThrow();

      expect(await rejectionOf(promise as Promise<void>)).toBeInstanceOf(FileStatPathRefusedError);
      expect(fake.calls).toEqual([]);
    },
  );

  it.each([
    ['an ArrayBuffer', new ArrayBuffer(2)],
    ['an Int8Array', new Int8Array(2)],
    ['a Uint8ClampedArray', new Uint8ClampedArray(2)],
    ['a plain array', [1, 2]],
    ['a string', 'bytes'],
    ['null', null],
    ['undefined', undefined],
  ])('refuses %s as bytes as a rejected promise before any native call', async (_name, bytes) => {
    const writes = loadStoredFileWrites();
    fake.calls.length = 0;

    let promise: Promise<void> | undefined;
    expect(() => {
      promise = writes.writeNewFile(FILE, bytes as unknown as Uint8Array);
    }).not.toThrow();

    const error = await rejectionOf(promise as Promise<void>);
    expect(error).toBeInstanceOf(FileStatBytesRefusedError);
    expect(error).toMatchObject({ code: 'fileStatBytesRefused' });
    expectNothingNative(error);
    expect(fake.calls).toEqual([]);
  });

  it('turns a native rejection that names the path into the fixed error with its diagnostic', async () => {
    fake.callError = {
      thrown: nativeError(`open ${SECRET_PATH} denied [diagnostic: EEXIST]`),
    };

    const error = await rejectionOf(loadStoredFileWrites().writeNewFile(FILE, new Uint8Array([1])));

    expect(error).toBeInstanceOf(FileStatFailedError);
    expect(error).toMatchObject({
      code: 'fileStatFailed',
      operation: 'writeNewFile',
      diagnostic: 'EEXIST',
      message: 'file stat writeNewFile failed',
    });
    expectNothingNative(error);
  });

  it('turns a synchronous native throw into a rejection with the fixed error', async () => {
    fake.callError = { thrown: nativeError(`${SECRET_PATH} denied [diagnostic: ENOSPC]`) };
    fake.throwSynchronously = true;

    let promise: Promise<void> | undefined;
    expect(() => {
      promise = loadStoredFileWrites().writeNewFile(FILE, new Uint8Array([1]));
    }).not.toThrow();

    const error = await rejectionOf(promise as Promise<void>);
    expect(error).toMatchObject({ operation: 'writeNewFile', diagnostic: 'ENOSPC' });
    expectNothingNative(error);
  });

  it.each([
    ['no Error at all', `${SECRET_PATH} denied`],
    ['null', null],
    ['a marker holding a path', nativeError(`denied [diagnostic: /data/files]`)],
  ])('keeps no diagnostic of a rejection that is %s', async (_name, thrown) => {
    fake.callError = { thrown };

    const error = await rejectionOf(loadStoredFileWrites().writeNewFile(FILE, new Uint8Array([1])));

    expect(error).toMatchObject({ operation: 'writeNewFile', diagnostic: null });
    expectNothingNative(error);
  });

  it.each([0, false, '', 'done', {}, [], 4])(
    'refuses the result %p as the fixed error',
    async (result) => {
      fake.writeNewFileResult = result;

      const error = await rejectionOf(
        loadStoredFileWrites().writeNewFile(FILE, new Uint8Array([1])),
      );

      expect(error).toBeInstanceOf(FileStatFailedError);
      expect(error).toMatchObject({ operation: 'writeNewFile', diagnostic: null });
    },
  );
});
