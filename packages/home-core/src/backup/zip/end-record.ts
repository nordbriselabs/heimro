/**
 * Whether a finished archive still ends the way the ZIP writer ends it (ADR-0012, sections 5, 6
 * and 9). expo-file-system has no `fsync`, so a power loss can cut a just-written file short; the
 * app offers a ZIP for sharing or restoring only if its end record is intact, and deletes a
 * leftover `pending.zip.partial` only if it is not. This is the cheap check of the last bytes, for
 * backups and support data alike; a restore still reads the whole archive strictly
 * (`copyBackupEntries`).
 */

import {
  END_LENGTH,
  SENTINEL_16,
  SENTINEL_32,
  UINT32_RANGE,
  ZIP64_END_LENGTH,
  zipEndRecords,
  type ZipEndValues,
} from './records';
import { equalBytes } from './byte-source';

/**
 * How many bytes from the end of a file `hasIntactEndRecord` needs: the ZIP64 end record, its
 * locator and the end record. A shorter file is passed whole.
 */
export const END_RECORDS_MAX_LENGTH = ZIP64_END_LENGTH + END_LENGTH;

/** Offsets in the end of central directory record (APPNOTE 4.3.16). */
const END_COUNT_OFFSET = 10;
const END_DIRECTORY_SIZE_OFFSET = 12;
const END_DIRECTORY_OFFSET_OFFSET = 16;

/** Offsets in the ZIP64 end of central directory record (APPNOTE 4.3.14). */
const ZIP64_COUNT_OFFSET = 32;
const ZIP64_DIRECTORY_SIZE_OFFSET = 40;
const ZIP64_DIRECTORY_OFFSET_OFFSET = 48;

/** Highest value of the upper 32 bits of a 64-bit field that keeps it a safe integer. */
const MAX_SAFE_HIGH_WORD = Math.floor(Number.MAX_SAFE_INTEGER / UINT32_RANGE);

/**
 * Whether the archive's end records are intact: they are byte for byte what the ZIP writer writes
 * for the entry count, central directory size and offset they hold (so no comment, one disk, the
 * ZIP64 records exactly where a field needs them), every 64-bit value is a safe integer, the
 * archive has at least one entry, and the central directory ends exactly where the end records
 * start, which end the file. It does not read the central directory itself.
 *
 * @param tail The last `min(fileSize, END_RECORDS_MAX_LENGTH)` bytes of the file.
 * @param fileSize Size of the file in bytes.
 * @throws {RangeError} if `fileSize` is no non-negative safe integer or `tail` has another length
 *   (a bug in the caller).
 */
export function hasIntactEndRecord(tail: Uint8Array, fileSize: number): boolean {
  if (!Number.isSafeInteger(fileSize) || fileSize < 0) {
    throw new RangeError('fileSize must be a non-negative safe integer');
  }
  if (tail.length !== Math.min(fileSize, END_RECORDS_MAX_LENGTH)) {
    throw new RangeError('tail must hold the last END_RECORDS_MAX_LENGTH bytes of the file');
  }
  const values = claimedEndValues(tail);
  if (values === null || values.entryCount < 1) return false;

  // `claimedEndValues` only answers if the tail holds every record the values need.
  const expected = zipEndRecords(values);
  const endRecordsStart = fileSize - expected.length;
  return (
    values.centralDirectoryOffset + values.centralDirectorySize === endRecordsStart &&
    equalBytes(tail.subarray(tail.length - expected.length), expected)
  );
}

/**
 * The values the end records hold, taken from the ZIP64 end record where the end record marks a
 * field with `0xFFFF` or `0xFFFFFFFF`, so each fits the field the writer puts it in. Null if the
 * tail is too short for the records it needs or a 64-bit value is beyond `Number.MAX_SAFE_INTEGER`.
 */
function claimedEndValues(tail: Uint8Array): ZipEndValues | null {
  if (tail.length < END_LENGTH) return null;
  const view = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);
  const end = tail.length - END_LENGTH;
  const count = view.getUint16(end + END_COUNT_OFFSET, true);
  const directorySize = view.getUint32(end + END_DIRECTORY_SIZE_OFFSET, true);
  const directoryOffset = view.getUint32(end + END_DIRECTORY_OFFSET_OFFSET, true);
  const flags = {
    countNeedsZip64: count === SENTINEL_16,
    centralDirectorySizeNeedsZip64: directorySize === SENTINEL_32,
    centralDirectoryOffsetNeedsZip64: directoryOffset === SENTINEL_32,
  };
  const zip64 =
    flags.countNeedsZip64 ||
    flags.centralDirectorySizeNeedsZip64 ||
    flags.centralDirectoryOffsetNeedsZip64;
  if (!zip64) {
    return {
      ...flags,
      entryCount: count,
      centralDirectorySize: directorySize,
      centralDirectoryOffset: directoryOffset,
    };
  }

  if (tail.length < END_RECORDS_MAX_LENGTH) return null;
  const zip64End = tail.length - END_RECORDS_MAX_LENGTH;
  const zip64Count = safeUint64(view, zip64End + ZIP64_COUNT_OFFSET);
  const zip64Size = safeUint64(view, zip64End + ZIP64_DIRECTORY_SIZE_OFFSET);
  const zip64Offset = safeUint64(view, zip64End + ZIP64_DIRECTORY_OFFSET_OFFSET);
  if (zip64Count === null || zip64Size === null || zip64Offset === null) return null;
  // A field the end record holds itself keeps its value there; the ZIP64 end record must repeat
  // it, which the byte comparison checks.
  return {
    ...flags,
    entryCount: flags.countNeedsZip64 ? zip64Count : count,
    centralDirectorySize: flags.centralDirectorySizeNeedsZip64 ? zip64Size : directorySize,
    centralDirectoryOffset: flags.centralDirectoryOffsetNeedsZip64 ? zip64Offset : directoryOffset,
  };
}

/** The little-endian 64-bit value at `offset`, or null if it is beyond the safe integer range. */
function safeUint64(view: DataView, offset: number): number | null {
  const low = view.getUint32(offset, true);
  const high = view.getUint32(offset + 4, true);
  if (high > MAX_SAFE_HIGH_WORD) return null;
  return high * UINT32_RANGE + low;
}
