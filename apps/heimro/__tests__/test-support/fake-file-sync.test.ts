import { describe, expect, it } from '@jest/globals';

import { createFakeFileSync } from '../../test-support/fake-file-sync';

describe('createFakeFileSync', () => {
  it('resolves and records every call by default', async () => {
    const sync = createFakeFileSync();
    const seen: string[] = [];
    sync.onCall((call) => seen.push(call.filePath));

    await expect(sync.syncToStorage('/d/files/a', '/d', 3)).resolves.toBeUndefined();

    expect(sync.calls).toEqual([{ filePath: '/d/files/a', topDirectory: '/d', expectedSize: 3 }]);
    expect(seen).toEqual(['/d/files/a']);
  });

  it('rejects the next call on demand, then resolves again', async () => {
    const sync = createFakeFileSync();
    const error = new Error('EIO');
    sync.rejectNext(error);

    await expect(sync.syncToStorage('/d/a', '/d', 1)).rejects.toBe(error);
    await expect(sync.syncToStorage('/d/a', '/d', 1)).resolves.toBeUndefined();
  });

  it('holds a call open until the test resolves or rejects it', async () => {
    const sync = createFakeFileSync();
    const first = sync.holdNext();
    const second = sync.holdNext();

    const firstCall = sync.syncToStorage('/d/a', '/d', 1);
    await first.called;
    const secondCall = sync.syncToStorage('/d/b', '/d', 1);
    await second.called;

    const error = new Error('EIO');
    second.reject(error);
    first.resolve();

    await expect(firstCall).resolves.toBeUndefined();
    await expect(secondCall).rejects.toBe(error);
  });
});
