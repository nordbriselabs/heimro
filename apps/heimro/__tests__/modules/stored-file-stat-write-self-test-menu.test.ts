import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';

import {
  runWriteSelfTestAndLog,
  storedFileWriteSelfTestItem,
  WRITE_SELF_TEST_MENU_ITEM,
} from '../../modules/stored-file-stat/write-self-test-menu';
import type { SelfTestReadHandle } from '../../modules/stored-file-stat/write-self-test';
import {
  createFakeWriteSelfTestDevice,
  type FakeWriteSelfTestDevice,
} from '../../test-support/fake-write-self-test-device';

/** What the mocked platform modules hand out; tests set it per case. */
interface Holder {
  native: unknown;
  loadError: Error | null;
  os: string;
  cacheUri: string;
  readFile: (path: string) => Promise<Uint8Array>;
  openForReading: (path: string) => SelfTestReadHandle;
  readonly read: string[];
}

jest.mock('expo', () => {
  const holder: Holder = {
    native: null,
    loadError: null,
    os: 'ios',
    cacheUri: 'file:///cache',
    readFile: () => Promise.resolve(new Uint8Array(0)),
    openForReading: () => {
      throw new Error('no device');
    },
    read: [],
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

// A `File` that reads through the holder, so the fake device decides what is there.
jest.mock('expo-file-system', () => {
  const { __holder: mocked } = jest.requireMock<{ __holder: Holder }>('expo');
  class File {
    private readonly uri: string;
    constructor(uri: string) {
      this.uri = uri;
    }
    bytes(): Promise<Uint8Array> {
      mocked.read.push(this.uri);
      return mocked.readFile(decodeURIComponent(this.uri.slice('file://'.length)));
    }
    open(mode: string): SelfTestReadHandle {
      if (mode !== 'r') throw new Error('expected a read-only handle');
      return mocked.openForReading(decodeURIComponent(this.uri.slice('file://'.length)));
    }
  }
  return {
    File,
    FileMode: { ReadOnly: 'r' },
    Paths: {
      get cache() {
        return { uri: mocked.cacheUri };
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

let device: FakeWriteSelfTestDevice;
let info: jest.SpiedFunction<typeof console.info>;
let warn: jest.SpiedFunction<typeof console.warn>;

function useDevice(platform: 'ios' | 'android'): void {
  device = createFakeWriteSelfTestDevice(platform);
  holder.native = device.native;
  holder.os = platform;
  holder.cacheUri = `file://${device.cacheDirectory}`;
  holder.readFile = (path) => device.readFile(path);
  holder.openForReading = (path) => device.openForReading(path);
}

beforeEach(() => {
  holder.loadError = null;
  holder.read.length = 0;
  info = jest.spyOn(console, 'info').mockImplementation(() => undefined);
  warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  useDevice('ios');
});

afterEach(() => {
  info.mockRestore();
  warn.mockRestore();
});

describe('storedFileWriteSelfTestItem', () => {
  it('is a dev-menu item that closes the menu, and loads nothing until tapped', () => {
    expect(storedFileWriteSelfTestItem).toMatchObject({
      name: WRITE_SELF_TEST_MENU_ITEM,
      shouldCollapse: true,
    });
    expect(device.calls).toEqual([]);
  });

  it('runs the write self-test when tapped', async () => {
    storedFileWriteSelfTestItem.callback();
    // The run is asynchronous; wait until its report is logged.
    for (let turn = 0; turn < 200 && info.mock.calls.length === 0; turn += 1) {
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 0);
      });
    }

    expect(info).toHaveBeenCalledTimes(1);
    expect(device.calls[0]).toBe('create');
  });
});

describe('runWriteSelfTestAndLog', () => {
  it.each(['ios', 'android'] as const)(
    'runs every check on %s with the device folders and logs a passing report',
    async (platform) => {
      useDevice(platform);

      await runWriteSelfTestAndLog();

      expect(warn).not.toHaveBeenCalled();
      expect(info).toHaveBeenCalledTimes(1);
      const report = String(info.mock.calls[0]?.[0]);
      expect(report).toContain(`stored-file-stat write self-test (${platform}): 23 of 23 passed`);
      expect(report).not.toContain('/');
      // The bytes were read back through expo-file-system by file URI.
      expect(holder.read).toContain(`file://${device.fixture.newFile}`);
    },
  );

  it('logs a failing report as a warning', async () => {
    device.corruptWrites = true;

    await runWriteSelfTestAndLog();

    expect(info).not.toHaveBeenCalled();
    const report = String(warn.mock.calls[0]?.[0]);
    expect(report).toContain('19 of 23 passed');
    expect(report).toContain('FAIL write-new-file (bytes-differ)');
  });

  it.each([
    [
      'the native module cannot be loaded (Expo Go)',
      () => {
        holder.loadError = new Error('Cannot find native module');
      },
    ],
    [
      'the module has no write self-test functions (a release build)',
      () => {
        const { createWriteSelfTestFixture: _create, ...rest } = device.native;
        holder.native = rest;
      },
    ],
    [
      'the module has no copyNewFile (a build before ADR-0060)',
      () => {
        const { copyNewFile: _copy, ...rest } = device.native;
        holder.native = rest;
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
  ])('says the build has no write self-test when %s', async (_name, arrange) => {
    arrange();

    await runWriteSelfTestAndLog();

    expect(info).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(
      'stored-file-stat write self-test: not in this build. It needs a development build (EAS profile `development`).',
    );
    expect(device.calls).toEqual([]);
  });
});
