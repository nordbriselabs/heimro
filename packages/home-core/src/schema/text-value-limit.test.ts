import { describe, expect, it } from 'vitest';
import {
  containsLoneSurrogate,
  containsNulCharacter,
  exceedsTextValueLimit,
  TEXT_VALUE_MAX_BYTES,
  utf8ByteLength,
} from './text-value-limit';

const MIB = 1_048_576;

/** The UTF-8 size of `text` as an encoder writes it, for comparison. */
const encodedLength = (text: string): number => new TextEncoder().encode(text).length;

describe('TEXT_VALUE_MAX_BYTES', () => {
  // Part of the stored format (ADR-0012 R6): never lowered, raised only with a new schema version.
  it('pins the ceiling at 1 MiB', () => {
    expect(TEXT_VALUE_MAX_BYTES).toBe(MIB);
  });
});

describe('utf8ByteLength', () => {
  it.each([
    ['an empty string', ''],
    ['ASCII, NUL and DEL included', 'Synthetic room\u0000\u007f'],
    ['two-byte characters at both ends of their range', '\u0080 \u00e4 \u00df \u07ff'],
    ['three-byte characters at both ends of their range', '\u0800 \u20ac \ud7ff \ue000 \uffff'],
    ['surrogate pairs', '\u{10000} \u{1f3e0} \u{10ffff}'],
    ['a lone high surrogate in the middle', 'a\ud800b'],
    ['a lone high surrogate at the end', 'a\udbff'],
    ['a lone low surrogate', 'a\udc00b'],
    ['a low surrogate before a high one', '\udfff\ud800'],
    ['a high surrogate followed by another high one', '\ud83c\u{1f3e0}'],
  ])('counts %s as TextEncoder encodes it', (_case, text) => {
    expect(utf8ByteLength(text)).toBe(encodedLength(text));
  });

  it('counts a long mixed text as TextEncoder encodes it', () => {
    const text = 'a\u00e4\u20ac\u{1f3e0}\ud800'.repeat(10_000);

    expect(utf8ByteLength(text)).toBe(encodedLength(text));
  });
});

describe('exceedsTextValueLimit', () => {
  it.each([
    ['1 MiB of ASCII', 'a'.repeat(MIB)],
    ['1 MiB of two-byte characters', '\u00e4'.repeat(MIB / 2)],
    ['1 MiB of surrogate pairs', '\u{1f3e0}'.repeat(MIB / 4)],
    [
      'three-byte characters and one ASCII character, 1 MiB together',
      `${'\u20ac'.repeat(349_525)}a`,
    ],
  ])('accepts exactly %s', (_case, text) => {
    expect(utf8ByteLength(text)).toBe(MIB);
    expect(exceedsTextValueLimit(text)).toBe(false);
  });

  it.each([
    ['1 MiB + 1 byte of ASCII', 'a'.repeat(MIB + 1)],
    ['1 MiB of two-byte characters and one ASCII character', `${'\u00e4'.repeat(MIB / 2)}a`],
    ['1 MiB of surrogate pairs and one ASCII character', `${'\u{1f3e0}'.repeat(MIB / 4)}a`],
    ['three-byte characters and one two-byte character', `${'\u20ac'.repeat(349_525)}\u00e4`],
  ])('refuses %s', (_case, text) => {
    expect(utf8ByteLength(text)).toBe(MIB + 1);
    expect(exceedsTextValueLimit(text)).toBe(true);
  });

  it('measures UTF-8 bytes, not UTF-16 code units', () => {
    const text = `${'\u00e4'.repeat(MIB / 2)}a`;

    expect(text.length).toBeLessThan(TEXT_VALUE_MAX_BYTES);
    expect(exceedsTextValueLimit(text)).toBe(true);
  });

  it('refuses a string with more code units than the limit has bytes', () => {
    expect(exceedsTextValueLimit('a'.repeat(4 * MIB))).toBe(true);
  });

  it('accepts a string of at most a third of the limit in code units, whatever it holds', () => {
    const text = '\u20ac'.repeat(Math.floor(MIB / 3));

    expect(encodedLength(text)).toBeLessThanOrEqual(MIB);
    expect(exceedsTextValueLimit(text)).toBe(false);
  });

  it('accepts an empty string', () => {
    expect(exceedsTextValueLimit('')).toBe(false);
  });
});

// Control and surrogate characters are written as escapes only, never as literal characters.
describe('containsNulCharacter', () => {
  it.each([
    ['at the start', '\u0000Synthetic note'],
    ['in the middle', 'Synthetic\u0000note'],
    ['at the end', 'Synthetic note\u0000'],
    ['alone', '\u0000'],
  ])('finds U+0000 %s', (_case, text) => {
    expect(containsNulCharacter(text)).toBe(true);
  });

  it.each([
    ['an empty string', ''],
    ['other control characters', 'Synthetic\u0001\u0009\u007fnote'],
    ['the digit zero and an escaped NUL as text', 'Synthetic 0 \\u0000'],
    ['an emoji', 'Synthetic \u{1F3E0}'],
  ])('finds none in %s', (_case, text) => {
    expect(containsNulCharacter(text)).toBe(false);
  });
});

describe('containsLoneSurrogate', () => {
  it.each([
    ['a high surrogate at the start', '\uD800Synthetic'],
    ['a high surrogate in the middle', 'Synthetic\uDBFFnote'],
    ['a high surrogate at the end', 'Synthetic\uD83C'],
    ['a low surrogate at the start', '\uDC00Synthetic'],
    ['a low surrogate in the middle', 'Synthetic\uDFFFnote'],
    ['a low surrogate at the end', 'Synthetic\uDFE0'],
    ['a low surrogate before a high one', '\uDFE0\uD83C'],
    ['a high surrogate before another pair', '\uD83C\u{1F3E0}'],
    ['a pair followed by a low surrogate', '\u{1F3E0}\uDFE0'],
    ['half an emoji cut off at the end', '\u{1F3E0}\u{1F3E0}'.slice(0, 3)],
  ])('finds %s', (_case, text) => {
    expect(containsLoneSurrogate(text)).toBe(true);
  });

  it.each([
    ['an empty string', ''],
    ['ASCII', 'Synthetic room'],
    ['characters next to the surrogate range', '\u{D7FF}\u{E000}\u{FFFD}'],
    ['one emoji', '\u{1F3E0}'],
    ['pairs at the start, in the middle and at the end', '\u{1F3E0}a\u{10000}b\u{10FFFF}'],
    ['pairs next to each other', '\u{1F3E0}\u{1F3E0}\u{1F3E0}'],
  ])('finds none in %s', (_case, text) => {
    expect(containsLoneSurrogate(text)).toBe(false);
  });
});
