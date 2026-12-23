import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { requireNativeModule } from 'expo';

import { FileStatUnavailableError } from '../../modules/stored-file-stat';
import {
  loadRuntimeCount,
  RuntimeCountFailedError,
} from '../../modules/stored-file-stat/runtime-count';
import { earlierRuntime } from '../../services/backup/earlier-runtime';

jest.mock('expo', () => ({ requireNativeModule: jest.fn() }));

const mockedRequire = jest.mocked<(name: string) => unknown>(requireNativeModule);

const SECRET_PATH = '/var/mobile/Containers/Data/Application/ABC/Documents/data/home.db';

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
  const ownError = error as Error;
  expect(ownError.cause).toBeUndefined();
  expect(ownError.message).not.toContain('/');
  expect(ownError.stack ?? '').not.toContain(SECRET_PATH);
}

/** A native module whose count function answers with `result`. */
const moduleAnswering = (result: unknown) => ({ countJavaScriptRuntimes: () => result });

beforeEach(() => {
  mockedRequire.mockReset();
});

describe('loadRuntimeCount', () => {
  it.each([1, 2, 17])('returns the native count %p', (count) => {
    mockedRequire.mockReturnValue(moduleAnswering(count));

    expect(loadRuntimeCount().read()).toBe(count);

    expect(mockedRequire).toHaveBeenCalledWith('StoredFileStat');
  });

  it('throws a fixed error when the native module cannot be loaded', () => {
    mockedRequire.mockImplementation(() => {
      throw new Error(SECRET_PATH);
    });

    const error = thrownBy(() => loadRuntimeCount());

    expect(error).toBeInstanceOf(FileStatUnavailableError);
    expectNothingNative(error);
    expect(earlierRuntime(loadRuntimeCount)).toBe('possible');
  });

  it.each([
    ['null', null],
    ['no object', 'StoredFileStat'],
    ['a build from before #351', { acquireRestoreLatch: () => true }],
    ['a build with a value in its place', { countJavaScriptRuntimes: 1 }],
  ])('throws the same error when the module is %s', (_name, value) => {
    mockedRequire.mockReturnValue(value);

    expect(() => loadRuntimeCount()).toThrow(FileStatUnavailableError);
    expect(earlierRuntime(loadRuntimeCount)).toBe('possible');
  });

  // 0 means that not even this runtime was counted.
  it.each([undefined, null, true, '1', 0, -1, 1.5, NaN, Infinity, {}])(
    'refuses the result %p as the fixed error',
    (result) => {
      mockedRequire.mockReturnValue(moduleAnswering(result));

      const error = thrownBy(() => loadRuntimeCount().read());

      expect(error).toBeInstanceOf(RuntimeCountFailedError);
      expect(error).toMatchObject({
        name: 'RuntimeCountFailedError',
        code: 'runtimeCountFailed',
        message: 'the count of JavaScript runtimes failed',
      });
      expect(earlierRuntime(loadRuntimeCount)).toBe('possible');
    },
  );

  it('replaces a native error and keeps nothing of it', () => {
    mockedRequire.mockReturnValue({
      countJavaScriptRuntimes: () => {
        throw new Error(SECRET_PATH);
      },
    });

    const error = thrownBy(() => loadRuntimeCount().read());

    expect(error).toBeInstanceOf(RuntimeCountFailedError);
    expectNothingNative(error);
  });
});
