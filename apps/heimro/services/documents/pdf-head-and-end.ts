/**
 * The header and end rule of a PDF (ADR-0060 §2 points 3 and 4), as pure functions on bytes. The
 * check of a picked file uses it, and so does the one-time copy for sharing and opening (§6).
 *
 * It does not parse the PDF: no cross-reference table, no objects, no page count. A file that passes
 * can still be damaged or be valid in another format; no security rests on this rule.
 */

/** How many bytes from the start of the file `hasPdfHeader` looks at. */
export const PDF_HEADER_BYTES = 8;

/** How many bytes from the end of the file may hold the end marker. */
export const PDF_END_BYTES = 1024;

const HEADER_START = asciiBytes('%PDF-');
const END_MARKER = asciiBytes('%%EOF');
const DOT = 0x2e;
const DIGIT_0 = 0x30;
const DIGIT_1 = 0x31;
const DIGIT_2 = 0x32;
const DIGIT_9 = 0x39;

/** What is wrong with the header or the end. */
export type PdfHeadOrEndFailure = 'not-a-pdf' | 'incomplete';

/**
 * Checks the header, then the end. `head` holds the first `PDF_HEADER_BYTES` of the file and `tail`
 * its last `PDF_END_BYTES`, or the whole file if it is shorter; more bytes do no harm.
 *
 * @returns null if both are right.
 */
export function checkPdfHeadAndEnd(head: Uint8Array, tail: Uint8Array): PdfHeadOrEndFailure | null {
  if (!hasPdfHeader(head)) return 'not-a-pdf';
  return hasPdfEnd(tail) ? null : 'incomplete';
}

/**
 * Whether the file that starts with `head` has a PDF header: `%PDF-`, then `1` or `2`, a dot and a
 * digit. Nothing may stand before it.
 */
export function hasPdfHeader(head: Uint8Array): boolean {
  if (!holdsAt(head, HEADER_START, 0)) return false;
  // A missing byte is `undefined`, which no comparison below accepts.
  const [major, dot, minor] = head.subarray(HEADER_START.length, PDF_HEADER_BYTES);
  return (
    (major === DIGIT_1 || major === DIGIT_2) &&
    dot === DOT &&
    minor !== undefined &&
    minor >= DIGIT_0 &&
    minor <= DIGIT_9
  );
}

/** Whether the last `PDF_END_BYTES` of `tail`, the end of the file, hold a whole `%%EOF`. */
export function hasPdfEnd(tail: Uint8Array): boolean {
  const end = tail.subarray(Math.max(0, tail.length - PDF_END_BYTES));
  return end.some((_, index) => holdsAt(end, END_MARKER, index));
}

function holdsAt(bytes: Uint8Array, expected: Uint8Array, start: number): boolean {
  return expected.every((byte, index) => bytes[start + index] === byte);
}

function asciiBytes(text: string): Uint8Array {
  return Uint8Array.from(text, (character) => character.charCodeAt(0));
}
