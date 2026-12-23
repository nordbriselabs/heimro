import { beforeEach, describe, expect, it, jest } from '@jest/globals';

import {
  createExpoOpenCheckCopy,
  openExpoScratchDatabase,
  readDatabaseHeader,
  UnsupportedCheckCopyPathError,
} from '../../../services/backup/expo-check-copy';

/** What the fakes of expo-file-system, expo-sqlite and Drizzle record and return. */
interface FakePlatform {
  readonly calls: string[];
  /** The bytes of the file the handle reads. */
  bytes: Uint8Array;
  /** Most bytes per read, to test the read loop. */
  readChunk: number;
  readError: Error | null;
  /** If set, the schema load never settles. */
  hangLoad: boolean;
  /** If set, Drizzle throws it instead of wrapping the connection. */
  drizzleError: Error | null;
  /** If set, closing a connection throws (sync) or rejects (async) with it. */
  closeError: Error | null;
}

// No native module in Jest: the platform modules are replaced by fakes that record what the
// adapter asks for.
jest.mock('expo-file-system', () => {
  const fake: FakePlatform = {
    calls: [],
    bytes: new Uint8Array(),
    readChunk: Number.MAX_SAFE_INTEGER,
    readError: null,
    hangLoad: false,
    drizzleError: null,
    closeError: null,
  };
  class File {
    readonly uri: string;
    constructor(uri: string) {
      this.uri = uri;
    }
    open(mode: string) {
      fake.calls.push(`File.open ${this.uri} ${mode}`);
      let offset = 0;
      return {
        readBytes(length: number): Promise<Uint8Array> {
          fake.calls.push(`readBytes ${length}`);
          if (fake.readError !== null) return Promise.reject(fake.readError);
          const chunk = fake.bytes.slice(offset, offset + Math.min(length, fake.readChunk));
          offset += chunk.length;
          return Promise.resolve(chunk);
        },
        close(): void {
          fake.calls.push('FileHandle.close');
        },
      };
    }
  }
  return { __fake: fake, File, FileMode: { ReadOnly: 'r' } };
});

jest.mock('expo-sqlite', () => {
  const { __fake: fake } = jest.requireMock<{ __fake: FakePlatform }>('expo-file-system');
  const client = (name: string) => ({
    name,
    runAsync: (source: string) => {
      fake.calls.push(`runAsync ${source}`);
      return Promise.resolve({ changes: 0 });
    },
    getFirstAsync: (source: string) => {
      fake.calls.push(`getFirstAsync ${source}`);
      return fake.hangLoad ? new Promise(() => undefined) : Promise.resolve({ 'count(*)': 1 });
    },
    interruptSync: () => {
      fake.calls.push('interruptSync');
    },
    closeAsync: () => {
      fake.calls.push('closeAsync');
      return fake.closeError === null ? Promise.resolve() : Promise.reject(fake.closeError);
    },
    closeSync: () => {
      fake.calls.push('closeSync');
      if (fake.closeError !== null) throw fake.closeError;
    },
  });
  return {
    openDatabaseAsync: (name: string, options: unknown, directory?: string) => {
      fake.calls.push(`openDatabaseAsync ${name} ${JSON.stringify(options)} ${directory}`);
      return Promise.resolve(client(name));
    },
    openDatabaseSync: (name: string, options: unknown, directory?: string) => {
      fake.calls.push(`openDatabaseSync ${name} ${JSON.stringify(options)} ${String(directory)}`);
      return client(name);
    },
  };
});

jest.mock('drizzle-orm/expo-sqlite', () => {
  const { __fake: fake } = jest.requireMock<{ __fake: FakePlatform }>('expo-file-system');
  return {
    drizzle: (client: { name: string }) => {
      if (fake.drizzleError !== null) throw fake.drizzleError;
      return { drizzleOn: client.name };
    },
  };
});

const fake = jest.requireMock<{ __fake: FakePlatform }>('expo-file-system').__fake;

/** `length` bytes 0, 1, 2, … */
const bytesOf = (length: number): Uint8Array =>
  Uint8Array.from({ length }, (_, index) => index % 256);

beforeEach(() => {
  fake.calls.length = 0;
  fake.bytes = bytesOf(4096);
  fake.readChunk = Number.MAX_SAFE_INTEGER;
  fake.readError = null;
  fake.hangLoad = false;
  fake.drizzleError = null;
  fake.closeError = null;
});

describe('readDatabaseHeader', () => {
  it('reads the first 100 bytes read-only and closes the handle', async () => {
    const header = await readDatabaseHeader('/doc/backup work/home.db');

    expect(header).toEqual(bytesOf(100));
    expect(fake.calls).toEqual([
      'File.open file:///doc/backup%20work/home.db r',
      'readBytes 100',
      'FileHandle.close',
    ]);
  });

  it('keeps reading until it has 100 bytes', async () => {
    fake.readChunk = 40;

    const header = await readDatabaseHeader('/doc/home.db');

    expect(header).toEqual(bytesOf(100));
    expect(fake.calls.filter((call) => call.startsWith('readBytes'))).toEqual([
      'readBytes 100',
      'readBytes 60',
      'readBytes 20',
    ]);
  });

  it('returns fewer bytes for a shorter file', async () => {
    fake.bytes = bytesOf(30);

    expect(await readDatabaseHeader('/doc/home.db')).toEqual(bytesOf(30));
  });

  it('returns no bytes for an empty file', async () => {
    fake.bytes = new Uint8Array();

    expect(await readDatabaseHeader('/doc/home.db')).toEqual(new Uint8Array());
  });

  it('closes the handle when a read fails', async () => {
    const readError = new Error('EIO');
    fake.readError = readError;

    await expect(readDatabaseHeader('/doc/home.db')).rejects.toBe(readError);
    expect(fake.calls.at(-1)).toBe('FileHandle.close');
  });
});

describe('createExpoOpenCheckCopy', () => {
  it('reads the header, then opens a new connection by name and folder', async () => {
    const open = createExpoOpenCheckCopy({ onStuck: jest.fn() });

    const opened = await open('/doc/backup-work/home.db');

    expect(fake.calls).toEqual([
      'File.open file:///doc/backup-work/home.db r',
      'readBytes 100',
      'FileHandle.close',
      'openDatabaseAsync home.db {"useNewConnection":true} /doc/backup-work',
      'runAsync PRAGMA trusted_schema = OFF',
      'runAsync PRAGMA cell_size_check = ON',
      'getFirstAsync SELECT count(*) FROM sqlite_schema',
    ]);
    expect(opened.status).toBe('opened');
    if (opened.status !== 'opened') return;
    expect(opened.copy.header).toEqual(bytesOf(100));
    expect(opened.copy.db).toEqual({ drizzleOn: 'home.db' });
    await opened.copy.close();
    expect(fake.calls.at(-1)).toBe('closeAsync');
  });

  it.each(['%', '#', '?'])(
    'rejects a path with %s before it reads the header or opens anything',
    async (character) => {
      const open = createExpoOpenCheckCopy({ onStuck: jest.fn() });
      const path = `/doc/backup${character}work/home.db`;

      await expect(open(path)).rejects.toBeInstanceOf(UnsupportedCheckCopyPathError);
      expect(fake.calls).toEqual([]);
    },
  );

  it('names the path error by code, without the path', () => {
    const error = new UnsupportedCheckCopyPathError();

    expect(error.code).toBe('unsupportedCheckCopyPath');
    expect(error.message).not.toContain('/');
  });

  it('closes the connection and rethrows when Drizzle cannot wrap it', async () => {
    const drizzleError = new Error('drizzle failed');
    fake.drizzleError = drizzleError;

    await expect(createExpoOpenCheckCopy({ onStuck: jest.fn() })('/doc/home.db')).rejects.toBe(
      drizzleError,
    );
    expect(fake.calls.slice(-2)).toEqual([
      'openDatabaseAsync home.db {"useNewConnection":true} /doc',
      'closeAsync',
    ]);
  });

  it('rethrows the Drizzle error when the close after it fails too', async () => {
    const drizzleError = new Error('drizzle failed');
    fake.drizzleError = drizzleError;
    fake.closeError = new Error('close failed');

    await expect(createExpoOpenCheckCopy({ onStuck: jest.fn() })('/doc/home.db')).rejects.toBe(
      drizzleError,
    );
    expect(fake.calls.at(-1)).toBe('closeAsync');
  });

  it('calls `onNotClosed` when a connection could not be closed, wrapped or not', async () => {
    const onNotClosed = jest.fn();
    const open = createExpoOpenCheckCopy({ onStuck: jest.fn(), onNotClosed });
    const opened = await open('/doc/home.db');
    if (opened.status !== 'opened') throw new Error('expected an opened copy');
    fake.closeError = new Error('close failed');

    await expect(opened.copy.close()).rejects.toBe(fake.closeError);
    expect(onNotClosed).toHaveBeenCalledTimes(1);

    fake.drizzleError = new Error('drizzle failed');
    await expect(open('/doc/home.db')).rejects.toBe(fake.drizzleError);
    expect(onNotClosed).toHaveBeenCalledTimes(2);
  });

  it('passes the timing and `onStuck` on', async () => {
    jest.useFakeTimers();
    try {
      fake.hangLoad = true;
      const onStuck = jest.fn();
      const timing = { schemaLoadTimeoutMs: 20, interruptIntervalMs: 5, gracePeriodMs: 50 };
      void createExpoOpenCheckCopy({ onStuck, timing })('/doc/backup-work/home.db');

      await jest.advanceTimersByTimeAsync(20 + 50);

      expect(onStuck).toHaveBeenCalledTimes(1);
      expect(fake.calls.filter((call) => call === 'interruptSync')).toHaveLength(11);
      expect(fake.calls).not.toContain('closeAsync');
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('openExpoScratchDatabase', () => {
  it('opens a new in-memory connection and closes it synchronously', () => {
    const scratch = openExpoScratchDatabase();

    expect(fake.calls).toEqual(['openDatabaseSync :memory: {"useNewConnection":true} undefined']);
    expect(scratch.db).toEqual({ drizzleOn: ':memory:' });
    scratch.close();
    expect(fake.calls.at(-1)).toBe('closeSync');
  });

  it('closes the connection and rethrows when Drizzle cannot wrap it', () => {
    const drizzleError = new Error('drizzle failed');
    fake.drizzleError = drizzleError;

    expect(() => openExpoScratchDatabase()).toThrow(drizzleError);
    expect(fake.calls).toEqual([
      'openDatabaseSync :memory: {"useNewConnection":true} undefined',
      'closeSync',
    ]);
  });

  it('rethrows the Drizzle error when the close after it fails too', () => {
    const drizzleError = new Error('drizzle failed');
    fake.drizzleError = drizzleError;
    fake.closeError = new Error('close failed');

    expect(() => openExpoScratchDatabase()).toThrow(drizzleError);
    expect(fake.calls.at(-1)).toBe('closeSync');
  });
});
