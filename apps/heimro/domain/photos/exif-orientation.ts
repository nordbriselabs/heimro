/**
 * Reads the `Orientation` tag from IFD0 of an APP1 Exif payload (Exif 2.3, TIFF 6.0), for the
 * orientation guard of ADR-0027 §3. Nothing else of the Exif data is read.
 */
import { startsWithAscii } from './jpeg-structure';

/** The identifier that starts an APP1 Exif payload: `Exif` and two NUL bytes. */
export const EXIF_IDENTIFIER = 'Exif\0\0';

/** The tag number of `Orientation` in IFD0. */
const ORIENTATION_TAG = 0x0112;
/** TIFF type SHORT (16-bit unsigned). */
const TYPE_SHORT = 3;
/** The TIFF magic number after the byte order mark. */
const TIFF_MAGIC = 42;
/** Byte order marks: `II` little-endian, `MM` big-endian. */
const LITTLE_ENDIAN_MARK = 0x4949;
const BIG_ENDIAN_MARK = 0x4d4d;
/** Byte order mark, magic number and offset of IFD0. */
const TIFF_HEADER_BYTES = 8;
/** The entry count at the start of an IFD. */
const IFD_COUNT_BYTES = 2;
/** One IFD entry: tag, type, count, value or offset. */
const IFD_ENTRY_BYTES = 12;

/**
 * What IFD0 says about orientation: the tag's value, `absent` if IFD0 has no `Orientation` tag,
 * or `unreadable` if the TIFF header, IFD0 or the tag itself cannot be read.
 */
export type ExifOrientation = number | 'absent' | 'unreadable';

/** Reads `Orientation` from `payload`, an APP1 payload that starts with `EXIF_IDENTIFIER`. */
export function readExifOrientation(payload: Uint8Array): ExifOrientation {
  if (!startsWithAscii(payload, EXIF_IDENTIFIER)) return 'unreadable';
  const tiff = payload.subarray(EXIF_IDENTIFIER.length);
  if (tiff.length < TIFF_HEADER_BYTES) return 'unreadable';
  const view = new DataView(tiff.buffer, tiff.byteOffset, tiff.byteLength);
  const byteOrder = view.getUint16(0);
  if (byteOrder !== LITTLE_ENDIAN_MARK && byteOrder !== BIG_ENDIAN_MARK) return 'unreadable';
  const littleEndian = byteOrder === LITTLE_ENDIAN_MARK;
  if (view.getUint16(2, littleEndian) !== TIFF_MAGIC) return 'unreadable';
  const ifdOffset = view.getUint32(4, littleEndian);
  if (ifdOffset + IFD_COUNT_BYTES > tiff.length) return 'unreadable';
  const entryCount = view.getUint16(ifdOffset, littleEndian);
  const entriesStart = ifdOffset + IFD_COUNT_BYTES;
  if (entriesStart + entryCount * IFD_ENTRY_BYTES > tiff.length) return 'unreadable';
  for (let entry = 0; entry < entryCount; entry += 1) {
    const at = entriesStart + entry * IFD_ENTRY_BYTES;
    if (view.getUint16(at, littleEndian) !== ORIENTATION_TAG) continue;
    const isOneShort =
      view.getUint16(at + 2, littleEndian) === TYPE_SHORT &&
      view.getUint32(at + 4, littleEndian) === 1;
    // A SHORT with count 1 sits left-aligned in the value field, in the file's byte order.
    return isOneShort ? view.getUint16(at + 8, littleEndian) : 'unreadable';
  }
  return 'absent';
}
