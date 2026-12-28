/**
 * A processed photo as a `data:` URI, so a screen can show it before it is saved without writing it
 * into any file (ADR-0035 §1: a photo that is not saved lives only in memory).
 */
import type { VerifiedJpeg } from '../../domain/photos/verified-jpeg';

/** Bytes per step: a multiple of 3, so the steps join without padding, and few enough arguments. */
const STEP = 3 * 1024;

const ALPHABET = Uint8Array.from(
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/',
  (char) => char.charCodeAt(0),
);
const PADDING = '='.charCodeAt(0);

/** The bytes of `jpeg` in a URI. It holds the whole photo: never log it or pass it to a route. */
export function jpegDataUri({ bytes }: Pick<VerifiedJpeg, 'bytes'>): string {
  const parts: string[] = [];
  for (let start = 0; start < bytes.length; start += STEP) {
    parts.push(base64(bytes.subarray(start, start + STEP)));
  }
  return `data:image/jpeg;base64,${parts.join('')}`;
}

/** `bytes` in Base64. Its own few lines: the types of React Native know no `btoa`. */
function base64(bytes: Uint8Array): string {
  const codes = new Uint8Array(Math.ceil(bytes.length / 3) * 4).fill(PADDING);
  const letter = (sixBits: number): number => ALPHABET[sixBits & 63] ?? PADDING;
  for (let from = 0, to = 0; from < bytes.length; from += 3, to += 4) {
    const [first = 0, second, third] = [bytes[from], bytes[from + 1], bytes[from + 2]];
    codes[to] = letter(first >> 2);
    codes[to + 1] = letter((first << 4) | ((second ?? 0) >> 4));
    if (second !== undefined) codes[to + 2] = letter((second << 2) | ((third ?? 0) >> 6));
    if (third !== undefined) codes[to + 3] = letter(third);
  }
  return String.fromCharCode(...codes);
}
