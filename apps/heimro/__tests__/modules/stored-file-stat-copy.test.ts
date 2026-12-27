import { beforeEach, describe, expect, it, jest } from '@jest/globals';

import {
  FileStatFailedError,
  FileStatPathRefusedError,
  FileStatSizeRefusedError,
  FileStatUnavailableError,
  loadStoredFileWrites,
} from '../../modules/stored-file-stat';

/** What the fake native module records and returns. */
interface FakeNative {
  /** The arguments of each native `copyNewFile` call, in order. */
  readonly copies: unknown[][];
  /** If false, the module lacks `copyNewFile` (a build from before ADR-0060). */
  hasCopy: boolean;
  /** What `copyNewFile` resolves with. */
  result: unknown;
  /** If set, `copyNewFile` rejects with its `thrown`, or throws it if `synchronously`. */
  callError: { readonly thrown: unknown; readonly synchronously?: true } | null;
}

// No native module in Jest: `expo` is replaced by a fake whose `requireNativeModule` hands out a
// recording stand-in for `StoredFileStat`.
jest.mock('expo', () => {
  const fake: FakeNative = { copies: [], hasCopy: true, result: undefined, callError: null };
  const writes = { createDirectory: () => undefined, writeNewFile: () => Promise.resolve() };
  const copyNewFile = (...args: unknown[]): unknown => {
    fake.copies.push(args);
    if (fake.callError === null) return Promise.resolve(fake.result);
    if (fake.callError.synchronously) throw fake.callError.thrown;
    return Promise.reject(fake.callError.thrown);
  };
  return {
    __fake: fake,
    requireNativeModule: () => (fake.hasCopy ? { ...writes, copyNewFile } : writes),
  };
});

const { __fake: fake } = jest.requireMock<{ __fake: FakeNative }>('expo');

const SOURCE =
  '/var/mobile/Containers/Data/Application/ABC/Library/Caches/DocumentPicker/secret.pdf';
const DESTINATION =
  '/var/mobile/Containers/Data/Application/ABC/Documents/data/files/document/a.pdf';
const SIZE = 52_428_800;

/** The paths ADR-0015 §1 refuses before any native call. */
const REFUSED_PATHS: readonly (readonly [string, string])[] = [
  ['a relative path', 'data/files/document'],
  ['a file URI', 'file:///data/files/a.pdf'],
  ['an empty path', ''],
  ['a path with NUL', '/data/files/a\0.pdf'],
  ['a trailing slash', '/data/files/a.pdf/'],
  ['an empty segment', '/data//files'],
  ['a . segment', '/data/./files'],
  ['a .. segment', '/data/files/../home.db'],
];

/** A native error as Expo hands it to JS: code, message and a stack that name the path. */
function nativeError(message: string, code = 'ERR_FILE_STAT'): Error {
  const error = new Error(message) as Error & { code: string };
  error.code = code;
  error.stack = `Error: ${message}\n    at ${SOURCE}`;
  return error;
}

/** Copies through the port and returns the rejection; fails if it throws at once or resolves. */
async function rejectionOf(source: string, destination: string, size: number): Promise<unknown> {
  const writes = loadStoredFileWrites();
  let promise: Promise<void> | undefined;
  expect(() => {
    promise = writes.copyNewFile(source, destination, size);
  }).not.toThrow();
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
  expect(ownError.stack ?? '').not.toContain('secret');
  expect(ownError.stack ?? '').not.toContain('denied');
  expect(JSON.stringify(Object.entries(ownError))).not.toContain('/');
}

beforeEach(() => {
  fake.copies.length = 0;
  fake.hasCopy = true;
  fake.result = undefined;
  fake.callError = null;
});

describe('copyNewFile', () => {
  it.each([0, 1, SIZE, Number.MAX_SAFE_INTEGER])(
    'passes valid paths and the size %p unchanged and resolves to nothing',
    async (size) => {
      await expect(
        loadStoredFileWrites().copyNewFile(SOURCE, DESTINATION, size),
      ).resolves.toBeUndefined();

      expect(fake.copies).toEqual([[SOURCE, DESTINATION, size]]);
    },
  );

  it('accepts null as the result, which Android gives for a Kotlin `Unit`', async () => {
    fake.result = null;

    await expect(
      loadStoredFileWrites().copyNewFile(SOURCE, DESTINATION, SIZE),
    ).resolves.toBeUndefined();
  });

  it.each(REFUSED_PATHS)('refuses %s as the source before any native call', async (_name, path) => {
    const error = await rejectionOf(path, DESTINATION, SIZE);

    expect(error).toBeInstanceOf(FileStatPathRefusedError);
    expectNothingNative(error);
    expect(fake.copies).toEqual([]);
  });

  it.each(REFUSED_PATHS)(
    'refuses %s as the destination before any native call',
    async (_name, path) => {
      const error = await rejectionOf(SOURCE, path, SIZE);

      expect(error).toBeInstanceOf(FileStatPathRefusedError);
      expectNothingNative(error);
      expect(fake.copies).toEqual([]);
    },
  );

  it.each([
    -1,
    1.5,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.MAX_SAFE_INTEGER + 1,
    '7',
    null,
    undefined,
  ])('refuses the size %p before any native call', async (size) => {
    const error = await rejectionOf(SOURCE, DESTINATION, size as unknown as number);

    expect(error).toBeInstanceOf(FileStatSizeRefusedError);
    expect(error).toMatchObject({ code: 'fileStatSizeRefused' });
    expectNothingNative(error);
    expect(fake.copies).toEqual([]);
  });

  it.each([{}, { synchronously: true as const }])(
    'turns a native error that names the path into the fixed error with its diagnostic (%p)',
    async (how) => {
      fake.callError = {
        thrown: nativeError(`open ${SOURCE} denied [diagnostic: EEXIST]`),
        ...how,
      };

      const error = await rejectionOf(SOURCE, DESTINATION, SIZE);

      expect(error).toBeInstanceOf(FileStatFailedError);
      expect(error).toMatchObject({
        code: 'fileStatFailed',
        operation: 'copyNewFile',
        diagnostic: 'EEXIST',
        message: 'file stat copyNewFile failed',
      });
      expectNothingNative(error);
    },
  );

  it.each([
    ['another code', nativeError(`${SOURCE} denied [diagnostic: EEXIST]`, 'ERR_X')],
    ['a marker holding a path', nativeError('denied [diagnostic: /data/files]')],
    ['no Error at all', `${SOURCE} denied`],
  ])('keeps no diagnostic of a rejection with %s', async (_name, thrown) => {
    fake.callError = { thrown };

    const error = await rejectionOf(SOURCE, DESTINATION, SIZE);

    expect(error).toMatchObject({ operation: 'copyNewFile', diagnostic: null });
    expectNothingNative(error);
  });

  it.each([0, false, '', 'done', {}, SIZE])(
    'refuses the result %p as the fixed error',
    async (result) => {
      fake.result = result;

      const error = await rejectionOf(SOURCE, DESTINATION, SIZE);

      expect(error).toBeInstanceOf(FileStatFailedError);
      expect(error).toMatchObject({ operation: 'copyNewFile', diagnostic: null });
    },
  );

  it('rejects as unavailable on a build without it, whose other functions keep working', async () => {
    fake.hasCopy = false;

    expect(await rejectionOf(SOURCE, DESTINATION, SIZE)).toBeInstanceOf(FileStatUnavailableError);
    await expect(
      loadStoredFileWrites().writeNewFile(DESTINATION, new Uint8Array([1])),
    ).resolves.toBeUndefined();
  });
});
