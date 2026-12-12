import { randomBytes } from 'node:crypto';
import { crc32 as zlibCrc32 } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { textBytes } from '../../testing/stored-zip';
import { crc32 } from './crc32';

describe('crc32', () => {
  it.each([
    ['', 0x00000000],
    ['a', 0xe8b7be43],
    ['123456789', 0xcbf43926],
    ['The quick brown fox jumps over the lazy dog', 0x414fa339],
  ])('gives the known CRC-32 of %j', (text, expected) => {
    expect(crc32(textBytes(text))).toBe(expected);
  });

  it('gives the CRC-32 of all 256 byte values and of random data as zlib does', () => {
    const everyByte = Uint8Array.from({ length: 256 }, (_, byte) => byte);
    const random = new Uint8Array(randomBytes(100_000));

    expect(crc32(everyByte)).toBe(zlibCrc32(everyByte));
    expect(crc32(random)).toBe(zlibCrc32(random));
  });

  it('continues a checksum chunk by chunk to the CRC-32 of the whole data', () => {
    const data = new Uint8Array(randomBytes(10_000));
    const chunkSizes = [1, 7, 4096, 0, 5000];

    let crc = 0;
    let start = 0;
    for (const size of chunkSizes) {
      crc = crc32(data.subarray(start, start + size), crc);
      start += size;
    }
    crc = crc32(data.subarray(start), crc);

    expect(crc).toBe(crc32(data));
  });

  it('returns an unsigned 32-bit integer for a checksum with the top bit set', () => {
    const result = crc32(textBytes('a'));

    expect(result).toBeGreaterThan(0x7fffffff);
    expect(Number.isSafeInteger(result)).toBe(true);
  });

  it('accepts every unsigned 32-bit value as the previous checksum', () => {
    expect(crc32(new Uint8Array(), 0xffffffff)).toBe(0xffffffff);
  });

  it.each([-1, 0x1_0000_0000, 1.5, Number.NaN])(
    'refuses %s as the previous checksum',
    (previous) => {
      expect(() => crc32(new Uint8Array(), previous)).toThrow(RangeError);
    },
  );
});
