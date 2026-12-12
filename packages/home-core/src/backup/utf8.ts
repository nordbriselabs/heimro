/**
 * A strict UTF-8 decoder and encoder in plain TypeScript. home-core has no `TextDecoder` or
 * `TextEncoder` (no DOM or Node types, and Hermes versions differ in support and in how they treat
 * invalid input), and a backup is untrusted input: any byte sequence that is not well-formed UTF-8
 * (Unicode, table 3-7) is rejected instead of replaced with U+FFFD. The encoder is as strict: a
 * lone surrogate has no UTF-8 form and is refused, never replaced.
 */

/** UTF-16 code units turned into a string per call, well below every engine's argument limit. */
const CHUNK_SIZE = 0x2000;

const CONTINUATION_MIN = 0x80;
const CONTINUATION_MAX = 0xbf;

/**
 * How a lead byte continues: how many continuation bytes, which bits of the lead byte carry the
 * code point, and the range of the first continuation byte.
 */
interface Sequence {
  readonly continuationBytes: number;
  readonly leadMask: number;
  readonly secondMin: number;
  readonly secondMax: number;
}

/**
 * The sequence a lead byte starts, or null if it cannot start one (a continuation byte, the
 * overlong leads `C0`/`C1`, or `F5`–`FF`). The narrowed second-byte ranges rule out overlong
 * forms (`E0`, `F0`), surrogates (`ED`) and code points above U+10FFFF (`F4`).
 */
function sequenceFor(lead: number): Sequence | null {
  if (lead >= 0xc2 && lead <= 0xdf) return sequence(1);
  if (lead === 0xe0) return sequence(2, 0xa0);
  if (lead === 0xed) return sequence(2, CONTINUATION_MIN, 0x9f);
  if (lead >= 0xe1 && lead <= 0xef) return sequence(2);
  if (lead === 0xf0) return sequence(3, 0x90);
  if (lead >= 0xf1 && lead <= 0xf3) return sequence(3);
  if (lead === 0xf4) return sequence(3, CONTINUATION_MIN, 0x8f);
  return null;
}

function sequence(
  continuationBytes: number,
  secondMin = CONTINUATION_MIN,
  secondMax = CONTINUATION_MAX,
): Sequence {
  // 1 continuation byte: 110xxxxx, 2: 1110xxxx, 3: 11110xxx.
  const leadMask = 0x7f >> (continuationBytes + 1);
  return { continuationBytes, leadMask, secondMin, secondMax };
}

/**
 * Decodes `bytes` as UTF-8, or returns null if they are not well-formed: overlong forms,
 * surrogates, code points above U+10FFFF, truncated sequences and stray continuation bytes are all
 * rejected. A byte order mark is kept as U+FEFF, like any other character.
 */
export function decodeUtf8(bytes: Uint8Array): string | null {
  // Each byte yields at most one UTF-16 code unit (a 4-byte sequence yields two).
  const units = new Uint16Array(bytes.length);
  let unitCount = 0;
  let index = 0;
  while (index < bytes.length) {
    const lead = bytes[index] ?? 0;
    if (lead < CONTINUATION_MIN) {
      units[unitCount++] = lead;
      index += 1;
      continue;
    }
    const codePoint = readSequence(bytes, index, lead);
    if (codePoint === null) return null;
    index += codePoint.length;
    unitCount = writeCodePoint(units, unitCount, codePoint.value);
  }
  return unitsToString(units.subarray(0, unitCount));
}

/**
 * A value SQLite stores as text, read as a BLOB (`CAST(… AS BLOB)`) so that no driver decodes it,
 * decoded with `decodeUtf8`: its text, or null if its bytes are not well-formed UTF-8. The backup
 * checks read catalog text this way, so a verdict is the same on every platform (iOS expo-sqlite
 * reads text as a C string).
 *
 * `null` from the driver stands for a zero-length BLOB, which a driver may return as null instead
 * of an empty array: it decodes as the empty text, which the caller then compares like any text.
 * A caller that may read SQL NULL tells it apart in its own query (`… IS NULL`) and does not pass
 * it here.
 *
 * @throws {TypeError} for any other value: the driver did not return what the query selected.
 */
export function decodeStoredText(bytes: unknown): string | null {
  if (bytes === null) return '';
  if (bytes instanceof Uint8Array) return decodeUtf8(bytes);
  throw new TypeError('the driver returned no BLOB for a value read as one');
}

/** The code point of the multi-byte sequence at `start`, or null if it is not well-formed. */
function readSequence(
  bytes: Uint8Array,
  start: number,
  lead: number,
): { readonly value: number; readonly length: number } | null {
  const shape = sequenceFor(lead);
  if (shape === null) return null;
  const length = shape.continuationBytes + 1;
  if (start + length > bytes.length) return null;

  let value = lead & shape.leadMask;
  for (let offset = 1; offset < length; offset += 1) {
    const byte = bytes[start + offset] ?? 0;
    const min = offset === 1 ? shape.secondMin : CONTINUATION_MIN;
    const max = offset === 1 ? shape.secondMax : CONTINUATION_MAX;
    if (byte < min || byte > max) return null;
    value = (value << 6) | (byte & 0x3f);
  }
  return { value, length };
}

/** Writes `codePoint` as one or two UTF-16 code units; returns the new unit count. */
function writeCodePoint(units: Uint16Array, unitCount: number, codePoint: number): number {
  if (codePoint < 0x10000) {
    units[unitCount] = codePoint;
    return unitCount + 1;
  }
  const offset = codePoint - 0x10000;
  units[unitCount] = 0xd800 | (offset >> 10);
  units[unitCount + 1] = 0xdc00 | (offset & 0x3ff);
  return unitCount + 2;
}

function unitsToString(units: Uint16Array): string {
  let text = '';
  for (let start = 0; start < units.length; start += CHUNK_SIZE) {
    text += String.fromCharCode(...units.subarray(start, start + CHUNK_SIZE));
  }
  return text;
}

/** Highest code point UTF-8 writes in one, two and three bytes; the rest take four. */
const ONE_BYTE_MAX = 0x7f;
const TWO_BYTES_MAX = 0x7ff;
const THREE_BYTES_MAX = 0xffff;

const HIGH_SURROGATE_MIN = 0xd800;
const HIGH_SURROGATE_MAX = 0xdbff;
const LOW_SURROGATE_MIN = 0xdc00;
const LOW_SURROGATE_MAX = 0xdfff;

/** The first code point outside the Basic Multilingual Plane, the one a surrogate pair starts at. */
const SUPPLEMENTARY_MIN = 0x10000;

/**
 * Encodes `text` as UTF-8. Strict like `decodeUtf8`: a lone surrogate has no UTF-8 form, so it is
 * refused instead of written as U+FFFD (as `TextEncoder` does), and `decodeUtf8` of the result
 * always gives `text` back. The bytes are counted first, so the result is allocated once, at its
 * exact size.
 *
 * ASCII takes a path of its own without a function call: a backup manifest is nearly all ASCII
 * and can reach 16 MiB, and Hermes interprets every call.
 *
 * @throws {RangeError} if `text` holds a lone surrogate.
 */
export function encodeUtf8(text: string): Uint8Array {
  const bytes = new Uint8Array(strictUtf8ByteLength(text));
  let byteCount = 0;
  let index = 0;
  while (index < text.length) {
    const unit = text.charCodeAt(index);
    if (unit <= ONE_BYTE_MAX) {
      bytes[byteCount] = unit;
      byteCount += 1;
      index += 1;
      continue;
    }
    const codePoint = codePointAt(text, index);
    index += codePoint < SUPPLEMENTARY_MIN ? 1 : 2;
    byteCount = writeMultiByte(bytes, byteCount, codePoint);
  }
  return bytes;
}

/**
 * How many bytes `text` takes in UTF-8 – the length of `encodeUtf8(text)` – without encoding it.
 * ASCII takes a path of its own, as in `encodeUtf8`.
 *
 * Strict, unlike `utf8ByteLength` in `src/schema/text-value-limit.ts`: that one sizes a string
 * the way the database drivers store it and counts a lone surrogate as three bytes; this one sizes
 * what `encodeUtf8` writes and refuses a lone surrogate as `encodeUtf8` does.
 *
 * @throws {RangeError} if `text` holds a lone surrogate.
 */
export function strictUtf8ByteLength(text: string): number {
  let byteCount = 0;
  let index = 0;
  while (index < text.length) {
    if (text.charCodeAt(index) <= ONE_BYTE_MAX) {
      byteCount += 1;
      index += 1;
      continue;
    }
    const codePoint = codePointAt(text, index);
    index += codePoint < SUPPLEMENTARY_MIN ? 1 : 2;
    byteCount += multiByteLengthOf(codePoint);
  }
  return byteCount;
}

/**
 * The code point that starts at `index` of `text`: one code unit, or a high and a low surrogate
 * together.
 *
 * @throws {RangeError} for a lone surrogate.
 */
function codePointAt(text: string, index: number): number {
  const unit = text.charCodeAt(index);
  if (unit < HIGH_SURROGATE_MIN || unit > LOW_SURROGATE_MAX) return unit;
  // NaN past the end of `text`, which fails every range test.
  const next = text.charCodeAt(index + 1);
  if (unit <= HIGH_SURROGATE_MAX && next >= LOW_SURROGATE_MIN && next <= LOW_SURROGATE_MAX) {
    return SUPPLEMENTARY_MIN + ((unit - HIGH_SURROGATE_MIN) << 10) + (next - LOW_SURROGATE_MIN);
  }
  throw new RangeError('the text holds a lone surrogate, which has no UTF-8 form');
}

/** How many bytes UTF-8 takes for `codePoint`, which is above U+007F. */
function multiByteLengthOf(codePoint: number): number {
  if (codePoint <= TWO_BYTES_MAX) return 2;
  if (codePoint <= THREE_BYTES_MAX) return 3;
  return 4;
}

/**
 * Writes `codePoint`, which is above U+007F, as UTF-8 from `start`; returns the index after it.
 * Lead bytes are 110xxxxx, 1110xxxx and 11110xxx for two, three and four bytes, each followed by
 * 10xxxxxx bytes.
 */
function writeMultiByte(bytes: Uint8Array, start: number, codePoint: number): number {
  if (codePoint <= TWO_BYTES_MAX) {
    bytes[start] = 0xc0 | (codePoint >> 6);
    bytes[start + 1] = continuationByte(codePoint, 0);
    return start + 2;
  }
  if (codePoint <= THREE_BYTES_MAX) {
    bytes[start] = 0xe0 | (codePoint >> 12);
    bytes[start + 1] = continuationByte(codePoint, 6);
    bytes[start + 2] = continuationByte(codePoint, 0);
    return start + 3;
  }
  bytes[start] = 0xf0 | (codePoint >> 18);
  bytes[start + 1] = continuationByte(codePoint, 12);
  bytes[start + 2] = continuationByte(codePoint, 6);
  bytes[start + 3] = continuationByte(codePoint, 0);
  return start + 4;
}

/** The continuation byte 10xxxxxx carrying the six bits of `codePoint` from bit `shift` up. */
function continuationByte(codePoint: number, shift: number): number {
  return CONTINUATION_MIN | ((codePoint >> shift) & 0x3f);
}
