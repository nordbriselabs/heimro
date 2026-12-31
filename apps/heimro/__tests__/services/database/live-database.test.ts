import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import {
  ensureDeviceId,
  runMigrations,
  type DeviceId,
  type MigratedDatabase,
} from '@nordbrise/home-core';
import { drizzle } from 'drizzle-orm/expo-sqlite';
import { getRandomValues } from 'expo-crypto';
import { openDatabaseSync } from 'expo-sqlite';

import { createDataLock } from '../../../services/backup/data-lock';
import {
  closeLiveDatabaseAfterRollbackFailed,
  createLiveDatabaseStartRetry,
  describeError,
  liveSyncDeps,
  startLiveDatabase,
} from '../../../services/database/live-database';

// No native module in Jest: each platform module is a fake. The home-core steps are mocked as in
// start-database.test.ts; here only the wiring counts.
jest.mock('@nordbrise/home-core', () => ({
  ...jest.requireActual<typeof import('@nordbrise/home-core')>('@nordbrise/home-core'),
  setUpConnection: jest.fn(),
  runMigrations: jest.fn(),
  ensureDeviceId: jest.fn(),
}));
jest.mock('expo-sqlite', () => ({ openDatabaseSync: jest.fn() }));
jest.mock('drizzle-orm/expo-sqlite', () => ({ drizzle: jest.fn() }));
jest.mock('expo-crypto', () => ({
  getRandomValues: jest.fn(<T extends Uint8Array>(bytes: T): T => bytes.fill(7)),
}));
jest.mock('expo-file-system', () => {
  const entries = new Map<string, boolean>([['file:///docs', true]]);
  class Entry {
    readonly uri: string;
    constructor(uri: string) {
      this.uri = uri;
    }
    get name(): string {
      return this.uri.slice(this.uri.lastIndexOf('/') + 1);
    }
  }
  class Directory extends Entry {
    list(): Entry[] {
      const folder = this.uri.replace(/\/$/, '');
      return [...entries.keys()]
        .filter((uri) => uri.slice(0, uri.lastIndexOf('/')) === folder)
        .map((uri) => new Entry(uri));
    }
    create(): void {
      entries.set(this.uri, true);
    }
  }
  return {
    Directory,
    File: Entry,
    Paths: {
      document: new Directory('file:///docs/'),
      info: (uri: string) => ({
        exists: entries.has(uri),
        isDirectory: entries.has(uri) ? true : null,
      }),
    },
  };
});

const DEVICE_ID = '017f22e2-79b0-7cc3-98c4-dc0c0c07398f' as DeviceId;
const client = {
  closeSync: jest.fn(),
  // A closed native connection throws, which is how the close is confirmed.
  isInTransactionSync: jest.fn((): boolean => {
    throw new Error('Access to closed resource');
  }),
};
const database = { fake: 'drizzle' };

describe('startLiveDatabase', () => {
  beforeEach(() => {
    globalThis.__nordbriseWalloryLiveDatabase = undefined;
    jest
      .mocked(openDatabaseSync)
      .mockReturnValue(client as unknown as ReturnType<typeof openDatabaseSync>);
    jest.mocked(drizzle).mockReturnValue(database as unknown as ReturnType<typeof drizzle>);
    jest.mocked(runMigrations).mockImplementation((db) => ({
      fromVersion: null,
      toVersion: 0,
      appliedVersions: [0],
      snapshotPath: null,
      database: db as MigratedDatabase,
    }));
    jest.mocked(ensureDeviceId).mockReturnValue(DEVICE_ID);
  });

  afterEach(() => {
    globalThis.__nordbriseWalloryLiveDatabase = undefined;
    jest.clearAllMocks();
    jest.restoreAllMocks();
  });

  it('opens home.db in <document>/data with default options and wraps it with Drizzle', () => {
    const status = startLiveDatabase();

    expect(openDatabaseSync).toHaveBeenCalledWith('home.db', undefined, '/docs/data');
    expect(jest.mocked(drizzle).mock.calls[0]?.[0]).toBe(client);
    expect(status).toEqual({ kind: 'ready', database, deviceId: DEVICE_ID, snapshotPath: null });
  });

  it('opens home.db only once, however often it is called', () => {
    const first = startLiveDatabase();

    expect(startLiveDatabase()).toBe(first);
    expect(openDatabaseSync).toHaveBeenCalledTimes(1);
  });

  it('retries from safe mode: closes the expo-sqlite connection, then opens home.db again', async () => {
    const events: string[] = [];
    client.closeSync.mockImplementation(() => events.push('closeSync'));
    jest.mocked(openDatabaseSync).mockImplementation(() => {
      events.push('openDatabaseSync');
      return client as unknown as ReturnType<typeof openDatabaseSync>;
    });
    const { DatabaseError } =
      jest.requireActual<typeof import('@nordbrise/home-core')>('@nordbrise/home-core');
    jest.mocked(ensureDeviceId).mockImplementationOnce(() => {
      throw new DatabaseError({ code: 'device-id-invalid' });
    });
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(startLiveDatabase()).toMatchObject({ kind: 'failed', restartRequired: false });

    const outcome = await createLiveDatabaseStartRetry(createDataLock())();

    expect(outcome).toEqual({ kind: 'retried', failure: null });
    expect(events).toEqual(['openDatabaseSync', 'closeSync', 'openDatabaseSync']);
    expect(openDatabaseSync).toHaveBeenLastCalledWith('home.db', undefined, '/docs/data');
    expect(startLiveDatabase()).toEqual({
      kind: 'ready',
      database,
      deviceId: DEVICE_ID,
      snapshotPath: null,
    });
  });

  it('closes the expo-sqlite connection after a failed ROLLBACK', () => {
    const { DatabaseError } =
      jest.requireActual<typeof import('@nordbrise/home-core')>('@nordbrise/home-core');
    jest.mocked(ensureDeviceId).mockImplementation(() => {
      throw new DatabaseError({ code: 'rollback-failed' }, { cleanupError: new Error('rollback') });
    });
    jest.spyOn(console, 'error').mockImplementation(() => undefined);

    expect(startLiveDatabase()).toMatchObject({ kind: 'failed', restartRequired: true });
    expect(client.closeSync).toHaveBeenCalledTimes(1);
  });

  it('closes the expo-sqlite connection after a repository call threw rollback-failed', async () => {
    const status = startLiveDatabase();
    if (status.kind !== 'ready') throw new Error('expected a ready start');

    closeLiveDatabaseAfterRollbackFailed(status.database);

    expect(client.closeSync).toHaveBeenCalledTimes(1);
    expect(startLiveDatabase()).toMatchObject({
      kind: 'failed',
      reason: 'rollback-failed',
      restartRequired: true,
    });
    // Safe mode's retry refuses to open home.db again: only a full restart helps.
    const outcome = await createLiveDatabaseStartRetry(createDataLock())();
    expect(outcome).toMatchObject({ kind: 'restart-required', cause: 'status-requires-restart' });
    expect(openDatabaseSync).toHaveBeenCalledTimes(1);
  });

  it('logs only the kind of a close that failed after rollback-failed', () => {
    const status = startLiveDatabase();
    if (status.kind !== 'ready') throw new Error('expected a ready start');
    client.closeSync.mockImplementationOnce(() => {
      throw new TypeError('close failed near secret value');
    });
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined);

    closeLiveDatabaseAfterRollbackFailed(status.database);

    expect(consoleError).toHaveBeenCalledWith(
      'Closing the database after a failed rollback failed',
      {
        name: 'RestoredConnectionNotClosedError',
      },
    );
    expect(JSON.stringify(consoleError.mock.calls)).not.toContain('secret');
  });

  it('never opens home.db again while the old connection still answers after closing', async () => {
    const { DatabaseError } =
      jest.requireActual<typeof import('@nordbrise/home-core')>('@nordbrise/home-core');
    jest.mocked(ensureDeviceId).mockImplementationOnce(() => {
      throw new DatabaseError({ code: 'device-id-invalid' });
    });
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    startLiveDatabase();
    client.isInTransactionSync.mockReturnValueOnce(false);

    const outcome = await createLiveDatabaseStartRetry(createDataLock())();

    expect(outcome).toMatchObject({ kind: 'restart-required', cause: 'close-failed' });
    expect(client.closeSync).toHaveBeenCalledTimes(1);
    expect(openDatabaseSync).toHaveBeenCalledTimes(1);
  });

  it('logs nothing for a failed close after rollback-failed in release builds', () => {
    const status = startLiveDatabase();
    if (status.kind !== 'ready') throw new Error('expected a ready start');
    client.closeSync.mockImplementationOnce(() => {
      throw new TypeError('close failed');
    });
    const scope = globalThis as unknown as { __DEV__: boolean };
    const wasDevelopment = scope.__DEV__;
    scope.__DEV__ = false;
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined);

    try {
      closeLiveDatabaseAfterRollbackFailed(status.database);
      expect(client.closeSync).toHaveBeenCalledTimes(1);
      expect(consoleError).not.toHaveBeenCalled();
    } finally {
      scope.__DEV__ = wasDevelopment;
    }
  });

  it('logs only the kind of a failure in development builds, never its message', () => {
    jest.mocked(openDatabaseSync).mockImplementation(() => {
      throw new TypeError('SQLITE_CORRUPT near secret row value');
    });
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined);

    expect(startLiveDatabase()).toMatchObject({ kind: 'failed', reason: 'unexpected' });
    expect(consoleError).toHaveBeenCalledWith('Database start reported an error', {
      name: 'TypeError',
    });
    expect(JSON.stringify(consoleError.mock.calls)).not.toContain('secret');
  });

  it('logs nothing in release builds: a driver message can name stored values', () => {
    const scope = globalThis as unknown as { __DEV__: boolean };
    const wasDevelopment = scope.__DEV__;
    scope.__DEV__ = false;
    jest.mocked(openDatabaseSync).mockImplementation(() => {
      throw new Error('cannot open');
    });
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined);

    try {
      expect(startLiveDatabase()).toMatchObject({ kind: 'failed', reason: 'unexpected' });
      expect(consoleError).not.toHaveBeenCalled();
    } finally {
      scope.__DEV__ = wasDevelopment;
    }
  });
});

describe('describeError', () => {
  const { DatabaseError } =
    jest.requireActual<typeof import('@nordbrise/home-core')>('@nordbrise/home-core');

  it('names code and reason of a DatabaseError', () => {
    const error = new DatabaseError({ code: 'snapshot-failed', reason: 'target-exists' });

    expect(describeError(error)).toEqual({
      name: 'DatabaseError',
      code: 'snapshot-failed',
      reason: 'target-exists',
    });
  });

  it('leaves out the reason of a DatabaseError without one', () => {
    expect(describeError(new DatabaseError({ code: 'device-id-invalid' }))).toEqual({
      name: 'DatabaseError',
      code: 'device-id-invalid',
    });
  });

  it('names a foreign error only Error: its name can hold a path', () => {
    const error = Object.assign(new Error('fake'), { name: '/var/secret/home.db' });

    expect(describeError(error)).toEqual({ name: 'Error' });
  });

  it('names only the type of a thrown value that is no Error', () => {
    expect(describeError('secret text')).toEqual({ name: 'string' });
  });
});

describe('liveSyncDeps', () => {
  it('generates UUID v7 from expo-crypto getRandomValues', () => {
    const id = liveSyncDeps.newId();

    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(getRandomValues).toHaveBeenCalled();
  });

  it('uses the system clock', () => {
    const before = Date.now();
    const now = liveSyncDeps.clock.now().getTime();

    expect(now).toBeGreaterThanOrEqual(before);
  });
});
