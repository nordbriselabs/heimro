import { describe, expect, it } from '@jest/globals';
import { ZIP_READ_CHUNK_BYTES } from '@nordbrise/home-core';

import {
  digestFile,
  FileTruncatedError,
  InvalidFileHandleError,
  readFileChunks,
  type ReadableFileHandle,
} from '../../../services/backup/file-digest';
import { createNobleSha256, type CreateSha256 } from '../../../services/backup/sha256';

const ascii = (text: string): Uint8Array => Uint8Array.from(text, (char) => char.charCodeAt(0));

/** How the fake answers one read: by default up to `length` bytes of its data. */
type ReadOverride = (offset: number, length: number) => Uint8Array | undefined;

interface FakeHandle extends ReadableFileHandle {
  /** The `length` of every `readBytes` call, in order. */
  readonly requested: number[];
}

/**
 * A `FileHandle` stand-in over `data`. It starts at a non-zero offset, so a read that does not
 * seek to byte 0 first is caught. `size` defaults to the data's length.
 */
function fakeHandle(
  data: Uint8Array,
  options: { size?: number | null; override?: ReadOverride } = {},
): FakeHandle {
  const requested: number[] = [];
  const handle: FakeHandle = {
    requested,
    offset: 3,
    size: options.size === undefined ? data.length : options.size,
    readBytes: (length) => {
      requested.push(length);
      const start = handle.offset ?? 0;
      const chunk = options.override?.(start, length) ?? data.slice(start, start + length);
      handle.offset = start + chunk.length;
      return Promise.resolve(Uint8Array.from(chunk));
    },
  };
  return handle;
}

/** A fake SHA-256 that records the chunks it was given. */
function recordingSha256(): { create: CreateSha256; chunks: Uint8Array[] } {
  const chunks: Uint8Array[] = [];
  return {
    chunks,
    create: () => ({
      update: (chunk) => {
        chunks.push(Uint8Array.from(chunk));
      },
      digestHex: () => `fake:${chunks.length}`,
    }),
  };
}

function sha256Of(data: Uint8Array): string {
  const hash = createNobleSha256();
  hash.update(data);
  return hash.digestHex();
}

async function collect(handle: ReadableFileHandle): Promise<{ read: number; chunks: number[] }> {
  const chunks: number[] = [];
  const read = await readFileChunks(handle, (chunk) => {
    chunks.push(chunk.length);
  });
  return { read, chunks };
}

describe('readFileChunks', () => {
  it('reads the whole file from byte 0 in reads of at most 1 MiB', async () => {
    const data = new Uint8Array(2 * ZIP_READ_CHUNK_BYTES + 5).map((_, index) => index % 251);
    const handle = fakeHandle(data);
    const received: Uint8Array[] = [];

    const read = await readFileChunks(handle, (chunk) => {
      received.push(chunk);
    });

    expect(read).toBe(data.length);
    expect(handle.requested).toEqual([ZIP_READ_CHUNK_BYTES, ZIP_READ_CHUNK_BYTES, 5]);
    expect(Uint8Array.from(received.flatMap((chunk) => [...chunk]))).toEqual(data);
  });

  it('waits for a chunk handler that returns a promise before the next read', async () => {
    const handle = fakeHandle(ascii('0123456789'), {
      override: (offset, length) => ascii('0123456789').slice(offset, offset + Math.min(length, 4)),
    });
    const events: string[] = [];
    const read = await readFileChunks(handle, async (chunk) => {
      events.push(`start ${chunk.length} after ${handle.requested.length} reads`);
      await Promise.resolve();
      events.push(`done ${chunk.length}`);
    });

    expect(read).toBe(10);
    expect(events).toEqual([
      'start 4 after 1 reads',
      'done 4',
      'start 4 after 2 reads',
      'done 4',
      'start 2 after 3 reads',
      'done 2',
    ]);
  });

  it('reads nothing for an empty file', async () => {
    const handle = fakeHandle(new Uint8Array(0));
    expect(await collect(handle)).toEqual({ read: 0, chunks: [] });
    expect(handle.requested).toEqual([]);
  });

  it('keeps reading after a short read until the size is reached', async () => {
    const data = ascii('0123456789');
    const handle = fakeHandle(data, {
      override: (offset, length) => data.slice(offset, offset + Math.min(length, 4)),
    });

    expect(await collect(handle)).toEqual({ read: 10, chunks: [4, 4, 2] });
    expect(handle.requested).toEqual([10, 6, 2]);
  });

  it('stops at the size taken at the start, even if the file has more bytes', async () => {
    const handle = fakeHandle(ascii('0123456789'), { size: 4 });
    expect(await collect(handle)).toEqual({ read: 4, chunks: [4] });
  });

  it('throws FileTruncatedError when a read returns no bytes before the size', async () => {
    const handle = fakeHandle(ascii('0123'), { size: 10 });
    const chunks: number[] = [];

    const reading = readFileChunks(handle, (chunk) => {
      chunks.push(chunk.length);
    });

    await expect(reading).rejects.toThrow(FileTruncatedError);
    await expect(reading).rejects.toMatchObject({ code: 'fileTruncated' });
    expect(chunks).toEqual([4]);
  });

  it('throws InvalidFileHandleError when a read returns more than asked for', async () => {
    const handle = fakeHandle(ascii('0123'), { override: () => ascii('01234') });
    await expect(collect(handle)).rejects.toThrow(InvalidFileHandleError);
  });

  it.each([null, -1, 1.5, Number.MAX_SAFE_INTEGER + 1])(
    'throws InvalidFileHandleError for the size %p without reading',
    async (size) => {
      const handle = fakeHandle(ascii('0123'), { size });
      await expect(collect(handle)).rejects.toMatchObject({ code: 'invalidFileHandle' });
      expect(handle.requested).toEqual([]);
    },
  );

  it('passes a read error on unchanged', async () => {
    const failure = new Error('EIO');
    const handle: ReadableFileHandle = {
      offset: 0,
      size: 4,
      readBytes: () => Promise.reject(failure),
    };
    await expect(collect(handle)).rejects.toBe(failure);
  });
});

describe('digestFile', () => {
  it('returns size, SHA-256 and CRC-32 for known test vectors', async () => {
    expect(await digestFile(fakeHandle(ascii('123456789')), createNobleSha256)).toEqual({
      size: 9,
      sha256: '15e2b0d3c33891ebb0f1ef609ec419420c20e320ce94c65fbc8c3312448eb225',
      crc32: 0xcbf43926,
    });
    expect(await digestFile(fakeHandle(new Uint8Array(0)), createNobleSha256)).toEqual({
      size: 0,
      sha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
      crc32: 0,
    });
  });

  it('feeds every chunk once, in order, to one hash over several reads', async () => {
    const data = new Uint8Array(ZIP_READ_CHUNK_BYTES + 3).map((_, index) => index % 7);
    const sha256 = recordingSha256();

    const digest = await digestFile(fakeHandle(data), sha256.create);

    expect(digest.size).toBe(data.length);
    expect(digest.sha256).toBe('fake:2');
    expect(sha256.chunks.map((chunk) => chunk.length)).toEqual([ZIP_READ_CHUNK_BYTES, 3]);
    expect(Uint8Array.from(sha256.chunks.flatMap((chunk) => [...chunk]))).toEqual(data);
  });

  it('gives the digests of the whole file when it is read in many chunks', async () => {
    const data = new Uint8Array(2 * ZIP_READ_CHUNK_BYTES + 17).map((_, index) => index % 253);
    const whole = await digestFile(fakeHandle(data), createNobleSha256);
    const shortReads = await digestFile(
      fakeHandle(data, {
        override: (offset, length) => data.slice(offset, offset + Math.ceil(length / 2)),
      }),
      createNobleSha256,
    );
    expect(shortReads).toEqual(whole);
    expect(whole.sha256).toBe(sha256Of(data));
  });

  it('passes FileTruncatedError on', async () => {
    await expect(
      digestFile(fakeHandle(ascii('01'), { size: 3 }), createNobleSha256),
    ).rejects.toThrow(FileTruncatedError);
  });
});
