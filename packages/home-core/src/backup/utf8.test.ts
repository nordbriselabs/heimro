import { describe, expect, it } from 'vitest';
import { decodeStoredText, decodeUtf8, encodeUtf8, strictUtf8ByteLength } from './utf8';

const encode = (text: string) => new TextEncoder().encode(text);

/** Every Unicode scalar value (every code point but the surrogates) in order, in one string. */
function everyScalarValue(): string {
  const parts: string[] = [];
  let chunk: number[] = [];
  for (let codePoint = 0; codePoint <= 0x10ffff; codePoint += 1) {
    if (codePoint >= 0xd800 && codePoint <= 0xdfff) continue;
    chunk.push(codePoint);
    if (chunk.length === 0x1000) {
      parts.push(String.fromCodePoint(...chunk));
      chunk = [];
    }
  }
  parts.push(String.fromCodePoint(...chunk));
  return parts.join('');
}

/** Whether `actual` and `expected` hold the same bytes; faster than a deep equal on megabytes. */
function sameBytes(actual: Uint8Array, expected: Uint8Array): boolean {
  return (
    actual.length === expected.length && actual.every((byte, index) => byte === expected[index])
  );
}

describe('encodeUtf8', () => {
  it.each([
    ['U+0000', '\u0000', [0x00]],
    ['U+007F', '\u007f', [0x7f]],
    ['U+0080', '\u0080', [0xc2, 0x80]],
    ['U+07FF', '\u07ff', [0xdf, 0xbf]],
    ['U+0800', '\u0800', [0xe0, 0xa0, 0x80]],
    ['U+D7FF', '\ud7ff', [0xed, 0x9f, 0xbf]],
    ['U+E000', '\ue000', [0xee, 0x80, 0x80]],
    ['U+FEFF, a byte order mark', '\ufeff', [0xef, 0xbb, 0xbf]],
    ['U+FFFF', '\uffff', [0xef, 0xbf, 0xbf]],
    ['U+10000', '\u{10000}', [0xf0, 0x90, 0x80, 0x80]],
    ['U+1F3E0', '\u{1f3e0}', [0xf0, 0x9f, 0x8f, 0xa0]],
    ['U+10FFFF', '\u{10ffff}', [0xf4, 0x8f, 0xbf, 0xbf]],
  ])('encodes %s', (_case, text, bytes) => {
    expect(Array.from(encodeUtf8(text))).toStrictEqual(bytes);
    expect(strictUtf8ByteLength(text)).toBe(bytes.length);
  });

  it('encodes the empty text as no bytes', () => {
    expect(encodeUtf8('')).toStrictEqual(new Uint8Array(0));
    expect(strictUtf8ByteLength('')).toBe(0);
  });

  it('encodes every scalar value of every plane as TextEncoder does, and decodes it back', () => {
    const text = everyScalarValue();
    const bytes = encodeUtf8(text);
    expect(sameBytes(bytes, encode(text))).toBe(true);
    expect(strictUtf8ByteLength(text)).toBe(bytes.length);
    expect(decodeUtf8(bytes)).toBe(text);
  });

  it.each([
    ['a high surrogate at the end', 'a\ud800'],
    ['a high surrogate before ASCII', '\ud800a'],
    ['a high surrogate before another', '\ud800\ud800\udc00'],
    ['a low surrogate first', '\udc00a'],
    ['a low surrogate before a high one', '\udc00\ud800'],
    ['a low surrogate after a pair', '\u{1f3e0}\udfff'],
  ])('refuses %s instead of replacing it', (_case, text) => {
    const loneSurrogate = new RangeError(
      'the text holds a lone surrogate, which has no UTF-8 form',
    );
    expect(() => encodeUtf8(text)).toThrow(loneSurrogate);
    expect(() => strictUtf8ByteLength(text)).toThrow(loneSurrogate);
  });
});

describe('decodeUtf8', () => {
  it.each([
    ['an empty input', ''],
    ['ASCII, NUL included', 'manifest.json\u0000{}'],
    ['two-byte sequences', 'Bäder, ß, \u0080, ߿'],
    ['three-byte sequences', 'ࠀ € ퟿  ￿'],
    ['four-byte sequences', '\u{10000} 🏠 \u{10ffff}'],
    ['a byte order mark, kept as U+FEFF', '﻿{}'],
  ])('decodes %s', (_case, text) => {
    expect(decodeUtf8(encode(text))).toBe(text);
  });

  it('decodes an input longer than one conversion chunk', () => {
    const text = 'aä€🏠'.repeat(10_000);
    expect(decodeUtf8(encode(text))).toBe(text);
  });

  it.each([
    ['an overlong NUL (C0 80)', [0xc0, 0x80]],
    ['an overlong two-byte lead (C1 BF)', [0xc1, 0xbf]],
    ['an overlong three-byte form (E0 80 80)', [0xe0, 0x80, 0x80]],
    ['an overlong four-byte form (F0 80 80 80)', [0xf0, 0x80, 0x80, 0x80]],
    ['a high surrogate (ED A0 80)', [0xed, 0xa0, 0x80]],
    ['a low surrogate (ED BF BF)', [0xed, 0xbf, 0xbf]],
    ['a code point above U+10FFFF (F4 90 80 80)', [0xf4, 0x90, 0x80, 0x80]],
    ['a lead byte F5', [0xf5, 0x80, 0x80, 0x80]],
    ['a byte FF', [0xff]],
    ['a stray continuation byte', [0x61, 0x80, 0x62]],
    ['a truncated two-byte sequence', [0x61, 0xc3]],
    ['a truncated three-byte sequence', [0xe2, 0x82]],
    ['a truncated four-byte sequence', [0xf0, 0x9f, 0x8f]],
    ['a lead byte followed by ASCII', [0xc3, 0x41]],
    ['a continuation byte above BF', [0xe2, 0x82, 0xc0]],
    ['an E1 lead with a second byte below 80', [0xe1, 0x7f, 0x80]],
  ])('rejects %s', (_case, bytes) => {
    expect(decodeUtf8(Uint8Array.from(bytes))).toBeNull();
  });

  it('agrees with a fatal TextDecoder on every two-byte input and on boundary sequences', () => {
    const reference = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
    const decodeWithReference = (bytes: Uint8Array) => {
      try {
        return reference.decode(bytes);
      } catch (error) {
        if (error instanceof TypeError) return null;
        throw error;
      }
    };
    const inputs: Uint8Array[] = [];
    for (let first = 0; first < 256; first += 1) {
      for (let second = 0; second < 256; second += 1) inputs.push(Uint8Array.of(first, second));
    }
    for (const lead of [0xe0, 0xe1, 0xed, 0xef, 0xf0, 0xf1, 0xf4]) {
      for (const second of [0x7f, 0x80, 0x8f, 0x90, 0x9f, 0xa0, 0xbf, 0xc0]) {
        inputs.push(Uint8Array.of(lead, second, 0x80, 0x80));
      }
    }
    for (const bytes of inputs) {
      expect(decodeUtf8(bytes)).toBe(decodeWithReference(bytes));
    }
  });
});

describe('decodeStoredText', () => {
  it('decodes the bytes of a text as strict UTF-8', () => {
    expect(decodeStoredText(Uint8Array.of(0x6b, 0xc3, 0xbc, 0x63, 0x68, 0x65))).toBe('k\u00fcche');
    expect(decodeStoredText(Uint8Array.of(0x61, 0x00, 0x62))).toBe('a\u0000b');
    expect(decodeStoredText(new Uint8Array(0))).toBe('');
  });

  it('reads a null from the driver as the empty text, as a zero-length BLOB', () => {
    expect(decodeStoredText(null)).toBe('');
  });

  it('reads no text from bytes that are not UTF-8', () => {
    expect(decodeStoredText(Uint8Array.of(0x61, 0xff))).toBeNull();
  });

  it.each([
    ['a string', 'photo'],
    ['a number', 7],
    ['undefined', undefined],
    ['an array', [0x61]],
  ])('throws a TypeError for %s, which no driver returns for a BLOB', (_case, value) => {
    expect(() => decodeStoredText(value)).toThrow(
      new TypeError('the driver returned no BLOB for a value read as one'),
    );
  });
});
