import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';

import {
  registerStoredFileStatSelfTest,
  runSelfTestAndLog,
  SELF_TEST_MENU_ITEM,
} from '../../modules/stored-file-stat/self-test-menu';
import { fileUriToPath } from '../../services/database/paths';
import {
  createFakeSelfTestDevice,
  type FakeSelfTestDevice,
} from '../../test-support/fake-self-test-device';

/** What the mocked platform modules hand out; tests set it per case. */
interface Holder {
  native: unknown;
  loadError: Error | null;
  os: string;
  cacheUri: string;
  documentUri: string;
  openForReading: (path: string) => void;
  readonly opened: string[];
  readonly closed: string[];
}

jest.mock('expo', () => {
  const holder: Holder = {
    native: null,
    loadError: null,
    os: 'ios',
    cacheUri: 'file:///cache',
    documentUri: 'file:///document',
    openForReading: () => undefined,
    opened: [],
    closed: [],
  };
  return {
    __holder: holder,
    requireNativeModule: () => {
      if (holder.loadError !== null) throw holder.loadError;
      return holder.native;
    },
  };
});
const { __holder: holder } = jest.requireMock<{ __holder: Holder }>('expo');

jest.mock('expo-dev-client', () => ({
  registerDevMenuItems: jest.fn(() => Promise.resolve()),
}));
const { registerDevMenuItems } = jest.requireMock<{
  registerDevMenuItems: jest.Mock<(items: unknown[]) => Promise<void>>;
}>('expo-dev-client');

// A `File` that opens through the holder, so the fake device decides what can be read.
jest.mock('expo-file-system', () => {
  const { __holder: mocked } = jest.requireMock<{ __holder: Holder }>('expo');
  class File {
    private readonly uri: string;
    constructor(uri: string) {
      this.uri = uri;
    }
    open(mode: string): { close(): void } {
      mocked.opened.push(`${mode} ${this.uri}`);
      mocked.openForReading(decodeURIComponent(this.uri.slice('file://'.length)));
      return { close: () => mocked.closed.push(this.uri) };
    }
  }
  return {
    File,
    FileMode: { ReadOnly: 'r' },
    Paths: {
      get cache() {
        return { uri: mocked.cacheUri };
      },
      get document() {
        return { uri: mocked.documentUri };
      },
    },
  };
});

jest.mock('react-native', () => {
  const { __holder: mocked } = jest.requireMock<{ __holder: Holder }>('expo');
  return {
    Platform: {
      get OS() {
        return mocked.os;
      },
    },
  };
});

let device: FakeSelfTestDevice;
let info: jest.SpiedFunction<typeof console.info>;
let warn: jest.SpiedFunction<typeof console.warn>;

function useDevice(platform: 'ios' | 'android'): void {
  device = createFakeSelfTestDevice(platform);
  holder.native = device.native;
  holder.os = platform;
  holder.cacheUri = `file://${device.cacheDirectory}`;
  holder.documentUri = `file://${device.documentDirectory}`;
  holder.openForReading = (path) => device.openForReading(path);
}

beforeEach(() => {
  holder.loadError = null;
  holder.opened.length = 0;
  holder.closed.length = 0;
  registerDevMenuItems.mockClear();
  info = jest.spyOn(console, 'info').mockImplementation(() => undefined);
  warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  useDevice('ios');
});

afterEach(() => {
  info.mockRestore();
  warn.mockRestore();
});

describe('registerStoredFileStatSelfTest', () => {
  it('registers one dev-menu item that runs the self-test and closes the menu', () => {
    registerStoredFileStatSelfTest();

    expect(registerDevMenuItems).toHaveBeenCalledTimes(1);
    expect(registerDevMenuItems).toHaveBeenCalledWith([
      { name: SELF_TEST_MENU_ITEM, callback: runSelfTestAndLog, shouldCollapse: true },
    ]);
  });

  it('registers further items in the same call, after its own (ADR-0039 §4)', () => {
    const check = { name: 'Check: backup-exclusion', callback: () => undefined };

    registerStoredFileStatSelfTest([check]);

    expect(registerDevMenuItems).toHaveBeenCalledTimes(1);
    expect(registerDevMenuItems).toHaveBeenCalledWith([
      { name: SELF_TEST_MENU_ITEM, callback: runSelfTestAndLog, shouldCollapse: true },
      check,
    ]);
  });

  it('loads no native module while registering', () => {
    registerStoredFileStatSelfTest();

    expect(device.calls).toEqual([]);
  });

  it('logs only the error name when the item cannot be registered', async () => {
    registerDevMenuItems.mockImplementationOnce(() =>
      Promise.reject(new TypeError('addDevMenuCallbacks of null at /some/path')),
    );

    registerStoredFileStatSelfTest();
    await Promise.resolve();
    await Promise.resolve();

    expect(warn).toHaveBeenCalledWith('stored-file-stat self-test: dev-menu item not registered', {
      name: 'TypeError',
    });
  });

  it('logs a foreign error name only as Error: it can hold a path', async () => {
    const error = Object.assign(new Error('fake'), { name: '/var/secret' });
    registerDevMenuItems.mockImplementationOnce(() => Promise.reject(error));

    registerStoredFileStatSelfTest();
    await Promise.resolve();
    await Promise.resolve();

    expect(warn).toHaveBeenCalledWith('stored-file-stat self-test: dev-menu item not registered', {
      name: 'Error',
    });
  });

  it('logs the type of a rejection that is no Error', async () => {
    registerDevMenuItems.mockImplementationOnce(() => Promise.reject('no module'));

    registerStoredFileStatSelfTest();
    await Promise.resolve();
    await Promise.resolve();

    expect(warn).toHaveBeenCalledWith('stored-file-stat self-test: dev-menu item not registered', {
      name: 'string',
    });
  });
});

describe('runSelfTestAndLog', () => {
  it.each(['ios', 'android'] as const)(
    'runs every check on %s with the device folders and logs a passing report',
    async (platform) => {
      useDevice(platform);

      await runSelfTestAndLog();

      expect(warn).not.toHaveBeenCalled();
      expect(info).toHaveBeenCalledTimes(1);
      const report = String(info.mock.calls[0]?.[0]);
      expect(report).toContain(`stored-file-stat self-test (${platform}): 24 of 24 passed`);
      expect(report).toContain('PASS cleanup (ok)');
      expect(report).toMatch(/PASS sync-large-file \(ms:\d+\)/);
      expect(report).toContain('PASS sync-cleanup (ok)');
      expect(report).not.toContain('/');
      // The mode-000 file was opened for reading, as B6 opens files.
      expect(holder.opened).toEqual([`r file://${device.fixture.unreadableFile}`]);
      expect(device.calls[0]).toBe('create');
      // The sync part is a run of its own, after the stat part has cleaned up.
      expect(device.calls.filter((call) => call === 'create' || call === 'remove')).toEqual([
        'create',
        'remove',
        'create',
        'remove',
      ]);
    },
  );

  it('logs a failing sync check as a warning', async () => {
    device.override('syncToStorage', device.fixture.link, { returns: undefined });

    await runSelfTestAndLog();

    expect(info).not.toHaveBeenCalled();
    const report = String(warn.mock.calls[0]?.[0]);
    expect(report).toContain('23 of 24 passed');
    expect(report).toContain('FAIL sync-symlink-file (no-error)');
  });

  it('logs a failing report as a warning, and closes a file that opened', async () => {
    device.unreadableOpens = true;

    await runSelfTestAndLog();

    expect(info).not.toHaveBeenCalled();
    const report = String(warn.mock.calls[0]?.[0]);
    expect(report).toContain('23 of 24 passed');
    expect(report).toContain('FAIL read-unreadable-file (opened)');
    expect(holder.closed.map((uri) => fileUriToPath(uri))).toEqual([device.fixture.unreadableFile]);
  });

  it.each([
    [
      'the native module cannot be loaded (Expo Go)',
      () => {
        holder.loadError = new Error('Cannot find native module');
      },
    ],
    [
      'the module has no self-test functions (a release build)',
      () => {
        holder.native = { lstat: device.native.lstat, realpath: device.native.realpath };
      },
    ],
    [
      'the module is no object',
      () => {
        holder.native = null;
      },
    ],
    [
      'the platform is neither iOS nor Android',
      () => {
        holder.os = 'web';
      },
    ],
    [
      'the module has no syncToStorage (a build from before ADR-0035)',
      () => {
        const { syncToStorage: _sync, ...withoutSync } = device.native;
        holder.native = withoutSync;
      },
    ],
  ])('says the build has no self-test when %s', async (_name, arrange) => {
    arrange();

    await runSelfTestAndLog();

    expect(info).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(
      'stored-file-stat self-test: not in this build. It needs a development build (EAS profile `development`).',
    );
    expect(device.calls).toEqual([]);
  });
});
