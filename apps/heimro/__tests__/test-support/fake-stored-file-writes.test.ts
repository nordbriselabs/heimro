import { describe, expect, it } from '@jest/globals';

import { createFakeFileStat } from '../../test-support/fake-file-stat';
import {
  createFakeStoredFileWrites,
  FakeEntryExistsError,
  FakeSourceRefusedError,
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

  describe('copyNewFile', () => {
    it('copies a file with its size, text and written bytes, and leaves the source', async () => {
      const tree = createFakeFileStat();
      tree.addDirectory('/real');
      tree.addSymlink('/linked', '/real');
      tree.addTextFile('/real/text', 'abc');
      const writes = createFakeStoredFileWrites(tree);
      await writes.writeNewFile('/real/bytes', new Uint8Array([1, 2]));

      // A link in a parent folder is followed, as by the real call (ADR-0040 §2 step 1).
      await writes.copyNewFile('/linked/text', '/linked/text-copy', 3);
      await writes.copyNewFile('/real/bytes', '/real/bytes-copy', 2);

      expect(tree.textAt('/real/text-copy')).toBe('abc');
      expect(tree.textAt('/real/text')).toBe('abc');
      expect(writes.written.has('/linked/text-copy')).toBe(false);
      expect(tree.lstat('/real/bytes-copy')).toEqual({ type: 'file', size: 2 });
      expect(Array.from(writes.written.get('/real/bytes-copy') ?? [])).toEqual([1, 2]);
      expect(writes.calls).toEqual([
        'writeNewFile /real/bytes',
        'copyNewFile /linked/text /linked/text-copy 3',
        'copyNewFile /real/bytes /real/bytes-copy 2',
      ]);
    });

    it.each([
      ['a file', '/d/file', { type: 'file', size: 9 }],
      ['a folder', '/d/folder', { type: 'directory' }],
      ['a link', '/d/link', { type: 'symlink' }],
      ['a dangling link', '/d/dangling', { type: 'symlink' }],
    ])('rejects at %s as the destination and leaves it', async (_name, destination, entry) => {
      const tree = createFakeFileStat();
      tree.addFile('/d/source', 3);
      tree.addFile('/d/file', 9);
      tree.addDirectory('/d/folder');
      tree.addSymlink('/d/link', '/d/file');
      tree.addSymlink('/d/dangling', '/d/nowhere');
      const writes = createFakeStoredFileWrites(tree);

      await expect(writes.copyNewFile('/d/source', destination, 3)).rejects.toBeInstanceOf(
        FakeEntryExistsError,
      );

      expect(tree.lstat(destination)).toEqual(entry);
      expect(tree.lstat('/d/file')).toEqual({ type: 'file', size: 9 });
      expect(tree.lstat('/d/nowhere')).toBeNull();
    });

    it.each([
      ['a missing source', '/d/missing', 3, 'ENOENT'],
      ['a link as the source', '/d/link', 3, 'ELOOP'],
      ['a folder as the source', '/d', 3, 'NotRegularFile'],
      ['a source shorter than the size', '/d/source', 4, 'SizeMismatch'],
      ['a source longer than the size', '/d/source', 2, 'SizeMismatch'],
    ])('rejects %s and creates nothing', async (_name, source, size, diagnostic) => {
      const tree = createFakeFileStat();
      tree.addFile('/d/source', 3);
      tree.addSymlink('/d/link', '/d/source');
      const writes = createFakeStoredFileWrites(tree);

      const error: unknown = await writes
        .copyNewFile(source, '/d/copy', size)
        .catch((thrown: unknown) => thrown);

      expect(error).toBeInstanceOf(FakeSourceRefusedError);
      expect(error).toMatchObject({ diagnostic });
      expect((error as Error).message).not.toContain('/');
      expect(tree.lstat('/d/copy')).toBeNull();
    });

    it('fails a copy with or without a partial file and shortens one on demand', async () => {
      const tree = createFakeFileStat();
      tree.addFile('/source', 4);
      const writes = createFakeStoredFileWrites(tree);
      const error = new Error('EIO');
      const hooked: string[] = [];
      writes.onWrite((path) => hooked.push(path));

      writes.failNextWrite(error, 2);
      await expect(writes.copyNewFile('/source', '/a', 4)).rejects.toBe(error);
      writes.failNextWrite(error);
      await expect(writes.copyNewFile('/source', '/b', 4)).rejects.toBe(error);
      writes.shortenNextWrite(1);
      await writes.copyNewFile('/source', '/c', 4);

      expect(tree.lstat('/a')).toEqual({ type: 'file', size: 2 });
      expect(tree.lstat('/b')).toBeNull();
      expect(tree.lstat('/c')).toEqual({ type: 'file', size: 1 });
      expect(hooked).toEqual(['/a', '/b', '/c']);
    });
  });
});
