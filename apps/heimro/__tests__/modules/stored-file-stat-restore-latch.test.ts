import { beforeEach, describe, expect, it, jest } from '@jest/globals';

import {
  FileStatUnavailableError,
  loadRestoreLatch,
  loadStoredFileStat,
  loadStoredFileWrites,
  RestoreLatchFailedError,
} from '../../modules/stored-file-stat';

/** What the fake native module records and returns. */
interface FakeNative {
  readonly calls: string[];
  /** If set, `requireNativeModule` throws it instead of returning the module. */
  loadError: Error | null;
  /** What `requireNativeModule` returns. */
  module: unknown;
}

// No native module in Jest: `expo` is replaced by a fake whose `requireNativeModule` hands out
// what the test sets.
jest.mock('expo', () => {
  const fake: FakeNative = { calls: [], loadError: null, module: null };
  return {
    __fake: fake,
    requireNativeModule(name: string): unknown {
      fake.calls.push(`require ${name}`);
      if (fake.loadError !== null) throw fake.loadError;
      return fake.module;
    },
  };
});

const { __fake: fake } = jest.requireMock<{ __fake: FakeNative }>('expo');

const SECRET_PATH = '/var/mobile/Containers/Data/Application/ABC/Documents/data/home.db';

/** The native functions of a build from before ADR-0046 §5. */
const OLD_BUILD = {
  lstat: () => null,
  realpath: () => '/',
  list: () => [],
  unlink: () => undefined,
  createDirectory: () => undefined,
  writeNewFile: () => Promise.resolve(),
};

/** A module whose latch functions answer with fixed values and record their arguments. */
function moduleAnswering(acquireResult: unknown, releaseResult: unknown): object {
  return {
    ...OLD_BUILD,
    acquireRestoreLatch(...args: unknown[]): unknown {
      fake.calls.push(`acquire ${args.length}`);
      return acquireResult;
    },
    releaseRestoreLatch(...args: unknown[]): unknown {
      fake.calls.push(`release ${args.length}`);
      return releaseResult;
    },
  };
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

/** Asserts that `error` carries nothing of the native error. */
function expectNothingNative(error: unknown): void {
  expect(error).toBeInstanceOf(Error);
  const ownError = error as Error;
  expect(ownError.cause).toBeUndefined();
  expect(ownError.message).not.toContain('/');
  expect(ownError.stack ?? '').not.toContain(SECRET_PATH);
  expect(JSON.stringify(Object.entries(ownError))).not.toContain('/');
}

beforeEach(() => {
  fake.calls.length = 0;
  fake.loadError = null;
  fake.module = moduleAnswering(true, undefined);
});

describe('loadRestoreLatch', () => {
  it('loads the native module when called and takes nothing by itself', () => {
    loadRestoreLatch();

    expect(fake.calls).toEqual(['require StoredFileStat']);
  });

  it('throws a fixed error without cause when the native module cannot be loaded', () => {
    fake.loadError = new Error(`Cannot find native module 'StoredFileStat' at ${SECRET_PATH}`);

    const error = thrownBy(() => loadRestoreLatch());

    expect(error).toBeInstanceOf(FileStatUnavailableError);
    expectNothingNative(error);
  });

  it.each([
    ['null', null],
    ['no object', 'StoredFileStat'],
    ['a build without both functions', OLD_BUILD],
    ['a build without release', { ...OLD_BUILD, acquireRestoreLatch: () => true }],
    ['a build without acquire', { ...OLD_BUILD, releaseRestoreLatch: () => undefined }],
    [
      'a build with a value as acquire',
      { acquireRestoreLatch: true, releaseRestoreLatch: () => undefined },
    ],
  ])('throws the same error when the module is %s', (_name, value) => {
    fake.module = value;

    expect(() => loadRestoreLatch()).toThrow(FileStatUnavailableError);
  });

  it('leaves the other loaders working with a build without the latch', () => {
    fake.module = OLD_BUILD;

    expect(loadStoredFileStat().lstat('/data')).toBeNull();
    expect(loadStoredFileWrites().createDirectory('/data/new')).toBeUndefined();
  });
});

describe('acquire', () => {
  it.each([true, false])('returns the native result %p and passes no argument', (result) => {
    fake.module = moduleAnswering(result, undefined);

    expect(loadRestoreLatch().acquire()).toBe(result);

    expect(fake.calls).toEqual(['require StoredFileStat', 'acquire 0']);
  });

  it.each([undefined, null, 0, 1, '', 'true', {}, []])(
    'refuses the result %p as the fixed error, never as a free latch',
    (result) => {
      fake.module = moduleAnswering(result, undefined);

      const error = thrownBy(() => loadRestoreLatch().acquire());

      expect(error).toBeInstanceOf(RestoreLatchFailedError);
      expect(error).toMatchObject({
        name: 'RestoreLatchFailedError',
        code: 'restoreLatchFailed',
        operation: 'acquire',
        message: 'restore latch acquire failed',
      });
    },
  );
});

describe('release', () => {
  // `undefined` is Swift's `Void`, `null` Kotlin's `Unit`.
  it.each([undefined, null])('accepts the result %p and passes no argument', (result) => {
    fake.module = moduleAnswering(true, result);

    expect(loadRestoreLatch().release()).toBeUndefined();

    expect(fake.calls).toEqual(['require StoredFileStat', 'release 0']);
  });

  it.each([true, false, 0, 'done'])('refuses the result %p as the fixed error', (result) => {
    fake.module = moduleAnswering(true, result);

    const error = thrownBy(() => loadRestoreLatch().release());

    expect(error).toBeInstanceOf(RestoreLatchFailedError);
    expect(error).toMatchObject({
      operation: 'release',
      message: 'restore latch release failed',
    });
  });
});

describe('a native error', () => {
  it.each(['acquire', 'release'] as const)(
    'of %s becomes the fixed error and leaves nothing native',
    (operation) => {
      const fail = (): never => {
        throw new Error(`${SECRET_PATH} denied`);
      };
      fake.module = { ...OLD_BUILD, acquireRestoreLatch: fail, releaseRestoreLatch: fail };

      const error = thrownBy(() => loadRestoreLatch()[operation]());

      expect(error).toBeInstanceOf(RestoreLatchFailedError);
      expect(error).toMatchObject({ operation, message: `restore latch ${operation} failed` });
      expectNothingNative(error);
    },
  );
});
