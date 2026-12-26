import { beforeEach, describe, expect, it, jest } from '@jest/globals';

import {
  FileStatFailedError,
  FileStatUnavailableError,
  loadStoredFileSync,
} from '../../modules/stored-file-stat';
import { stripAndVerifyJpeg, type VerifiedJpeg } from '../../domain/photos/verified-jpeg';
import { createFileSaveGuard } from '../../services/files/file-save-guard';
import { writeStoredPhoto } from '../../services/files/stored-files';
import { createFakeFileStat } from '../../test-support/fake-file-stat';
import { createFakeStoredFileWrites } from '../../test-support/fake-stored-file-writes';
import { syntheticJpeg } from '../../test-support/synthetic-jpeg';

/** What the fake native module records and answers. */
interface FakeNative {
  readonly calls: string[];
  /** If set, `requireNativeModule` throws it instead of returning the module. */
  loadError: Error | null;
  /** What loads: the module, a build without `syncToStorage`, or no object at all. */
  build: 'current' | 'without-sync' | 'no-object';
  /** How `syncToStorage` answers. */
  answer:
    { readonly resolves: unknown } | { readonly rejects: unknown } | { readonly throws: unknown };
}

// No native module in Jest: `expo` is replaced by a fake whose `requireNativeModule` hands out a
// recording stand-in for `StoredFileStat` with an asynchronous `syncToStorage`.
jest.mock('expo', () => {
  const fake: FakeNative = {
    calls: [],
    loadError: null,
    build: 'current',
    answer: { resolves: undefined },
  };
  const syncToStorage = (
    filePath: string,
    topDirectory: string,
    expectedSize: number,
  ): Promise<unknown> => {
    fake.calls.push(`syncToStorage ${filePath} ${topDirectory} ${expectedSize}`);
    const { answer } = fake;
    if ('throws' in answer) throw answer.throws;
    if ('rejects' in answer) return Promise.reject(answer.rejects);
    return Promise.resolve(answer.resolves);
  };
  return {
    __fake: fake,
    requireNativeModule(name: string): unknown {
      fake.calls.push(`require ${name}`);
      if (fake.loadError !== null) throw fake.loadError;
      if (fake.build === 'no-object') return null;
      const base = { lstat: () => null, realpath: () => '/', list: () => [], unlink: () => null };
      return fake.build === 'current' ? { ...base, syncToStorage } : base;
    },
  };
});

const { __fake: fake } = jest.requireMock<{ __fake: FakeNative }>('expo');

const TOP = '/var/mobile/Containers/Data/Application/ABC/Documents/data';
const SECRET_PATH = `${TOP}/files/photo/secret.jpg`;

/** A native error as Expo hands it to JS: code, message and a stack that name the path. */
function nativeError(message: string, code = 'ERR_FILE_STAT'): Error {
  const error = new Error(message) as Error & { code: string };
  error.code = code;
  error.stack = `Error: ${message}\n    at ${SECRET_PATH}`;
  return error;
}

/** Awaits `promise` and returns what it rejected with, failing the test if it resolved. */
async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error: unknown) {
    return error;
  }
  throw new Error('expected the promise to reject');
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

/** Asserts the fixed refusal of `syncToStorage` and that no native sync ran. */
function expectRefused(error: unknown): void {
  expect(error).toBeInstanceOf(FileStatFailedError);
  expect(error).toMatchObject({
    code: 'fileStatFailed',
    message: 'file stat syncToStorage failed',
    operation: 'syncToStorage',
    diagnostic: null,
  });
  expectNothingNative(error);
  expect(fake.calls).toEqual(['require StoredFileStat']);
}

beforeEach(() => {
  fake.calls.length = 0;
  fake.loadError = null;
  fake.build = 'current';
  fake.answer = { resolves: undefined };
});

describe('loadStoredFileSync', () => {
  it('loads the native module only when called, not when the file is imported', () => {
    jest.isolateModules(() => {
      const { __fake: isolatedFake } = jest.requireMock<{ __fake: FakeNative }>('expo');
      isolatedFake.calls.length = 0;
      const wrapper = jest.requireActual<typeof import('../../modules/stored-file-stat')>(
        '../../modules/stored-file-stat',
      );

      expect(isolatedFake.calls).toEqual([]);

      wrapper.loadStoredFileSync();

      expect(isolatedFake.calls).toEqual(['require StoredFileStat']);
    });
  });

  it('throws a fixed error without cause when the native module cannot be loaded', () => {
    fake.loadError = new Error(`Cannot find native module 'StoredFileStat' at ${SECRET_PATH}`);

    const error = thrownBy(() => loadStoredFileSync());

    expect(error).toBeInstanceOf(FileStatUnavailableError);
    expect(error).toMatchObject({
      code: 'fileStatUnavailable',
      message: 'the native file stat module is not available',
    });
    expectNothingNative(error);
  });

  it.each([
    ['a build whose module has no syncToStorage', 'without-sync'],
    ['a module that is no object', 'no-object'],
  ] as const)('throws the same error for %s', (_name, build) => {
    fake.build = build;

    const error = thrownBy(() => loadStoredFileSync());

    expect(error).toBeInstanceOf(FileStatUnavailableError);
    expectNothingNative(error);
  });
});

describe('syncToStorage passes a valid request through', () => {
  it.each([
    ['a file directly below the top folder', `${TOP}/a.jpg`, TOP, 0],
    ['a file deeper below it', SECRET_PATH, TOP, 3_145_728],
    ['names with dots, spaces and umlauts', `${TOP}/.x/..y/Küche Ost/a.b.jpg`, TOP, 1],
    ['the largest safe size', `${TOP}/a.jpg`, TOP, Number.MAX_SAFE_INTEGER],
  ])('%s, unchanged', async (_name, filePath, topDirectory, expectedSize) => {
    await expect(
      loadStoredFileSync().syncToStorage(filePath, topDirectory, expectedSize),
    ).resolves.toBeUndefined();

    expect(fake.calls).toEqual([
      'require StoredFileStat',
      `syncToStorage ${filePath} ${topDirectory} ${expectedSize}`,
    ]);
  });

  it('resolves for the null with which Android resolves a function without result', async () => {
    fake.answer = { resolves: null };

    await expect(loadStoredFileSync().syncToStorage(SECRET_PATH, TOP, 1)).resolves.toBeUndefined();
  });
});

const BAD_PATHS = [
  ['empty', ''],
  ['relative', 'data/files/a.jpg'],
  ['a file:// URI', 'file:///data/files/a.jpg'],
  ['with a NUL', `${TOP}/a.jpg\0.png`],
  ['with a trailing slash', `${TOP}/files/`],
  ['with an empty segment', `${TOP}//files/a.jpg`],
  ['with a . segment', `${TOP}/./files/a.jpg`],
  ['with a .. segment', `${TOP}/files/../a.jpg`],
  ['with a .. last segment', `${TOP}/files/..`],
] as const;

describe('syncToStorage refuses before any native call, as a rejection', () => {
  it.each(BAD_PATHS)('a filePath that is %s', async (_name, filePath) => {
    const sync = loadStoredFileSync();

    expectRefused(await rejectionOf(sync.syncToStorage(filePath, TOP, 1)));
  });

  it.each([
    ['empty', ''],
    ['relative', 'data'],
    ['with a NUL', '/a/da\0ta'],
    ['with a trailing slash', '/a/data/'],
    ['with an empty segment', '/a//data'],
    ['with a . segment', '/a/./data'],
    ['with a .. segment', '/a/b/../data'],
  ])('a topDirectory that is %s', async (_name, topDirectory) => {
    const sync = loadStoredFileSync();

    expectRefused(await rejectionOf(sync.syncToStorage('/a/data/files/x.jpg', topDirectory, 1)));
  });

  it.each([
    ['a sibling with the top folder as bare prefix', '/a/data-old/x', '/a/data'],
    ['the top folder itself', '/a/data', '/a/data'],
    ['a file in another folder', '/b/data/x', '/a/data'],
    ['a file above the top folder', '/a/x', '/a/data'],
    ['the root as top folder', '/a/x', '/'],
  ])('a filePath outside topDirectory: %s', async (_name, filePath, topDirectory) => {
    const sync = loadStoredFileSync();

    expectRefused(await rejectionOf(sync.syncToStorage(filePath, topDirectory, 1)));
  });

  it.each([
    ['negative', -1],
    ['fractional', 1.5],
    ['NaN', Number.NaN],
    ['infinite', Number.POSITIVE_INFINITY],
    ['above Number.MAX_SAFE_INTEGER', Number.MAX_SAFE_INTEGER + 1],
  ])('an expectedSize that is %s', async (_name, expectedSize) => {
    const sync = loadStoredFileSync();

    expectRefused(await rejectionOf(sync.syncToStorage(SECRET_PATH, TOP, expectedSize)));
  });

  it('returns a rejected promise instead of throwing', () => {
    const sync = loadStoredFileSync();
    let promise: Promise<void> | null = null;

    expect(() => {
      promise = sync.syncToStorage('relative', TOP, 1);
    }).not.toThrow();

    return expect(promise).rejects.toBeInstanceOf(FileStatFailedError);
  });
});

describe('syncToStorage replaces a native error', () => {
  it('keeps only the diagnostic, never the native message, stack or the path', async () => {
    fake.answer = {
      rejects: nativeError(
        `Calling the 'syncToStorage' function has failed\n→ Caused by: ${SECRET_PATH}: Permission denied [diagnostic: EACCES]`,
      ),
    };

    const error = await rejectionOf(loadStoredFileSync().syncToStorage(SECRET_PATH, TOP, 1));

    expect(error).toBeInstanceOf(FileStatFailedError);
    expect(error).toMatchObject({
      code: 'fileStatFailed',
      message: 'file stat syncToStorage failed',
      operation: 'syncToStorage',
      diagnostic: 'EACCES',
    });
    expectNothingNative(error);
  });

  it.each([
    ['a size mismatch', 'SizeMismatch'],
    ['a link as the file', 'ELOOP'],
    ['a folder as the file', 'NotRegularFile'],
  ])('keeps the diagnostic of %s', async (_name, diagnostic) => {
    fake.answer = { rejects: nativeError(`file stat failed [diagnostic: ${diagnostic}]`) };

    const error = await rejectionOf(loadStoredFileSync().syncToStorage(SECRET_PATH, TOP, 1));

    expect(error).toMatchObject({ operation: 'syncToStorage', diagnostic });
  });

  it('turns a native call that throws at once into the same rejection', async () => {
    fake.answer = { throws: nativeError(`${SECRET_PATH} [diagnostic: EBADF]`) };

    const error = await rejectionOf(loadStoredFileSync().syncToStorage(SECRET_PATH, TOP, 1));

    expect(error).toMatchObject({ operation: 'syncToStorage', diagnostic: 'EBADF' });
    expectNothingNative(error);
  });

  it.each([
    ['another error code', nativeError('denied [diagnostic: EACCES]', 'ERR_UNEXPECTED')],
    ['no marker', nativeError(`${SECRET_PATH}: Permission denied`)],
    ['a marker that holds a path', nativeError(`[diagnostic: ${SECRET_PATH}]`)],
    ['a thrown string', `${SECRET_PATH}: Permission denied`],
    ['a thrown null', null],
  ])('keeps no diagnostic for %s', async (_name, rejects) => {
    fake.answer = { rejects };

    const error = await rejectionOf(loadStoredFileSync().syncToStorage(SECRET_PATH, TOP, 1));

    expect(error).toBeInstanceOf(FileStatFailedError);
    expect(error).toMatchObject({ operation: 'syncToStorage', diagnostic: null });
    expectNothingNative(error);
  });
});

describe('syncToStorage refuses a result', () => {
  it.each([
    ['true', true],
    ['false', false],
    ['zero', 0],
    ['an empty string', ''],
    ['a path', SECRET_PATH],
    ['an object', {}],
  ])('of %s', async (_name, resolves) => {
    fake.answer = { resolves };

    const error = await rejectionOf(loadStoredFileSync().syncToStorage(SECRET_PATH, TOP, 1));

    expect(error).toBeInstanceOf(FileStatFailedError);
    expect(error).toMatchObject({ operation: 'syncToStorage', diagnostic: null });
    expectNothingNative(error);
  });
});

describe('loadStoredFileSync as the file service loads it', () => {
  const ID = '01890a5d-ac96-774b-bcce-b302099a8057';

  function verifiedJpeg(): VerifiedJpeg {
    const result = stripAndVerifyJpeg(syntheticJpeg({ width: 10, height: 10 }), {
      widthPx: 10,
      heightPx: 10,
    });
    if (!result.ok) throw new Error('synthetic JPEG did not verify');
    return result.jpeg;
  }

  /** A write of the file service with the live adapter as `loadFileSync`. */
  async function writeWithLiveSync(): Promise<unknown> {
    const tree = createFakeFileStat();
    tree.addDirectory(TOP);
    const save = createFileSaveGuard().openSave();
    if (save === null) throw new Error('expected an open save');
    return writeStoredPhoto(
      save,
      {
        dataDirectory: TOP,
        loadFileStat: () => tree,
        loadFileSync: loadStoredFileSync,
        writes: createFakeStoredFileWrites(tree),
      },
      ID,
      verifiedJpeg(),
    );
  }

  it('fails the write as module-unavailable when the module cannot be loaded', async () => {
    fake.loadError = new Error(`Cannot find native module at ${SECRET_PATH}`);

    const result = await writeWithLiveSync();

    expect(result).toEqual({ ok: false, failure: 'module-unavailable' });
    expect(JSON.stringify(result)).not.toContain('/');
  });

  it('syncs the written file up to data/ with its size', async () => {
    const jpeg = verifiedJpeg();

    const result = await writeWithLiveSync();

    expect(result).toEqual({ ok: true, filePath: `photo/${ID}.jpg`, size: jpeg.bytes.length });
    expect(fake.calls.filter((call) => call.startsWith('syncToStorage'))).toEqual([
      `syncToStorage ${TOP}/files/photo/${ID}.jpg ${TOP} ${jpeg.bytes.length}`,
    ]);
  });

  it('fails the write as sync-failed, without path, when the native sync rejects', async () => {
    fake.answer = { rejects: nativeError(`${SECRET_PATH} [diagnostic: EIO]`) };

    const result = await writeWithLiveSync();

    expect(result).toEqual({ ok: false, failure: 'sync-failed' });
  });
});
