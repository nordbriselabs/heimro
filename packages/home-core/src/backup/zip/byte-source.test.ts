import { describe, expect, it } from 'vitest';
import { memorySource } from '../../testing/backup-archive';
import {
  equalBytes,
  InvalidZipSourceReadError,
  SequentialReader,
  ZIP_READ_CHUNK_BYTES,
  type ZipByteSource,
} from './byte-source';

const BYTES = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9]);

/** A source that records every read it is asked for. */
function recordingSource(bytes: Uint8Array): ZipByteSource & { readonly reads: number[][] } {
  const reads: number[][] = [];
  const inner = memorySource(bytes);
  return {
    reads,
    size: inner.size,
    read(offset, length) {
      reads.push([offset, length]);
      return inner.read(offset, length);
    },
  };
}

describe('SequentialReader', () => {
  it('reads front to back from the start offset, one chunk ahead', async () => {
    const source = recordingSource(BYTES);
    const reader = new SequentialReader(source, 2);

    expect([...(await reader.read(3))]).toEqual([3, 4, 5]);
    expect([...(await reader.read(10))]).toEqual([6, 7, 8, 9]);
    expect(reader.position).toBe(9);
    expect(await reader.read(1)).toHaveLength(0);
    expect(source.reads).toEqual([
      [2, ZIP_READ_CHUNK_BYTES],
      [9, ZIP_READ_CHUNK_BYTES],
    ]);
  });

  it('reads exactly across short reads of the source', async () => {
    const reader = new SequentialReader(memorySource(BYTES, { maxRead: 2 }));

    expect([...((await reader.readExactly(5)) ?? [])]).toEqual([1, 2, 3, 4, 5]);
    expect(reader.position).toBe(5);
    expect(await reader.readExactly(0)).toEqual(new Uint8Array(0));
  });

  it('returns null where the source ends before the bytes asked for', async () => {
    const reader = new SequentialReader(memorySource(BYTES));

    expect(await reader.readExactly(10)).toBeNull();
  });

  it('matches the next bytes against several parts, across short reads', async () => {
    const reader = new SequentialReader(memorySource(BYTES, { maxRead: 2 }));

    expect(
      await reader.matches([new Uint8Array([1, 2, 3]), new Uint8Array(), BYTES.slice(3)]),
    ).toBe(true);
    expect(reader.position).toBe(9);
  });

  it('does not match a differing byte or a source that ends first', async () => {
    const differing = new SequentialReader(memorySource(BYTES));
    const short = new SequentialReader(memorySource(BYTES));

    expect(await differing.matches([new Uint8Array([1, 2, 0])])).toBe(false);
    expect(await short.matches([BYTES, new Uint8Array([10])])).toBe(false);
  });

  it('throws if the source returns more than asked for', async () => {
    const source: ZipByteSource = {
      size: ZIP_READ_CHUNK_BYTES + 1,
      read: () => Promise.resolve(new Uint8Array(ZIP_READ_CHUNK_BYTES + 1)),
    };

    await expect(new SequentialReader(source).read(1)).rejects.toThrow(InvalidZipSourceReadError);
  });

  it('throws if the source returns no Uint8Array', async () => {
    const source = {
      size: 1,
      read: () => Promise.resolve([1] as unknown as Uint8Array),
    };

    await expect(new SequentialReader(source).read(1)).rejects.toMatchObject({
      code: 'invalidZipSourceRead',
    });
  });

  it('passes a read error of the source on unchanged', async () => {
    const error = new Error('EIO');
    const source: ZipByteSource = { size: 1, read: () => Promise.reject(error) };

    await expect(new SequentialReader(source).read(1)).rejects.toBe(error);
  });
});

describe('equalBytes', () => {
  it('compares length and every byte', () => {
    expect(equalBytes(new Uint8Array([1, 2]), new Uint8Array([1, 2]))).toBe(true);
    expect(equalBytes(new Uint8Array([1, 2]), new Uint8Array([1, 3]))).toBe(false);
    expect(equalBytes(new Uint8Array([1]), new Uint8Array([1, 2]))).toBe(false);
  });
});
