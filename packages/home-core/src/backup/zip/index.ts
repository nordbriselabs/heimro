/**
 * Facade: the public part of the ZIP writer for stored entries and of the strict reader of backup
 * format v1, re-exported by `src/index.ts`. The planner and reader with adjustable ZIP64 limits
 * (`planZip`, `copyBackupEntriesWithin`), the name rules (`isZipEntryName`, `NameRegister`), the
 * record builder (`RecordWriter`), the `SequentialReader` and the error classes stay internal.
 *
 * How the app writes an archive, streaming the file data itself:
 * 1. `crc32` over each entry's data, chunk by chunk (B6).
 * 2. `planStoredZip` (or `planBackupZip` for a backup) with every name, size and CRC-32.
 * 3. Per planned entry: `storedZipLocalHeader`, then the entry's data, exactly `size` bytes.
 * 4. Per planned entry: `storedZipCentralHeader`; then `storedZipEndRecords`.
 *
 * How the app reads a backup: `readBackupManifestBytes`, `readBackupManifest`, the space check,
 * then `copyBackupEntries` (see `backup-reader.ts`). `hasIntactEndRecord` checks a finished ZIP
 * before it is shared or relied on.
 */
export { planBackupZip } from './backup-order';
export {
  copyBackupEntries,
  readBackupManifestBytes,
  type BackupEntrySink,
  type BackupEntryWriter,
  type CopyBackupEntriesOptions,
} from './backup-reader';
export { ZIP_READ_CHUNK_BYTES, type ZipByteSource } from './byte-source';
export { crc32 } from './crc32';
export { END_RECORDS_MAX_LENGTH, hasIntactEndRecord } from './end-record';
export {
  planStoredZip,
  type PlannedZipEntry,
  type StoredZipEntry,
  type StoredZipPlan,
} from './plan';
export { storedZipCentralHeader, storedZipEndRecords, storedZipLocalHeader } from './records';
