import { afterEach, describe, expect, it, vi } from 'vitest';
import { bundledMigrations } from '../migrations/bundle.generated';
import { runMigrations } from '../migrations/runner';
import { InvalidGeneratedDeviceIdError } from '../store/device-id';
import { openInMemoryDatabase, type InMemoryDatabase } from './in-memory-database';
import { openMigratedDatabase, type MigratedTestDatabase } from './migrated-database';

// The real runner, wrapped in a spy, so one test can make it report a run that stopped early.
vi.mock('../migrations/runner', async (importOriginal) => {
  const original = await importOriginal<typeof import('../migrations/runner')>();
  return { ...original, runMigrations: vi.fn(original.runMigrations) };
});

// The real opener, wrapped in a spy, so tests can reach the connection a failed call closed.
vi.mock('./in-memory-database', async (importOriginal) => {
  const original = await importOriginal<typeof import('./in-memory-database')>();
  return { ...original, openInMemoryDatabase: vi.fn(original.openInMemoryDatabase) };
});

/** The database the last `openMigratedDatabase` call opened. */
const lastOpened = (): InMemoryDatabase => {
  const result = vi.mocked(openInMemoryDatabase).mock.results.at(-1);
  if (result?.type !== 'return') throw new Error('openInMemoryDatabase was not called');
  return result.value;
};

const LOWERCASE_UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const SYNTHETIC_DEVICE_ID = '019a8f3c-5e2b-7d41-9c3a-2b7e4f1d6a80';

describe('openMigratedDatabase', () => {
  const opened: MigratedTestDatabase[] = [];
  const open = (...args: Parameters<typeof openMigratedDatabase>): MigratedTestDatabase => {
    const result = openMigratedDatabase(...args);
    opened.push(result);
    return result;
  };

  afterEach(() => {
    for (const { client } of opened.splice(0)) client.close();
  });

  it('migrates to the highest bundled version', () => {
    const { database } = open();

    expect(database.get('SELECT max(version) AS version FROM schema_migration')).toEqual({
      version: bundledMigrations.at(-1)?.version,
    });
  });

  it('creates a UUID v7 device ID by default and stores it', () => {
    const { database, deviceId } = open();

    expect(deviceId).toMatch(LOWERCASE_UUID_V7);
    expect(database.all('SELECT key, value FROM device_local')).toEqual([
      { key: 'device_id', value: deviceId },
    ]);
  });

  it('uses the given generator for the device ID', () => {
    const newId = vi.fn(() => SYNTHETIC_DEVICE_ID);

    expect(open(newId).deviceId).toBe(SYNTHETIC_DEVICE_ID);
    expect(newId).toHaveBeenCalledOnce();
  });

  it('opens a separate database on every call', () => {
    const first = open();
    const second = open();

    expect(second.client).not.toBe(first.client);
    expect(second.deviceId).not.toBe(first.deviceId);
  });

  it('fails instead of handing out a database the run did not migrate to the end', () => {
    const runner = vi.mocked(runMigrations);
    runner.mockReturnValueOnce({
      fromVersion: null,
      toVersion: 0,
      appliedVersions: [0],
      snapshotPath: null,
      database: null,
    });

    expect(() => openMigratedDatabase()).toThrow('the bundled migrations did not run to the end');
    expect(lastOpened().$client.open).toBe(false);
  });

  it('closes the connection and rethrows when the migrations fail', () => {
    const failure = new Error('synthetic migration failure');
    vi.mocked(runMigrations).mockImplementationOnce(() => {
      throw failure;
    });

    expect(() => openMigratedDatabase()).toThrow(failure);
    expect(lastOpened().$client.open).toBe(false);
  });

  it('closes the connection and rethrows when creating the device ID fails', () => {
    expect(() => openMigratedDatabase(() => 'not-a-uuid')).toThrow(InvalidGeneratedDeviceIdError);
    expect(lastOpened().$client.open).toBe(false);
  });

  it('throws both errors when closing after a failure fails too', () => {
    const failure = new Error('synthetic migration failure');
    const closeFailure = new Error('synthetic close failure');
    vi.mocked(runMigrations).mockImplementationOnce(() => {
      const client = lastOpened().$client;
      const close = client.close.bind(client);
      vi.spyOn(client, 'close').mockImplementationOnce(() => {
        close();
        throw closeFailure;
      });
      throw failure;
    });

    let thrown: unknown;
    try {
      openMigratedDatabase();
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(AggregateError);
    expect(thrown).toMatchObject({ errors: [failure, closeFailure] });
    expect(lastOpened().$client.open).toBe(false);
  });
});
