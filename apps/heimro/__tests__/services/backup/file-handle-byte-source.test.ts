import { describe, expect, it } from '@jest/globals';

import {
  InvalidFileHandleError,
  type ReadableFileHandle,
} from '../../../services/backup/file-digest';
import { createFileHandleByteSource } from '../../../services/backup/file-handle-byte-source';

/** A fake handle over `data` that records the offset of every read, as expo's would move it. */
function handleOver(data: Uint8Array) {
  const reads: [offset: number | null, length: number][] = [];
  const handle: ReadableFileHandle = {
    offset: 0,
    size: data.length,
    readBytes: (length) => {
      reads.push([handle.offset, length]);
      const start = handle.offset ?? 0;
      const chunk = data.slice(start, start + length);
      handle.offset = start + chunk.length;
      return Promise.resolve(chunk);
    },
  };
  return { handle, reads };
}

describe('createFileHandleByteSource', () => {
  it('takes the size from the handle', () => {
    const { handle } = handleOver(new Uint8Array(5));
    expect(createFileHandleByteSource(handle).size).toBe(5);
  });

  it('reads from the offset asked for, in any order', async () => {
    const { handle, reads } = handleOver(Uint8Array.from([1, 2, 3, 4, 5]));
    const source = createFileHandleByteSource(handle);

    await expect(source.read(3, 10)).resolves.toEqual(Uint8Array.from([4, 5]));
    await expect(source.read(0, 2)).resolves.toEqual(Uint8Array.from([1, 2]));
    await expect(source.read(5, 1)).resolves.toEqual(new Uint8Array(0));
    expect(reads).toEqual([
      [3, 10],
      [0, 2],
      [5, 1],
    ]);
  });

  it('passes a read error on unchanged', async () => {
    const failure = new Error('EIO');
    const handle: ReadableFileHandle = {
      offset: 0,
      size: 1,
      readBytes: () => Promise.reject(failure),
    };
    await expect(createFileHandleByteSource(handle).read(0, 1)).rejects.toBe(failure);
  });

  it.each([null, -1, 1.5, Number.MAX_SAFE_INTEGER + 1])(
    'refuses a handle whose size is %p (closed or broken)',
    (size) => {
      const handle: ReadableFileHandle = {
        offset: 0,
        size,
        readBytes: () => Promise.resolve(new Uint8Array(0)),
      };
      expect(() => createFileHandleByteSource(handle)).toThrow(InvalidFileHandleError);
    },
  );
});
