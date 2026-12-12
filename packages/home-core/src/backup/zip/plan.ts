/**
 * The layout of a ZIP archive of stored entries (method 0; ADR-0012, section 1), planned before a
 * byte is written: where each local header starts, which fields need ZIP64, where the central
 * directory lies and how large the archive becomes. Pure; the record bytes come from
 * `records.ts`, the file data from the app.
 *
 * Sizes and CRC-32 are known before writing (B6 computes them in one pass), so the archive needs
 * no data descriptors, and the entries lie back to back: the header of entry i+1 starts where the
 * data of entry i ends, and the central directory follows the last entry's data.
 */

import { isZipEntryName, NameRegister, type EntryNameClash } from './entry-name';
import {
  centralHeaderLength,
  END_LENGTH,
  localHeaderLength,
  needsZip64End,
  ZIP64_END_LENGTH,
  type Zip64EndFlags,
} from './records';

/** One entry as the caller describes it, before the layout is planned. */
export interface StoredZipEntry {
  /**
   * The entry name, stored as it is (`isZipEntryName`): `/`-separated segments of `A-Z`, `a-z`,
   * `0-9`, `.`, `_`, `-`, each starting with a letter or digit, at most 65,535 characters. No two
   * names of an archive are equal after ASCII lower-casing, and no name is another followed by
   * `/…` (a file and a folder at once).
   */
  readonly name: string;
  /** Size of the entry's data in bytes; a non-negative safe integer. */
  readonly size: number;
  /** CRC-32 of the entry's data (`crc32`); an unsigned 32-bit integer. */
  readonly crc32: number;
}

/** One entry of a planned archive, with its place and the ZIP64 fields it needs. */
export interface PlannedZipEntry extends StoredZipEntry {
  /** Offset of the entry's local header from the start of the archive. */
  readonly localHeaderOffset: number;
  /** Whether the sizes go into a ZIP64 extra field, in the local and the central header. */
  readonly sizesNeedZip64: boolean;
  /** Whether the local header offset goes into the ZIP64 extra field of the central header. */
  readonly offsetNeedsZip64: boolean;
}

/**
 * A planned archive: its entries in archive order, then the central directory and the end
 * records. Only `planStoredZip` and `planBackupZip` create one; the record functions trust it.
 */
export interface StoredZipPlan {
  readonly entries: readonly PlannedZipEntry[];
  /** Offset of the central directory: where the last entry's data ends. */
  readonly centralDirectoryOffset: number;
  /** Size of the central directory in bytes. */
  readonly centralDirectorySize: number;
  /** Whether the entry count is too large for the end record. */
  readonly countNeedsZip64: boolean;
  /** Whether the central directory's size is too large for the end record. */
  readonly centralDirectorySizeNeedsZip64: boolean;
  /** Whether the central directory's offset is too large for the end record. */
  readonly centralDirectoryOffsetNeedsZip64: boolean;
  /** Size of the whole archive in bytes. */
  readonly archiveSize: number;
}

/**
 * From which value on a field of the classic records is too small and ZIP64 takes over. The
 * values themselves are reserved: `0xFFFFFFFF` and `0xFFFF` mark a field as "see ZIP64"
 * (APPNOTE 4.4.1.4, 4.5.3). Tests lower them to force ZIP64 on small archives; the public API
 * always uses `ZIP_FIELD_LIMITS`.
 */
export interface ZipFieldLimits {
  /** Sizes and offsets at or above this go to ZIP64. */
  readonly field32: number;
  /** An entry count at or above this goes to ZIP64. */
  readonly field16: number;
}

/** The limits of the ZIP format itself. */
export const ZIP_FIELD_LIMITS: ZipFieldLimits = Object.freeze({
  field32: 0xffffffff,
  field16: 0xffff,
});

/** Largest CRC-32 value. */
const MAX_CRC32 = 0xffffffff;

/**
 * Why an entry cannot go into an archive: its name, size or CRC-32 is invalid, or its name
 * clashes with an earlier one (`EntryNameClash`).
 */
export type InvalidZipEntryReason = 'name' | 'size' | 'crc32' | EntryNameClash;

/**
 * An entry given to the planner cannot go into an archive. A wiring error – names, sizes and
 * checksums come from the app's own code – so kept out of the public API; `message` and the data
 * hold no name.
 */
export class InvalidZipEntryError extends Error {
  override readonly name = 'InvalidZipEntryError';
  readonly code = 'invalidZipEntry';

  constructor(
    /** What is wrong with the entry. */
    readonly reason: InvalidZipEntryReason,
    /** The entry's position in the list given. */
    readonly index: number,
  ) {
    super(`ZIP entry ${index} is invalid: ${reason}`);
  }
}

/**
 * The archive would be larger than `Number.MAX_SAFE_INTEGER` bytes, so its offsets could not be
 * computed exactly. Unreachable on a real device; kept out of the public API.
 */
export class ZipArchiveTooLargeError extends Error {
  override readonly name = 'ZipArchiveTooLargeError';
  readonly code = 'zipArchiveTooLarge';

  constructor() {
    super('the ZIP archive would exceed Number.MAX_SAFE_INTEGER bytes');
  }
}

/**
 * The layout of an archive that holds `entries` in the order given, with ZIP64 wherever a size,
 * offset or count reaches the limits of the ZIP format. Equal entries give an equal plan. The
 * names are generic, so support data uses it too; a backup uses `planBackupZip`, which also
 * enforces the entry order of format v1.
 *
 * @throws {InvalidZipEntryError} if an entry's name, size or CRC-32 is invalid, or a name clashes
 *   with another: listed twice, equal after ASCII lower-casing, or a file and a folder at once.
 * @throws {ZipArchiveTooLargeError} if the archive would exceed `Number.MAX_SAFE_INTEGER` bytes.
 */
export function planStoredZip(entries: readonly StoredZipEntry[]): StoredZipPlan {
  return planZip(entries, ZIP_FIELD_LIMITS);
}

/**
 * `planStoredZip` with the given limits. Internal: tests lower the limits to force ZIP64 on small
 * archives; it stays out of `src/index.ts`.
 */
export function planZip(entries: readonly StoredZipEntry[], limits: ZipFieldLimits): StoredZipPlan {
  assertValidEntries(entries);

  let offset = 0;
  let centralDirectorySize = 0;
  const planned = entries.map((entry): PlannedZipEntry => {
    const sizesNeedZip64 = entry.size >= limits.field32;
    const offsetNeedsZip64 = offset >= limits.field32;
    const plannedEntry = {
      name: entry.name,
      size: entry.size,
      crc32: entry.crc32,
      localHeaderOffset: offset,
      sizesNeedZip64,
      offsetNeedsZip64,
    };
    offset = safeSum(offset, localHeaderLength(plannedEntry), entry.size);
    centralDirectorySize = safeSum(centralDirectorySize, centralHeaderLength(plannedEntry));
    return plannedEntry;
  });

  const endFlags: Zip64EndFlags = {
    countNeedsZip64: entries.length >= limits.field16,
    centralDirectorySizeNeedsZip64: centralDirectorySize >= limits.field32,
    centralDirectoryOffsetNeedsZip64: offset >= limits.field32,
  };
  const archiveSize = safeSum(
    offset,
    centralDirectorySize,
    needsZip64End(endFlags) ? ZIP64_END_LENGTH : 0,
    END_LENGTH,
  );

  return {
    entries: planned,
    centralDirectoryOffset: offset,
    centralDirectorySize,
    ...endFlags,
    archiveSize,
  };
}

function assertValidEntries(entries: readonly StoredZipEntry[]): void {
  const names = new NameRegister();
  entries.forEach((entry, index) => {
    if (!isZipEntryName(entry.name)) throw new InvalidZipEntryError('name', index);
    if (!Number.isSafeInteger(entry.size) || entry.size < 0) {
      throw new InvalidZipEntryError('size', index);
    }
    if (!Number.isInteger(entry.crc32) || entry.crc32 < 0 || entry.crc32 > MAX_CRC32) {
      throw new InvalidZipEntryError('crc32', index);
    }
    const clash = names.clashOf(entry.name);
    if (clash !== null) throw new InvalidZipEntryError(clash, index);
    names.add(entry.name);
  });
}

/** The sum of non-negative safe integers, refused once it leaves the safe integer range. */
function safeSum(...values: readonly number[]): number {
  const sum = values.reduce((total, value) => total + value, 0);
  if (!Number.isSafeInteger(sum)) throw new ZipArchiveTooLargeError();
  return sum;
}
