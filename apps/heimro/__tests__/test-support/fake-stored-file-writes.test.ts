import { describe, expect, it } from '@jest/globals';

import { createFakeFileStat } from '../../test-support/fake-file-stat';
import {
  createFakeStoredFileWrites,
  FakeEntryExistsError,
} from '../../test-support/fake-stored-file-writes';

describe('createFakeStoredFileWrites', () => {
  it('creates a folder and a file in the fake tree and records the bytes', async () => {
    const tree = createFakeFileStat();
    const writes = createFakeStoredFileWrites(tree);

    writes.createDirectory('/d');
    await writes.writeNewFile('/d/a', new Uint8Array([1, 2, 3]));

    expect(tree.lstat('/d')).toEqual({ type: 'directory' });
    expect(tree.lstat('/d/a')).toEqual({ type: 'file', size: 3 });
    expect(Array.from(writes.written.get('/d/a') ?? [])).toEqual([1, 2, 3]);
    expect(writes.calls).toEqual(['createDirectory /d', 'writeNewFile /d/a']);
  });

  it('is exclusive: an entry already there makes both calls fail', async () => {
    const tree = createFakeFileStat();
    tree.addFile('/d/a', 1);
    const writes = createFakeStoredFileWrites(tree);

    expect(() => writes.createDirectory('/d')).toThrow(FakeEntryExistsError);
    await expect(writes.writeNewFile('/d/a', new Uint8Array([9]))).rejects.toBeInstanceOf(
      FakeEntryExistsError,
    );
    expect(tree.lstat('/d/a')).toEqual({ type: 'file', size: 1 });
  });

  it('fails a write with or without a partial file, shortens one, and fails folders on demand', async () => {
    const tree = createFakeFileStat();
    const writes = createFakeStoredFileWrites(tree);
    const error = new Error('EIO');
    const hooked: string[] = [];
    writes.onWrite((path) => hooked.push(path));

    writes.failNextWrite(error, 2);
    await expect(writes.writeNewFile('/a', new Uint8Array(4))).rejects.toBe(error);
    writes.failNextWrite(error);
    await expect(writes.writeNewFile('/b', new Uint8Array(4))).rejects.toBe(error);
    writes.shortenNextWrite(1);
    await writes.writeNewFile('/c', new Uint8Array(4));
    writes.failCreateDirectory(error);

    expect(tree.lstat('/a')).toEqual({ type: 'file', size: 2 });
    expect(tree.lstat('/b')).toBeNull();
    expect(tree.lstat('/c')).toEqual({ type: 'file', size: 1 });
    expect(() => writes.createDirectory('/e')).toThrow(error);
    expect(hooked).toEqual(['/a', '/b', '/c']);
  });
});
