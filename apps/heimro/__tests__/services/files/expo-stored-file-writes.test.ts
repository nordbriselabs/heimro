import { describe, expect, it, jest } from '@jest/globals';

import { FileStatFailedError, FileStatUnavailableError } from '../../../modules/stored-file-stat';
import { createDeviceStoredFileWrites } from '../../../services/files/expo-stored-file-writes';
import type { StoredFileWrites } from '../../../services/files/stored-files';

// No native module in Jest. The default loader of the adapter goes through the real wrapper,
// whose `requireNativeModule` fails here as in Expo Go.
jest.mock('expo', () => ({
  requireNativeModule: () => {
    throw new Error(
      "Cannot find native module 'StoredFileStat' at /var/mobile/Containers/Data/secret",
    );
  },
}));

const FOLDER = '/document/data/files/photo';
const FILE = `${FOLDER}/0190a3c4-5d6e-7f80-9a1b-2c3d4e5f6a7b.jpg`;
const SOURCE = '/cache/DocumentPicker/picked.pdf';

/** A recording port, as `loadStoredFileWrites` returns it on a device. */
function recordingPort(calls: string[]): StoredFileWrites {
  return {
    createDirectory: (path) => {
      calls.push(`createDirectory ${path}`);
    },
    writeNewFile: (path, bytes) => {
      calls.push(`writeNewFile ${path} ${bytes.length}`);
      return Promise.resolve();
    },
    copyNewFile: (sourcePath, destinationPath, expectedSize) => {
      calls.push(`copyNewFile ${sourcePath} ${destinationPath} ${expectedSize}`);
      return Promise.resolve();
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

/** Asserts that `error` holds no path and no platform text. */
function expectNoPlatformText(error: unknown): void {
  expect(error).toBeInstanceOf(Error);
  const ownError = error as Error;
  expect(ownError.cause).toBeUndefined();
  expect(ownError.message).not.toContain('/');
  expect(ownError.message).not.toContain('Cannot find');
  expect(ownError.stack ?? '').not.toContain('secret');
  expect(JSON.stringify(Object.entries(ownError))).not.toContain('/');
}

describe('createDeviceStoredFileWrites', () => {
  it('loads nothing when created, and loads the module on the first call only', async () => {
    const calls: string[] = [];
    const load = jest.fn(() => recordingPort(calls));

    const writes = createDeviceStoredFileWrites(load);
    expect(load).not.toHaveBeenCalled();

    writes.createDirectory(FOLDER);
    await writes.writeNewFile(FILE, new Uint8Array(3));
    writes.createDirectory(`${FOLDER}/b`);
    await writes.copyNewFile(SOURCE, FILE, 5);

    expect(load).toHaveBeenCalledTimes(1);
    expect(calls).toEqual([
      `createDirectory ${FOLDER}`,
      `writeNewFile ${FILE} 3`,
      `createDirectory ${FOLDER}/b`,
      `copyNewFile ${SOURCE} ${FILE} 5`,
    ]);
  });

  it('passes the same bytes to the port', async () => {
    const received: Uint8Array[] = [];
    const port: StoredFileWrites = {
      createDirectory: () => undefined,
      writeNewFile: (_path, bytes) => {
        received.push(bytes);
        return Promise.resolve();
      },
      copyNewFile: () => Promise.resolve(),
    };
    const bytes = new Uint8Array([1, 2, 3]);

    await createDeviceStoredFileWrites(() => port).writeNewFile(FILE, bytes);

    expect(received[0]).toBe(bytes);
  });

  it('turns a load failure into the port load error: a throw of createDirectory', () => {
    const writes = createDeviceStoredFileWrites();

    const error = thrownBy(() => writes.createDirectory(FOLDER));

    expect(error).toBeInstanceOf(FileStatUnavailableError);
    expectNoPlatformText(error);
  });

  it.each([
    ['writeNewFile', (writes: StoredFileWrites) => writes.writeNewFile(FILE, new Uint8Array(1))],
    ['copyNewFile', (writes: StoredFileWrites) => writes.copyNewFile(SOURCE, FILE, 1)],
  ])('turns a load failure into the port load error: a rejection of %s', async (_name, call) => {
    const writes = createDeviceStoredFileWrites();

    let promise: Promise<void> | undefined;
    expect(() => {
      promise = call(writes);
    }).not.toThrow();

    const error = await (promise as Promise<void>).catch((thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(FileStatUnavailableError);
    expectNoPlatformText(error);
  });

  it('replaces any other load error with the fixed load error', () => {
    const writes = createDeviceStoredFileWrites(() => {
      throw new TypeError('undefined is not a function at /var/mobile/Containers/Data/secret');
    });

    const error = thrownBy(() => writes.createDirectory(FOLDER));

    expect(error).toBeInstanceOf(FileStatUnavailableError);
    expectNoPlatformText(error);
  });

  it('tries the load again on the next call after a failed one', () => {
    const calls: string[] = [];
    const load = jest
      .fn<() => StoredFileWrites>()
      .mockImplementationOnce(() => {
        throw new FileStatUnavailableError();
      })
      .mockImplementation(() => recordingPort(calls));
    const writes = createDeviceStoredFileWrites(load);

    expect(() => writes.createDirectory(FOLDER)).toThrow(FileStatUnavailableError);
    writes.createDirectory(FOLDER);

    expect(load).toHaveBeenCalledTimes(2);
    expect(calls).toEqual([`createDirectory ${FOLDER}`]);
  });

  it('lets the port errors through unchanged, which hold no path', async () => {
    const failure = new FileStatFailedError('writeNewFile', 'EEXIST');
    const port: StoredFileWrites = {
      createDirectory: () => {
        throw new FileStatFailedError('createDirectory', 'EEXIST');
      },
      writeNewFile: () => Promise.reject(failure),
      copyNewFile: () => Promise.reject(failure),
    };
    const writes = createDeviceStoredFileWrites(() => port);

    const thrown = thrownBy(() => writes.createDirectory(FOLDER));
    expect(thrown).toMatchObject({ operation: 'createDirectory', diagnostic: 'EEXIST' });
    expectNoPlatformText(thrown);
    await expect(writes.writeNewFile(FILE, new Uint8Array(1))).rejects.toBe(failure);
    await expect(writes.copyNewFile(SOURCE, FILE, 1)).rejects.toBe(failure);
  });
});
