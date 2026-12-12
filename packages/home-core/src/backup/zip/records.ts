/**
 * The records of a ZIP archive of stored entries, byte for byte (APPNOTE 4.3, 4.4, 4.5.3): local
 * file header, central directory header, ZIP64 extra field, ZIP64 end of central directory record
 * and locator, end of central directory record. Pure: a planned entry or plan in, bytes out.
 *
 * Every field that varies between ZIP writers is fixed (ADR-0012, section 1; #58), so equal input
 * gives identical bytes: method 0 (stored), general purpose flags 0 (no data descriptor, no UTF-8
 * flag – names are ASCII), "version made by" 0, "version needed" 10 or 45 with ZIP64, DOS time 0
 * and date 1980-01-01, internal and external attributes 0 (so `unzip` applies default
 * permissions), no comment and no extra field except ZIP64.
 *
 * These bytes are permanent: they are backup format v1 (ADR-0012, section 12). Every backup
 * written with them must stay readable, so no field, order or fixed value here may ever change;
 * a different layout is a new format version. `format-v1.test.ts` pins the SHA-256 of two fixed
 * archives, so any change shows up in review.
 *
 * The functions trust the layout of a plan, but not its values: a name that breaks
 * `isZipEntryName` or a number that does not fit its field throws `InvalidZipRecordError`
 * instead of being truncated or wrapped into a different, still well-formed record.
 */

import { isZipEntryName } from './entry-name';
import type { PlannedZipEntry, StoredZipPlan } from './plan';

/** Signature of a local file header (APPNOTE 4.3.7). */
export const LOCAL_HEADER_SIGNATURE = 0x04034b50;
const CENTRAL_HEADER_SIGNATURE = 0x02014b50;
const ZIP64_END_SIGNATURE = 0x06064b50;
const ZIP64_LOCATOR_SIGNATURE = 0x07064b50;
const END_SIGNATURE = 0x06054b50;

/** Fixed part of a local file header, before the name. */
export const LOCAL_HEADER_FIXED_LENGTH = 30;

/**
 * Offset of the CRC-32 field in a local file header. A reader compares the header without it
 * before the data, since the CRC-32 is known only after the data is read.
 */
export const LOCAL_HEADER_CRC32_OFFSET = 14;

/** Length of the CRC-32 field. */
export const CRC32_FIELD_LENGTH = 4;

/** Fixed part of a central directory header, before the name. */
const CENTRAL_HEADER_FIXED_LENGTH = 46;
const ZIP64_END_RECORD_LENGTH = 56;
const ZIP64_LOCATOR_LENGTH = 20;

/** Size of the end of central directory record, without a comment. */
export const END_LENGTH = 22;

/** Size of the ZIP64 end of central directory record and its locator together. */
export const ZIP64_END_LENGTH = ZIP64_END_RECORD_LENGTH + ZIP64_LOCATOR_LENGTH;

/**
 * "Size of zip64 end of central directory record" counts the bytes after that field (APPNOTE
 * 4.3.14.1): the record without its signature and the 8-byte field itself.
 */
const ZIP64_END_REMAINING_LENGTH = ZIP64_END_RECORD_LENGTH - 12;

/** Header ID of the ZIP64 extended information extra field. */
const ZIP64_EXTRA_ID = 0x0001;
/** Header ID and data size that precede the data of an extra field. */
const EXTRA_HEADER_LENGTH = 4;
const UINT64_LENGTH = 8;

/** "Version needed to extract" 1.0: stored entries. */
const VERSION_STORED = 10;
/** "Version needed to extract" 4.5: ZIP64. */
const VERSION_ZIP64 = 45;
/** "Version made by" 0: MS-DOS host, so the external attributes 0 mean a plain file. */
const VERSION_MADE_BY = 0;

/** Compression method 0: stored, the data as it is. */
export const METHOD_STORED = 0;
const FLAGS_NONE = 0;
const DOS_TIME_MIDNIGHT = 0;
/** DOS date 1980-01-01: year offset 0, month 1, day 1. */
const DOS_DATE_1980_01_01 = 0x0021;
const ATTRIBUTES_NONE = 0;
const COMMENT_LENGTH_NONE = 0;
const DISK_FIRST = 0;
const DISK_COUNT = 1;

/** Marks a 16-bit field whose value is in the ZIP64 end record. */
export const SENTINEL_16 = 0xffff;
/** Marks a 32-bit field whose value is in a ZIP64 extra field or end record. */
export const SENTINEL_32 = 0xffffffff;

/** 2^32: splits a 64-bit field into its upper and lower 32-bit words. */
export const UINT32_RANGE = 0x1_0000_0000;
const MAX_UINT16 = 0xffff;
const MAX_UINT32 = 0xffffffff;

/** Printable ASCII: from the space to `~`. */
const MIN_PRINTABLE_ASCII = 0x20;
const MAX_PRINTABLE_ASCII = 0x7e;

/**
 * What did not fit into a record: an entry name that breaks `isZipEntryName`, a character outside
 * printable ASCII, or a number that is no integer within its 16-, 32- or 64-bit field (64 bits:
 * a non-negative safe integer).
 */
export type InvalidZipRecordReason = 'name' | 'ascii' | 'uint16' | 'uint32' | 'uint64';

/**
 * A value given to a record function does not fit its record. A wiring error – the values come
 * from a plan of `planStoredZip` – so kept out of the public API; `message` and the data hold no
 * name and no value.
 */
export class InvalidZipRecordError extends Error {
  override readonly name = 'InvalidZipRecordError';
  readonly code = 'invalidZipRecord';

  constructor(
    /** What did not fit. */
    readonly reason: InvalidZipRecordReason,
  ) {
    super(`ZIP record value is invalid: ${reason}`);
  }
}

/** The fields of a plan that decide whether it needs the ZIP64 end records. */
export type Zip64EndFlags = Pick<
  StoredZipPlan,
  'countNeedsZip64' | 'centralDirectorySizeNeedsZip64' | 'centralDirectoryOffsetNeedsZip64'
>;

/** What the end records say: entry count, where the central directory lies, which fields ZIP64. */
export interface ZipEndValues extends Zip64EndFlags {
  readonly entryCount: number;
  readonly centralDirectorySize: number;
  readonly centralDirectoryOffset: number;
}

/**
 * Whether a plan needs the ZIP64 end of central directory record and its locator: some field of
 * the end record is too small for its value.
 */
export function needsZip64End(plan: Zip64EndFlags): boolean {
  return (
    plan.countNeedsZip64 ||
    plan.centralDirectorySizeNeedsZip64 ||
    plan.centralDirectoryOffsetNeedsZip64
  );
}

/** Length of the local header of `entry`, its name and ZIP64 extra field included. */
export function localHeaderLength(entry: Pick<PlannedZipEntry, 'name' | 'sizesNeedZip64'>): number {
  return LOCAL_HEADER_FIXED_LENGTH + entry.name.length + localExtraLength(entry);
}

/** Length of the central directory header of `entry`, its name and ZIP64 extra field included. */
export function centralHeaderLength(
  entry: Pick<PlannedZipEntry, 'name' | 'sizesNeedZip64' | 'offsetNeedsZip64'>,
): number {
  return CENTRAL_HEADER_FIXED_LENGTH + entry.name.length + centralExtraLength(entry);
}

/**
 * The local file header of `entry`, to be written right before the entry's data at
 * `entry.localHeaderOffset`. Size and CRC-32 sit in the header itself (no data descriptor); with
 * ZIP64 the size fields hold `0xFFFFFFFF` and the extra field holds both sizes (APPNOTE 4.5.3).
 *
 * @throws {InvalidZipRecordError} if the name breaks `isZipEntryName` or a number does not fit
 *   its field.
 */
export function storedZipLocalHeader(entry: PlannedZipEntry): Uint8Array {
  assertEntryName(entry.name);
  const writer = new RecordWriter(localHeaderLength(entry));
  const sizeField = entry.sizesNeedZip64 ? SENTINEL_32 : entry.size;
  writer.uint32(LOCAL_HEADER_SIGNATURE);
  writer.uint16(versionNeeded(entry));
  writeFixedEntryFields(writer, entry.crc32);
  writer.uint32(sizeField); // compressed size
  writer.uint32(sizeField); // uncompressed size
  writer.uint16(entry.name.length);
  writer.uint16(localExtraLength(entry));
  writer.ascii(entry.name);
  if (entry.sizesNeedZip64) {
    writer.uint16(ZIP64_EXTRA_ID);
    writer.uint16(2 * UINT64_LENGTH);
    writer.uint64(entry.size); // uncompressed size
    writer.uint64(entry.size); // compressed size
  }
  return writer.done();
}

/**
 * The central directory header of `entry`. The central directory is these headers in archive
 * order, starting at `plan.centralDirectoryOffset`; it can be written one header at a time. The
 * ZIP64 extra field holds only the values whose field is `0xFFFFFFFF`, in the order of APPNOTE
 * 4.5.3: uncompressed size, compressed size, local header offset.
 *
 * @throws {InvalidZipRecordError} if the name breaks `isZipEntryName` or a number does not fit
 *   its field.
 */
export function storedZipCentralHeader(entry: PlannedZipEntry): Uint8Array {
  assertEntryName(entry.name);
  const writer = new RecordWriter(centralHeaderLength(entry));
  const sizeField = entry.sizesNeedZip64 ? SENTINEL_32 : entry.size;
  writer.uint32(CENTRAL_HEADER_SIGNATURE);
  writer.uint16(VERSION_MADE_BY);
  writer.uint16(versionNeeded(entry));
  writeFixedEntryFields(writer, entry.crc32);
  writer.uint32(sizeField); // compressed size
  writer.uint32(sizeField); // uncompressed size
  writer.uint16(entry.name.length);
  writer.uint16(centralExtraLength(entry));
  writer.uint16(COMMENT_LENGTH_NONE);
  writer.uint16(DISK_FIRST);
  writer.uint16(ATTRIBUTES_NONE); // internal
  writer.uint32(ATTRIBUTES_NONE); // external
  writer.uint32(entry.offsetNeedsZip64 ? SENTINEL_32 : entry.localHeaderOffset);
  writer.ascii(entry.name);
  if (centralExtraLength(entry) > 0) {
    writer.uint16(ZIP64_EXTRA_ID);
    writer.uint16(centralExtraLength(entry) - EXTRA_HEADER_LENGTH);
    if (entry.sizesNeedZip64) {
      writer.uint64(entry.size); // uncompressed size
      writer.uint64(entry.size); // compressed size
    }
    if (entry.offsetNeedsZip64) writer.uint64(entry.localHeaderOffset);
  }
  return writer.done();
}

/**
 * The records after the central directory, which end the archive: the ZIP64 end of central
 * directory record and its locator when a count, size or offset needs them, then the end of
 * central directory record without a comment. A field too small for its value holds `0xFFFF` or
 * `0xFFFFFFFF`, and its value is in the ZIP64 record.
 *
 * @throws {InvalidZipRecordError} if a number does not fit its field.
 */
export function storedZipEndRecords(plan: StoredZipPlan): Uint8Array {
  return zipEndRecords({
    entryCount: plan.entries.length,
    centralDirectorySize: plan.centralDirectorySize,
    centralDirectoryOffset: plan.centralDirectoryOffset,
    countNeedsZip64: plan.countNeedsZip64,
    centralDirectorySizeNeedsZip64: plan.centralDirectorySizeNeedsZip64,
    centralDirectoryOffsetNeedsZip64: plan.centralDirectoryOffsetNeedsZip64,
  });
}

/**
 * `storedZipEndRecords` from the values alone, without the entries. Internal: `hasIntactEndRecord`
 * rebuilds the end records an archive claims and compares them byte for byte.
 *
 * @throws {InvalidZipRecordError} if a number does not fit its field.
 */
export function zipEndRecords(values: ZipEndValues): Uint8Array {
  const zip64 = needsZip64End(values);
  const writer = new RecordWriter((zip64 ? ZIP64_END_LENGTH : 0) + END_LENGTH);
  if (zip64) writeZip64End(writer, values);

  writer.uint32(END_SIGNATURE);
  writer.uint16(DISK_FIRST); // this disk
  writer.uint16(DISK_FIRST); // disk with the central directory
  const countField = values.countNeedsZip64 ? SENTINEL_16 : values.entryCount;
  writer.uint16(countField); // entries on this disk
  writer.uint16(countField); // entries in total
  writer.uint32(values.centralDirectorySizeNeedsZip64 ? SENTINEL_32 : values.centralDirectorySize);
  writer.uint32(
    values.centralDirectoryOffsetNeedsZip64 ? SENTINEL_32 : values.centralDirectoryOffset,
  );
  writer.uint16(COMMENT_LENGTH_NONE);
  return writer.done();
}

function writeZip64End(writer: RecordWriter, plan: ZipEndValues): void {
  const count = plan.entryCount;
  writer.uint32(ZIP64_END_SIGNATURE);
  writer.uint64(ZIP64_END_REMAINING_LENGTH);
  writer.uint16(VERSION_MADE_BY);
  writer.uint16(VERSION_ZIP64);
  writer.uint32(DISK_FIRST); // this disk
  writer.uint32(DISK_FIRST); // disk with the central directory
  writer.uint64(count); // entries on this disk
  writer.uint64(count); // entries in total
  writer.uint64(plan.centralDirectorySize);
  writer.uint64(plan.centralDirectoryOffset);

  writer.uint32(ZIP64_LOCATOR_SIGNATURE);
  writer.uint32(DISK_FIRST); // disk with the ZIP64 end record
  // The ZIP64 end record follows the central directory directly.
  writer.uint64(plan.centralDirectoryOffset + plan.centralDirectorySize);
  writer.uint32(DISK_COUNT);
}

function assertEntryName(name: string): void {
  if (!isZipEntryName(name)) throw new InvalidZipRecordError('name');
}

/** Flags, method, DOS time and date and CRC-32: the same in the local and the central header. */
function writeFixedEntryFields(writer: RecordWriter, crc32: number): void {
  writer.uint16(FLAGS_NONE);
  writer.uint16(METHOD_STORED);
  writer.uint16(DOS_TIME_MIDNIGHT);
  writer.uint16(DOS_DATE_1980_01_01);
  writer.uint32(crc32);
}

/**
 * 45 if the entry uses ZIP64 in its local or its central header, else 10. Both headers carry the
 * same value, so a reader that compares them finds no difference.
 */
function versionNeeded(
  entry: Pick<PlannedZipEntry, 'sizesNeedZip64' | 'offsetNeedsZip64'>,
): number {
  return entry.sizesNeedZip64 || entry.offsetNeedsZip64 ? VERSION_ZIP64 : VERSION_STORED;
}

/** The local ZIP64 extra field holds both sizes or is left out (APPNOTE 4.5.3). */
function localExtraLength(entry: Pick<PlannedZipEntry, 'sizesNeedZip64'>): number {
  return entry.sizesNeedZip64 ? EXTRA_HEADER_LENGTH + 2 * UINT64_LENGTH : 0;
}

/** The central ZIP64 extra field holds both sizes, the offset, both, or is left out. */
function centralExtraLength(
  entry: Pick<PlannedZipEntry, 'sizesNeedZip64' | 'offsetNeedsZip64'>,
): number {
  const values = (entry.sizesNeedZip64 ? 2 : 0) + (entry.offsetNeedsZip64 ? 1 : 0);
  return values === 0 ? 0 : EXTRA_HEADER_LENGTH + values * UINT64_LENGTH;
}

/**
 * Builder: writes little-endian fields into a record of a known length, one after the other. A
 * field past the end throws (`DataView`); the tests pin every record's length, so none is left
 * short. A value that does not fit its field throws `InvalidZipRecordError`, since `DataView`
 * would wrap it silently. Exported for its tests only; it stays out of `index.ts`.
 */
export class RecordWriter {
  private readonly bytes: Uint8Array;
  private readonly view: DataView;
  private position = 0;

  constructor(length: number) {
    this.bytes = new Uint8Array(length);
    this.view = new DataView(this.bytes.buffer);
  }

  uint16(value: number): void {
    if (!isIntegerWithin(value, MAX_UINT16)) throw new InvalidZipRecordError('uint16');
    this.view.setUint16(this.position, value, true);
    this.position += 2;
  }

  uint32(value: number): void {
    if (!isIntegerWithin(value, MAX_UINT32)) throw new InvalidZipRecordError('uint32');
    this.view.setUint32(this.position, value, true);
    this.position += 4;
  }

  /** A safe integer as 64 bits: the low and the high 32 bits, little-endian. */
  uint64(value: number): void {
    if (!Number.isSafeInteger(value) || value < 0) throw new InvalidZipRecordError('uint64');
    this.uint32(value % UINT32_RANGE);
    this.uint32(Math.floor(value / UINT32_RANGE));
  }

  /** Printable ASCII, one byte per character; any other code unit throws instead of truncating. */
  ascii(text: string): void {
    for (let index = 0; index < text.length; index += 1) {
      const codeUnit = text.charCodeAt(index);
      if (codeUnit < MIN_PRINTABLE_ASCII || codeUnit > MAX_PRINTABLE_ASCII) {
        throw new InvalidZipRecordError('ascii');
      }
      this.bytes[this.position + index] = codeUnit;
    }
    this.position += text.length;
  }

  done(): Uint8Array {
    return this.bytes;
  }
}

/** Whether `value` is an integer from 0 to `max`. */
function isIntegerWithin(value: number, max: number): boolean {
  return Number.isInteger(value) && value >= 0 && value <= max;
}
