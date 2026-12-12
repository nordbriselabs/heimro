import { describe, expect, it } from '@jest/globals';

import { createNobleSha256 } from '../../../services/backup/sha256';

const ascii = (text: string): Uint8Array => Uint8Array.from(text, (char) => char.charCodeAt(0));

function digestOf(...chunks: Uint8Array[]): string {
  const hash = createNobleSha256();
  chunks.forEach((chunk) => hash.update(chunk));
  return hash.digestHex();
}

// Known answers from FIPS 180-2, appendix B, and the empty message.
const EMPTY = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
const ABC = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
const TWO_BLOCKS_TEXT = 'abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq';
const TWO_BLOCKS = '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1';
const MILLION_A = 'cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0';

describe('createNobleSha256', () => {
  it('returns the known digests as 64 lower-case hex characters', () => {
    expect(digestOf()).toBe(EMPTY);
    expect(digestOf(ascii('abc'))).toBe(ABC);
    expect(digestOf(ascii(TWO_BLOCKS_TEXT))).toBe(TWO_BLOCKS);
  });

  it('gives the same digest however the data is split into chunks', () => {
    const text = ascii(TWO_BLOCKS_TEXT);
    expect(digestOf(text.subarray(0, 1), text.subarray(1, 63), text.subarray(63))).toBe(TWO_BLOCKS);
    expect(digestOf(new Uint8Array(0), ascii('ab'), new Uint8Array(0), ascii('c'))).toBe(ABC);
  });

  it('hashes a view into a larger buffer only over the view', () => {
    const buffer = ascii('xxabcxx');
    expect(digestOf(buffer.subarray(2, 5))).toBe(ABC);
    expect(buffer).toEqual(ascii('xxabcxx'));
  });

  it('hashes a million bytes chunk by chunk', () => {
    const chunk = new Uint8Array(1000).fill('a'.charCodeAt(0));
    const hash = createNobleSha256();
    for (let index = 0; index < 1000; index += 1) hash.update(chunk);
    expect(hash.digestHex()).toBe(MILLION_A);
  });

  it('starts every hash empty', () => {
    const first = createNobleSha256();
    first.update(ascii('abc'));
    expect(createNobleSha256().digestHex()).toBe(EMPTY);
    expect(first.digestHex()).toBe(ABC);
  });
});
