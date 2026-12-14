import { beforeEach, describe, expect, it, jest } from '@jest/globals';

import {
  BackupExclusionFailedError,
  BackupExclusionPathRefusedError,
  BackupExclusionUnavailableError,
  loadBackupExclusion,
} from '../../modules/backup-exclusion';

/** What the fake native module records and returns. */
interface FakeNative {
  readonly calls: string[];
  /** If set, `requireNativeModule` throws it instead of returning the module. */
  loadError: Error | null;
  readResult: unknown;
  setResult: unknown;
  /** If set, every native function throws its `thrown`, which may be any value, null included. */
  callError: { readonly thrown: unknown } | null;
}

// No native module in Jest: `expo` is replaced by a fake whose `requireNativeModule` hands out a
// recording stand-in for `BackupExclusion`.
jest.mock('expo', () => {
  const fake: FakeNative = {
    calls: [],
    loadError: null,
    readResult: false,
    setResult: undefined,
    callError: null,
  };
  const native = {
    setExcludedFromBackup(path: string, excluded: boolean): unknown {
      fake.calls.push(`set ${path} ${String(excluded)}`);
      if (fake.callError !== null) throw fake.callError.thrown;
      return fake.setResult;
    },
    isExcludedFromBackup(path: string): unknown {
      fake.calls.push(`read ${path}`);
      if (fake.callError !== null) throw fake.callError.thrown;
      return fake.readResult;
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

const SECRET_PATH = '/var/mobile/Containers/Data/Application/ABC/Documents/backups';

/** A native error as Expo hands it to JS: code, message and a stack that name the path. */
function nativeError(message: string, code = 'ERR_BACKUP_EXCLUSION'): Error {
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
  expect(JSON.stringify(Object.entries(ownError))).not.toContain('/');
}

beforeEach(() => {
  fake.calls.length = 0;
  fake.loadError = null;
  fake.readResult = false;
  fake.setResult = undefined;
  fake.callError = null;
});

describe('loadBackupExclusion', () => {
  it('loads the native module only when called, not when the file is imported', () => {
    jest.isolateModules(() => {
      const { __fake: isolatedFake } = jest.requireMock<{ __fake: FakeNative }>('expo');
      const wrapper = jest.requireActual<typeof import('../../modules/backup-exclusion')>(
        '../../modules/backup-exclusion',
      );

      expect(isolatedFake.calls).toEqual([]);

      wrapper.loadBackupExclusion();

      expect(isolatedFake.calls).toEqual(['require BackupExclusion']);
    });
  });

  it('throws a fixed error without cause when the native module cannot be loaded', () => {
    fake.loadError = new Error(`Cannot find native module 'BackupExclusion' at ${SECRET_PATH}`);

    const error = thrownBy(() => loadBackupExclusion());

    expect(error).toBeInstanceOf(BackupExclusionUnavailableError);
    expect(error).toMatchObject({
      code: 'backupExclusionUnavailable',
      message: 'the native backup exclusion module is not available',
    });
    expectNothingNative(error);
  });
});

describe('setExcluded', () => {
  it('passes the path and the value to the native module', () => {
    const port = loadBackupExclusion();

    port.setExcluded(SECRET_PATH, true);
    port.setExcluded(SECRET_PATH, false);

    expect(fake.calls).toEqual([
      'require BackupExclusion',
      `set ${SECRET_PATH} true`,
      `set ${SECRET_PATH} false`,
    ]);
  });

  it.each([
    ['a relative path', 'Documents/backups'],
    ['an empty path', ''],
    ['a path with NUL', '/var/backups\0/x'],
    ['a trailing slash', '/var/backups/'],
    ['an empty segment', '/var//backups'],
    ['a . segment', '/var/./backups'],
    ['a .. segment', '/var/data/../backups'],
  ])('refuses %s before any native call', (_case, path) => {
    const port = loadBackupExclusion();
    fake.calls.length = 0;

    const error = thrownBy(() => port.setExcluded(path, true));

    expect(error).toBeInstanceOf(BackupExclusionPathRefusedError);
    expect(error).toMatchObject({ code: 'backupExclusionPathRefused' });
    expect(fake.calls).toEqual([]);
    expectNothingNative(error);
  });

  it.each([
    ['a Cocoa error', 'backup exclusion failed [diagnostic: Cocoa4]', 'Cocoa4'],
    ['a POSIX error', 'backup exclusion failed [diagnostic: Posix13]', 'Posix13'],
    ['a negative code', 'backup exclusion failed [diagnostic: Cocoa-1]', 'Cocoa-1'],
    ['an unknown error', 'backup exclusion failed [diagnostic: Unknown]', 'Unknown'],
  ])('keeps only the diagnostic of %s', (_case, message, diagnostic) => {
    fake.callError = { thrown: nativeError(`${message} at ${SECRET_PATH}`) };
    const port = loadBackupExclusion();

    const error = thrownBy(() => port.setExcluded(SECRET_PATH, true));

    expect(error).toBeInstanceOf(BackupExclusionFailedError);
    expect(error).toMatchObject({
      code: 'backupExclusionFailed',
      operation: 'set',
      diagnostic,
      message: 'backup exclusion set failed',
    });
    expectNothingNative(error);
  });

  it.each([
    ['another code', nativeError('failed [diagnostic: Cocoa4]', 'ERR_OTHER')],
    ['a diagnostic that holds a path', nativeError(`failed [diagnostic: ${SECRET_PATH}]`)],
    ['a diagnostic of another form', nativeError('failed [diagnostic: EACCES]')],
    ['no marker', nativeError(`failed at ${SECRET_PATH}`)],
    [
      'a message that is no string',
      Object.assign(new Error(), { code: 'ERR_BACKUP_EXCLUSION', message: 4 }),
    ],
    ['an error without message', { code: 'ERR_BACKUP_EXCLUSION' }],
    ['an object without code', { message: '[diagnostic: Cocoa4]' }],
    ['null', null],
    ['a string', `failed at ${SECRET_PATH}`],
  ])('drops everything of %s', (_case, thrown) => {
    fake.callError = { thrown };
    const port = loadBackupExclusion();

    const error = thrownBy(() => port.setExcluded(SECRET_PATH, true));

    expect(error).toBeInstanceOf(BackupExclusionFailedError);
    expect(error).toMatchObject({ operation: 'set', diagnostic: null });
    expectNothingNative(error);
  });
});

describe('isExcluded', () => {
  it.each([true, false])('returns the native %s', (value) => {
    fake.readResult = value;
    const port = loadBackupExclusion();

    expect(port.isExcluded(SECRET_PATH)).toBe(value);
    expect(fake.calls).toEqual(['require BackupExclusion', `read ${SECRET_PATH}`]);
  });

  it.each([
    ['null', null],
    ['undefined', undefined],
    ['a number', 1],
    ['a string', 'true'],
    ['an object', { excluded: true }],
  ])('throws on %s instead of a boolean', (_case, result) => {
    fake.readResult = result;
    const port = loadBackupExclusion();

    const error = thrownBy(() => port.isExcluded(SECRET_PATH));

    expect(error).toBeInstanceOf(BackupExclusionFailedError);
    expect(error).toMatchObject({ operation: 'read', diagnostic: null });
    expectNothingNative(error);
  });

  it('refuses a bad path before any native call', () => {
    const port = loadBackupExclusion();
    fake.calls.length = 0;

    expect(() => port.isExcluded('backups')).toThrow(BackupExclusionPathRefusedError);
    expect(fake.calls).toEqual([]);
  });

  it('replaces a native error with its own', () => {
    fake.callError = { thrown: nativeError(`[diagnostic: Unknown] ${SECRET_PATH}`) };
    const port = loadBackupExclusion();

    const error = thrownBy(() => port.isExcluded(SECRET_PATH));

    expect(error).toMatchObject({ operation: 'read', diagnostic: 'Unknown' });
    expectNothingNative(error);
  });
});
