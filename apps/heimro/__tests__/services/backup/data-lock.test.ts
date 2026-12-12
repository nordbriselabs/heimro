import { afterEach, describe, expect, it } from '@jest/globals';

import {
  appDataLock,
  createDataLock,
  type DataLockScope,
} from '../../../services/backup/data-lock';

/** A promise the test settles by hand. */
function deferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
} {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

/** Lets every queued promise callback run. */
async function flush(): Promise<void> {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
}

/** How a backup or housekeeping holds the lock. */
const NOT_BLOCKING = { blocksWrites: false } as const;

describe('createDataLock', () => {
  it('runs one operation at a time, in the order they asked', async () => {
    const lock = createDataLock();
    const log: string[] = [];
    const backup = deferred<string>();

    const first = lock.runExclusive(async () => {
      log.push('backup started');
      const value = await backup.promise;
      log.push('backup ended');
      return value;
    }, NOT_BLOCKING);
    const second = lock.runExclusive(async () => {
      log.push('purge started');
      return 'purged';
    }, NOT_BLOCKING);
    await flush();

    // The purge waits while the backup holds the lock.
    expect(log).toEqual(['backup started']);
    expect(lock.isBusy()).toBe(true);

    backup.resolve('backed up');

    await expect(first).resolves.toBe('backed up');
    await expect(second).resolves.toBe('purged');
    expect(log).toEqual(['backup started', 'backup ended', 'purge started']);
    expect(lock.isBusy()).toBe(false);
  });

  it('releases the lock after a failed operation and passes its error on', async () => {
    const lock = createDataLock();
    const error = new Error('backup failed');

    const failed = lock.runExclusive(() => Promise.reject(error), NOT_BLOCKING);
    const next = lock.runExclusive(async () => 'ran', NOT_BLOCKING);

    await expect(failed).rejects.toBe(error);
    await expect(next).resolves.toBe('ran');
    expect(lock.isBusy()).toBe(false);
  });

  it('is free before any operation and blocks no writes', () => {
    const lock = createDataLock();

    expect(lock.isBusy()).toBe(false);
    expect(lock.writesBlocked()).toBe(false);
  });

  it('blocks writes only while a blocking operation runs, not while it waits (R0)', async () => {
    const lock = createDataLock();
    const backup = deferred<void>();
    const restore = deferred<void>();
    let restoreStarted = false;

    const first = lock.runExclusive(() => backup.promise, NOT_BLOCKING);
    const second = lock.runExclusive(
      async () => {
        restoreStarted = true;
        await restore.promise;
      },
      { blocksWrites: true },
    );
    await flush();

    // The restore waits behind the backup; the backup does not block writes.
    expect(restoreStarted).toBe(false);
    expect(lock.writesBlocked()).toBe(false);

    backup.resolve();
    await first;
    await flush();

    expect(restoreStarted).toBe(true);
    expect(lock.writesBlocked()).toBe(true);

    restore.resolve();
    await second;

    expect(lock.writesBlocked()).toBe(false);
  });

  it('frees writes again after a blocking operation failed', async () => {
    const lock = createDataLock();
    const error = new Error('restore failed');

    await expect(
      lock.runExclusive(() => Promise.reject(error), { blocksWrites: true }),
    ).rejects.toBe(error);

    expect(lock.writesBlocked()).toBe(false);
    expect(lock.isBusy()).toBe(false);
  });
});

describe('appDataLock', () => {
  afterEach(() => {
    globalThis.__nordbriseWalloryDataLock = undefined;
  });

  it('returns the same lock on every call within one scope', () => {
    const scope: DataLockScope = {};

    expect(appDataLock(scope)).toBe(appDataLock(scope));
    expect(appDataLock(scope)).not.toBe(appDataLock({}));
  });

  it('lives on globalThis by default, so a re-imported module finds the held lock', () => {
    const lock = appDataLock();

    expect(globalThis.__nordbriseWalloryDataLock).toBe(lock);
    expect(appDataLock()).toBe(lock);
  });
});
