/**
 * The strict reader of backup format v1 (ADR-0012, section 1, R1 and R2): the gate a backup file
 * from outside passes before anything of it is staged. It accepts only an archive that is byte
 * for byte what `planBackupZip` and the record functions write for the manifest's entries; the
 * first deviation stops it with `backup-corrupted` (or `backup-not-recognized` for a file that
 * does not start with a stored `manifest.json`).
 *
 * Three steps:
 * 1. `readBackupManifestBytes` (R1, container part): the bytes of `manifest.json`.
 * 2. The app reads them with `readBackupManifest` (version rules, schema, path rule; R1), then
 *    checks the space (section 7). B8 reads back a backup it just wrote with
 *    `readBackupManifestAtSchemaVersion` instead, at its snapshot's schema version.
 * 3. `copyBackupEntries` (R2): rebuilds the expected archive from the manifest, compares every
 *    record and passes each entry's data, exactly its size, to the app's sink.
 *
 * The SHA-256 of each entry (R3) is the sink's: it hashes what it is given, and the app compares
 * the digests with the manifest once `copyBackupEntries` succeeded.
 */

import type { Result } from '../../entities/validation';
import type { BackupCorruptedReason, BackupErrorDetail } from '../errors';
import { MANIFEST_ENTRY, MANIFEST_MAX_BYTES } from '../format';
import type { BackupManifestEntry } from '../manifest-types';
import { planBackupZipWithin } from './backup-order';
import {
  equalBytes,
  SequentialReader,
  ZIP_READ_CHUNK_BYTES,
  type ZipByteSource,
} from './byte-source';
import { crc32 } from './crc32';
import {
  ZIP_FIELD_LIMITS,
  type PlannedZipEntry,
  type StoredZipPlan,
  type ZipFieldLimits,
} from './plan';
import {
  CRC32_FIELD_LENGTH,
  LOCAL_HEADER_CRC32_OFFSET,
  LOCAL_HEADER_FIXED_LENGTH,
  LOCAL_HEADER_SIGNATURE,
  METHOD_STORED,
  storedZipCentralHeader,
  storedZipEndRecords,
  storedZipLocalHeader,
} from './records';

/** Offsets in a local file header (APPNOTE 4.3.7). */
const FLAGS_OFFSET = 6;
const METHOD_OFFSET = 8;
const COMPRESSED_SIZE_OFFSET = 18;
const UNCOMPRESSED_SIZE_OFFSET = 22;
const NAME_LENGTH_OFFSET = 26;
const EXTRA_LENGTH_OFFSET = 28;

/**
 * General purpose flags that make an entry unreadable without more than its local header (APPNOTE
 * 4.4.4): bit 0, encrypted (strong encryption and a masked header need it too), and bit 3, sizes
 * and CRC-32 in a data descriptor after the data.
 */
const FLAG_ENCRYPTED = 0x0001;
const FLAG_DATA_DESCRIPTOR = 0x0008;

/** `manifest.json` as the bytes of a stored name (ASCII). */
const MANIFEST_NAME_BYTES = Uint8Array.from(MANIFEST_ENTRY, (character) => character.charCodeAt(0));

const NOT_RECOGNIZED: BackupErrorDetail = { code: 'backup-not-recognized' };

/**
 * Port: where `copyBackupEntries` puts the entries after the manifest. A restore creates each
 * target new as a regular file in `restore-staging/` and hashes what it writes (R2, R3); B8 only
 * hashes.
 */
export interface BackupEntrySink {
  /**
   * Opens the target of `entry`. Called once per manifest entry, in manifest order, and only
   * after the entry's local header matched, so no byte of an unlisted entry is ever given out.
   */
  openEntry(entry: BackupManifestEntry): Promise<BackupEntryWriter>;
}

/** The target of one entry, as `BackupEntrySink.openEntry` opened it. */
export interface BackupEntryWriter {
  /**
   * The next chunk of the entry's data, at most `ZIP_READ_CHUNK_BYTES`, in order. The chunk may
   * be a view into a larger read; the writer must not change it.
   */
  write(chunk: Uint8Array): Promise<void>;
  /**
   * Called once after the entry's last chunk, also when the copy then fails (truncated data,
   * wrong CRC-32), or after `write` or a read of the source threw.
   *
   * `close()` never means "entry valid": it comes before the CRC-32 check and also after a
   * failure. Only an `ok` result of `copyBackupEntries` plus the app's SHA-256 check against the
   * manifest (R3) confirm an entry, so an adapter must not move, rename or otherwise take over
   * the target here.
   *
   * If `write` or a read threw, an error thrown here is dropped and that first error is passed
   * on unchanged; otherwise an error thrown here is passed on.
   */
  close(): Promise<void>;
}

/** Input of `copyBackupEntries`. */
export interface CopyBackupEntriesOptions {
  /** The archive, the same one `readBackupManifestBytes` read. */
  readonly source: ZipByteSource;
  /** The bytes `readBackupManifestBytes` returned. */
  readonly manifestBytes: Uint8Array;
  /** The entries of the manifest read from `manifestBytes`, in its order. */
  readonly entries: readonly BackupManifestEntry[];
  readonly sink: BackupEntrySink;
}

/**
 * R1, the container part: the bytes of the first entry, which must be a stored `manifest.json`
 * at byte 0. Its size is checked against `MANIFEST_MAX_BYTES` before it is read, and its CRC-32
 * after. Only what every format version keeps (ADR-0012, section 2) is checked here, so a newer
 * backup still reads as `backup-newer`; `copyBackupEntries` checks the rest against format v1.
 *
 * Results: `backup-not-recognized` if the file does not start with a local header of a stored,
 * unencrypted `manifest.json` with its sizes in the header; `backup-corrupted` with reason
 * `manifest` if it is larger than the cap, `container` if its sizes differ or the file ends
 * inside it, `hash` if its CRC-32 is wrong.
 *
 * @throws {RangeError} if `source.size` is no non-negative safe integer (a bug in the adapter).
 * @throws {InvalidZipSourceReadError} if the source returns more than asked for.
 */
export async function readBackupManifestBytes(
  source: ZipByteSource,
): Promise<Result<Uint8Array, BackupErrorDetail>> {
  assertSourceSize(source);
  const reader = new SequentialReader(source);
  const header = await reader.readExactly(LOCAL_HEADER_FIXED_LENGTH);
  if (header === null) return failure(NOT_RECOGNIZED);
  const view = viewOf(header);
  const flags = view.getUint16(FLAGS_OFFSET, true);
  const nameLength = view.getUint16(NAME_LENGTH_OFFSET, true);
  if (
    view.getUint32(0, true) !== LOCAL_HEADER_SIGNATURE ||
    view.getUint16(METHOD_OFFSET, true) !== METHOD_STORED ||
    (flags & (FLAG_ENCRYPTED | FLAG_DATA_DESCRIPTOR)) !== 0 ||
    nameLength !== MANIFEST_NAME_BYTES.length
  ) {
    return failure(NOT_RECOGNIZED);
  }
  const name = await reader.readExactly(nameLength);
  if (name === null || !equalBytes(name, MANIFEST_NAME_BYTES)) return failure(NOT_RECOGNIZED);

  const size = view.getUint32(UNCOMPRESSED_SIZE_OFFSET, true);
  if (view.getUint32(COMPRESSED_SIZE_OFFSET, true) !== size) return corrupted('container');
  // Before a byte of it is read (ADR-0012, R1). A ZIP64 size (`0xFFFFFFFF`) is over the cap too.
  if (size > MANIFEST_MAX_BYTES) return corrupted('manifest');
  const extra = await reader.readExactly(view.getUint16(EXTRA_LENGTH_OFFSET, true));
  const bytes = extra === null ? null : await reader.readExactly(size);
  if (bytes === null) return corrupted('container');
  if (crc32(bytes) !== view.getUint32(LOCAL_HEADER_CRC32_OFFSET, true)) return corrupted('hash');
  return { ok: true, value: bytes };
}

/**
 * R2: reads the whole archive against the layout `planBackupZip` gives for `manifest.json` and
 * the manifest's entries, and passes each entry's data to `options.sink`. In order:
 * - the file is exactly as large as that layout, so no byte follows the end records;
 * - the manifest's local header and bytes, byte for byte;
 * - per entry, right where the previous one ends: its local header, compared byte for byte
 *   except the CRC-32 (known only after the data), then exactly `size` bytes to the sink, then
 *   the CRC-32 of what was copied against the one in the header;
 * - the central directory with those CRC-32 values and the end records, byte for byte, and then
 *   the end of the file.
 * So a data descriptor, another method, other flags, a directory entry, an entry not in the
 * manifest (such as `home.db-wal`), another name in the local header or the central directory, a
 * different size, a gap, a comment and a cut file all fail. Every 64-bit value is compared with
 * one the writer computed, so none beyond `Number.MAX_SAFE_INTEGER` passes.
 *
 * Results: `backup-corrupted` with reason `container` for any deviation of the records or the
 * file size, `hash` for a CRC-32 that does not match the data. Entries opened before a failure
 * may have received data; the app discards the staging.
 *
 * @throws {RangeError} if `source.size` is no non-negative safe integer (a bug in the adapter).
 * @throws {InvalidZipSourceReadError} if the source returns more than asked for.
 * @throws {BackupZipOrderError} or {InvalidZipEntryError} if `entries` are not those of a checked
 *   manifest (a bug in the caller).
 * @throws {ZipArchiveTooLargeError} if the layout of `entries` would exceed
 *   `Number.MAX_SAFE_INTEGER` bytes (a bug in the caller: a checked manifest fits its file).
 * @throws a read, write or close error of the ports as it is; if `close` throws after a read or
 *   `write` threw, the first error (see `BackupEntryWriter.close`).
 */
export function copyBackupEntries(
  options: CopyBackupEntriesOptions,
): Promise<Result<null, BackupErrorDetail>> {
  return copyBackupEntriesWithin(options, ZIP_FIELD_LIMITS);
}

/**
 * `copyBackupEntries` with the given ZIP64 limits. Internal: tests lower them to read ZIP64
 * archives of a few bytes; it stays out of `src/index.ts`.
 */
export async function copyBackupEntriesWithin(
  { source, manifestBytes, entries, sink }: CopyBackupEntriesOptions,
  limits: ZipFieldLimits,
): Promise<Result<null, BackupErrorDetail>> {
  assertSourceSize(source);
  const plan = planBackupZipWithin(
    [
      { name: MANIFEST_ENTRY, size: manifestBytes.length, crc32: crc32(manifestBytes) },
      // The CRC-32 values are not known yet; the planned layout does not depend on them.
      ...entries.map(({ path, size }) => ({ name: path, size, crc32: 0 })),
    ],
    limits,
  );
  if (plan.archiveSize !== source.size) return corrupted('container');

  const reader = new SequentialReader(source);
  const manifestEntry = itemAt(plan.entries, 0);
  if (!(await reader.matches([storedZipLocalHeader(manifestEntry), manifestBytes]))) {
    return corrupted('container');
  }

  const checksums: number[] = [manifestEntry.crc32];
  for (const [index, entry] of entries.entries()) {
    // Entry i of the manifest is entry i + 1 of the archive, after `manifest.json`.
    const planned = itemAt(plan.entries, index + 1);
    const copied = await copyEntry(reader, planned, () => sink.openEntry(entry));
    if (!copied.ok) return copied;
    checksums.push(copied.value);
  }

  if (!(await reader.matches(centralDirectoryAndEnd(plan, checksums)))) {
    return corrupted('container');
  }
  if ((await reader.read(1)).length !== 0) return corrupted('container');
  return { ok: true, value: null };
}

/**
 * One entry after the manifest: its local header, then its data to the writer `open` gives.
 * The CRC-32 of the copied data if it matches the header's.
 */
async function copyEntry(
  reader: SequentialReader,
  planned: PlannedZipEntry,
  open: () => Promise<BackupEntryWriter>,
): Promise<Result<number, BackupErrorDetail>> {
  const expected = storedZipLocalHeader(planned);
  const header = await reader.readExactly(expected.length);
  if (header === null || !equalOutsideCrc32(header, expected)) return corrupted('container');

  const writer = await open();
  let checksum: number | null;
  try {
    checksum = await copyData(reader, planned.size, writer);
  } catch (copyError) {
    await closeAfterFailedCopy(writer);
    throw copyError;
  }
  await writer.close();
  if (checksum === null) return corrupted('container');
  if (checksum !== viewOf(header).getUint32(LOCAL_HEADER_CRC32_OFFSET, true)) {
    return corrupted('hash');
  }
  return { ok: true, value: checksum };
}

/**
 * Closes `writer` after `write` or a read of the source threw. An error of `close` is dropped on
 * purpose: the copy's error is the cause and the one the app can act on (a full disk becomes
 * "free up space"), while a failing close is only its consequence, and the app discards the
 * staging either way. Attaching it as `cause` would change an error object the adapter owns.
 */
async function closeAfterFailedCopy(writer: BackupEntryWriter): Promise<void> {
  try {
    await writer.close();
  } catch {
    // Dropped, see above: the caller rethrows the copy's error.
  }
}

/** Copies exactly `size` bytes to `writer`; their CRC-32, or null if the file ends first. */
async function copyData(
  reader: SequentialReader,
  size: number,
  writer: BackupEntryWriter,
): Promise<number | null> {
  let checksum = 0;
  let remaining = size;
  while (remaining > 0) {
    const chunk = await reader.read(Math.min(remaining, ZIP_READ_CHUNK_BYTES));
    if (chunk.length === 0) return null;
    checksum = crc32(chunk, checksum);
    await writer.write(chunk);
    remaining -= chunk.length;
  }
  return checksum;
}

/**
 * The expected central directory and end records, one record at a time, so the central
 * directory of 100,000 entries is never held in memory at once.
 */
function* centralDirectoryAndEnd(
  plan: StoredZipPlan,
  checksums: readonly number[],
): Generator<Uint8Array> {
  for (const [index, entry] of plan.entries.entries()) {
    yield storedZipCentralHeader({ ...entry, crc32: itemAt(checksums, index) });
  }
  yield storedZipEndRecords(plan);
}

/** Whether two local headers of equal length match in every byte but the CRC-32 field. */
function equalOutsideCrc32(actual: Uint8Array, expected: Uint8Array): boolean {
  const crcEnd = LOCAL_HEADER_CRC32_OFFSET + CRC32_FIELD_LENGTH;
  return (
    equalBytes(
      actual.subarray(0, LOCAL_HEADER_CRC32_OFFSET),
      expected.subarray(0, LOCAL_HEADER_CRC32_OFFSET),
    ) && equalBytes(actual.subarray(crcEnd), expected.subarray(crcEnd))
  );
}

/**
 * `items[index]`, which the caller knows to exist: the plan has one entry per name it was given.
 * Throws instead of reading on with `undefined`.
 */
function itemAt<T>(items: readonly T[], index: number): T {
  const item = items[index];
  if (item === undefined) throw new RangeError(`no item at index ${index}`);
  return item;
}

function assertSourceSize(source: ZipByteSource): void {
  if (!Number.isSafeInteger(source.size) || source.size < 0) {
    throw new RangeError('source.size must be a non-negative safe integer');
  }
}

function viewOf(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

function corrupted(reason: BackupCorruptedReason): {
  readonly ok: false;
  readonly error: BackupErrorDetail;
} {
  return failure({ code: 'backup-corrupted', reason });
}

function failure(error: BackupErrorDetail): {
  readonly ok: false;
  readonly error: BackupErrorDetail;
} {
  return { ok: false, error };
}
