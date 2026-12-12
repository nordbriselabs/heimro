import { afterEach, describe, expect, it } from '@jest/globals';

import { createDataLock } from '../../../services/backup/data-lock';
import {
  appCaptureLock,
  createCaptureLock,
  type CaptureLockScope,
} from '../../../services/photos/capture-lock';

/** A promise the test settles by hand. */
function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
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

describe('createCaptureLock', () => {
  it('is free before any operation', () => {
    expect(createCaptureLock().isBusy()).toBe(false);
  });

  it('runs one operation at a time, in the order they asked, and the waiter never fails', async () => {
    const lock = createCaptureLock();
    const log: string[] = [];
    const processing = deferred<string>();

    const first = lock.runExclusive(async () => {
      log.push('processing started');
      const value = await processing.promise;
      log.push('processing ended');
      return value;
    });
    const second = lock.runExclusive(async () => {
      log.push('step 1a');
      return 'emptied';
    });
    await flush();

    // Step 1a waits while the processing phase holds the lock.
    expect(log).toEqual(['processing started']);
    expect(lock.isBusy()).toBe(true);

    processing.resolve('processed');

    await expect(first).resolves.toBe('processed');
    await expect(second).resolves.toBe('emptied');
    expect(log).toEqual(['processing started', 'processing ended', 'step 1a']);
    expect(lock.isBusy()).toBe(false);
  });

  it('releases the lock after a failed operation and passes its error on', async () => {
    const lock = createCaptureLock();
    const error = new Error('processing failed');

    const failed = lock.runExclusive(() => Promise.reject(error));
    const next = lock.runExclusive(async () => 'ran');

    await expect(failed).rejects.toBe(error);
    await expect(next).resolves.toBe('ran');
    expect(lock.isBusy()).toBe(false);
  });

  it('releases the lock after an operation that throws synchronously', async () => {
    const lock = createCaptureLock();
    const error = new Error('thrown at once');

    const failed = lock.runExclusive(() => {
      throw error;
    });

    await expect(failed).rejects.toBe(error);
    expect(lock.isBusy()).toBe(false);
  });

  it('cannot deadlock with the data lock when it is taken second (lock order)', async () => {
    const dataLock = createDataLock();
    const captureLock = createCaptureLock();
    const log: string[] = [];
    const processing = deferred<void>();

    // A capture holds the capture lock and never asks for the data lock.
    const capture = captureLock.runExclusive(async () => {
      log.push('capture holds capture lock');
      await processing.promise;
      log.push('capture done');
    });
    // Step 1a: data lock first, then the capture lock.
    const stepWithBoth = dataLock.runExclusive(
      () =>
        captureLock.runExclusive(async () => {
          log.push('step 1a holds both');
        }),
      { blocksWrites: false },
    );
    // A backup behind it on the data lock.
    const backup = dataLock.runExclusive(
      async () => {
        log.push('backup');
      },
      { blocksWrites: false },
    );
    await flush();
    expect(log).toEqual(['capture holds capture lock']);

    processing.resolve();
    await Promise.all([capture, stepWithBoth, backup]);

    expect(log).toEqual([
      'capture holds capture lock',
      'capture done',
      'step 1a holds both',
      'backup',
    ]);
    expect(dataLock.isBusy()).toBe(false);
    expect(captureLock.isBusy()).toBe(false);
  });
});

describe('appCaptureLock', () => {
  afterEach(() => {
    delete globalThis.__nordbriseWalloryCaptureLock;
  });

  it('creates one lock per scope and returns it on every call', () => {
    const scope: CaptureLockScope = {};

    const lock = appCaptureLock(scope);

    expect(appCaptureLock(scope)).toBe(lock);
    expect(scope.__nordbriseWalloryCaptureLock).toBe(lock);
    expect(appCaptureLock({})).not.toBe(lock);
  });

  it('keeps the lock in globalThis by default, so Fast Refresh does not reset it', () => {
    const lock = appCaptureLock();

    expect(globalThis.__nordbriseWalloryCaptureLock).toBe(lock);
    expect(appCaptureLock()).toBe(lock);
  });
});
