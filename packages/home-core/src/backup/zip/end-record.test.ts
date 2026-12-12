import { describe, expect, it } from 'vitest';
import { buildStoredZip, textBytes, type TestZipFile } from '../../testing/stored-zip';
import { END_RECORDS_MAX_LENGTH, hasIntactEndRecord } from './end-record';
import type { ZipFieldLimits } from './plan';
import { END_LENGTH } from './records';

const FILES: readonly TestZipFile[] = [
  { name: 'manifest.json', data: textBytes('{"format":"nordbrise-home-backup"}') },
  { name: 'database.sqlite', data: textBytes('SQLite format 3\u0000synthetic') },
  { name: 'files/photo/a.jpg', data: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]) },
];

/** Support data has other names; the check is the same. */
const SUPPORT_FILES: readonly TestZipFile[] = [
  { name: 'manifest.json', data: textBytes('{"format":"nordbrise-home-support-data"}') },
  { name: 'data/home.db', data: textBytes('db') },
  { name: 'data/home.db-wal', data: textBytes('wal') },
];

const ALL_ZIP64: ZipFieldLimits = { field32: 0, field16: 0 };
/** Only the entry count needs ZIP64. */
const COUNT_ZIP64: ZipFieldLimits = { field32: 0xffffffff, field16: 2 };
/** Only the central directory offset needs ZIP64. */
const OFFSET_ZIP64: ZipFieldLimits = { field32: 150, field16: 0xffff };

/** The last bytes of `file`, as the app passes them. */
function tailOf(file: Uint8Array): Uint8Array {
  return file.slice(Math.max(0, file.length - END_RECORDS_MAX_LENGTH));
}

function isIntact(file: Uint8Array): boolean {
  return hasIntactEndRecord(tailOf(file), file.length);
}

/** `bytes` with the little-endian 32-bit `value` at `offset` from the end. */
function withUint32FromEnd(bytes: Uint8Array, offsetFromEnd: number, value: number): Uint8Array {
  const copy = bytes.slice();
  new DataView(copy.buffer).setUint32(copy.length - offsetFromEnd, value, true);
  return copy;
}

describe('hasIntactEndRecord', () => {
  it.each([
    ['a small backup', FILES, undefined],
    ['support data', SUPPORT_FILES, undefined],
    ['ZIP64 on every field', FILES, ALL_ZIP64],
    ['ZIP64 for the count only', FILES, COUNT_ZIP64],
    ['ZIP64 for the offset only', FILES, OFFSET_ZIP64],
  ])('accepts %s', (_case, files, limits) => {
    const { bytes, plan } = buildStoredZip(files, limits);

    expect(isIntact(bytes)).toBe(true);
    if (limits === OFFSET_ZIP64) expect(plan.centralDirectoryOffsetNeedsZip64).toBe(true);
  });

  it.each([
    ['without ZIP64', undefined],
    ['with ZIP64', ALL_ZIP64],
  ])('rejects every cut %s', (_case, limits) => {
    const { bytes } = buildStoredZip(FILES, limits);
    for (let length = 0; length < bytes.length; length += 1) {
      expect(isIntact(bytes.subarray(0, length))).toBe(false);
    }
  });

  it.each([
    ['one byte', new Uint8Array([0])],
    ['a second end record', buildStoredZip(FILES).bytes.slice(-END_LENGTH)],
  ])('rejects %s after the end record', (_case, extra) => {
    const { bytes } = buildStoredZip(FILES);

    expect(isIntact(new Uint8Array([...bytes, ...extra]))).toBe(false);
  });

  it('rejects an end record with a comment', () => {
    const { bytes } = buildStoredZip(FILES);
    const withComment = new Uint8Array([...bytes, 0x61]);
    new DataView(withComment.buffer).setUint16(withComment.length - 3, 1, true);

    expect(isIntact(withComment)).toBe(false);
  });

  it('rejects a central directory that does not end where the end records start', () => {
    const { bytes } = buildStoredZip(FILES);
    // The central directory offset sits 6 bytes before the end of the end record.
    const offset = new DataView(bytes.buffer).getUint32(bytes.length - 6, true);

    expect(isIntact(withUint32FromEnd(bytes, 6, offset + 1))).toBe(false);
  });

  it('rejects an archive without entries', () => {
    const { bytes } = buildStoredZip([]);

    expect(bytes).toHaveLength(END_LENGTH);
    expect(isIntact(bytes)).toBe(false);
  });

  it('rejects an end record that marks a ZIP64 field in a file too short for ZIP64', () => {
    const { bytes } = buildStoredZip([]);

    expect(isIntact(withUint32FromEnd(bytes, 6, 0xffffffff))).toBe(false);
  });

  it('rejects a marked ZIP64 field without the ZIP64 records', () => {
    const { bytes } = buildStoredZip(FILES);

    expect(isIntact(withUint32FromEnd(bytes, 6, 0xffffffff))).toBe(false);
  });

  it('rejects a ZIP64 value beyond Number.MAX_SAFE_INTEGER', () => {
    const { bytes } = buildStoredZip(FILES, ALL_ZIP64);
    // High word of the ZIP64 central directory offset: ZIP64 end record at -98, field at +48.
    const highWord = END_RECORDS_MAX_LENGTH - 48 - 4;

    expect(isIntact(withUint32FromEnd(bytes, highWord, 0x0020_0000))).toBe(false);
    expect(isIntact(withUint32FromEnd(bytes, highWord, 0x001f_ffff))).toBe(false);
  });

  it('rejects a ZIP64 end record whose fields differ from the end record', () => {
    const { bytes } = buildStoredZip(FILES, COUNT_ZIP64);
    // The central directory size in the ZIP64 end record (low word at -98 + 40).
    const sizeLowWord = END_RECORDS_MAX_LENGTH - 40;
    const size = new DataView(bytes.buffer).getUint32(bytes.length - sizeLowWord, true);

    expect(isIntact(withUint32FromEnd(bytes, sizeLowWord, size + 1))).toBe(false);
  });

  it('rejects another signature', () => {
    const { bytes } = buildStoredZip(FILES);

    expect(isIntact(withUint32FromEnd(bytes, END_LENGTH, 0x06054b51))).toBe(false);
  });

  it('throws for a tail of another length or an invalid file size', () => {
    const { bytes } = buildStoredZip(FILES);

    expect(() => hasIntactEndRecord(bytes.slice(-10), bytes.length)).toThrow(RangeError);
    expect(() => hasIntactEndRecord(tailOf(bytes), -1)).toThrow(RangeError);
    expect(() => hasIntactEndRecord(tailOf(bytes), 1.5)).toThrow(RangeError);
  });
});
