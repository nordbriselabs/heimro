/** The public part of the backup module, re-exported by `src/index.ts`. */
export type { CheckCopy, OpenCheckCopy, OpenedCheckCopy, SnapshotChecks } from './check-copy';
export { checkRestoreHeader, isUnusedStagingHeader, SQLITE_HEADER_BYTES } from './checks/header';
export type { OpenScratchDatabase, ScratchDatabase } from './checks/reference-schema';
export {
  BackupError,
  type BackupCorruptedReason,
  type BackupErrorCode,
  type BackupErrorDetail,
  type BackupTooLargeDetail,
  type RestoreCheckStep,
} from './errors';
export { readReferencedStoredFiles } from './file-paths';
export {
  readBackupManifest,
  readBackupManifestAtSchemaVersion,
  type ManifestVerdict,
  type ReadBackupManifestAtSchemaVersionOptions,
  type ReadBackupManifestOptions,
} from './manifest';
export type { BackupManifest, BackupManifestEntry } from './manifest-types';
export {
  checkBackupManifestCaps,
  encodeBackupManifest,
  measureBackupManifest,
  type BackupManifestInput,
} from './manifest-writer';
export { isStoredFilePath } from './path-rule';
export {
  selectPurgedFilesToDelete,
  type PurgedFilesHold,
  type PurgedFilesSelection,
  type SelectPurgedFilesOptions,
} from './purged-files';
export {
  readStoredRestoreNumber,
  restoreNumberOf,
  storedRestoreNumberOf,
  writeRestoreNumber,
  type StoredRestoreNumber,
} from './restore-number';
export {
  createBackupSnapshot,
  type BackupSnapshot,
  type CreateBackupSnapshotOptions,
} from './snapshot';
export {
  checkStagedBackup,
  type CheckedStagedBackup,
  type CheckStagedBackupOptions,
  type ReadStagedHeader,
} from './staged-backup';
export {
  STORAGE_RESERVE_BYTES,
  type BackupSnapshotFile,
  type BackupSnapshotFiles,
} from './working-copy';
export {
  copyBackupEntries,
  crc32,
  END_RECORDS_MAX_LENGTH,
  hasIntactEndRecord,
  planBackupZip,
  planStoredZip,
  storedZipCentralHeader,
  storedZipEndRecords,
  storedZipLocalHeader,
  readBackupManifestBytes,
  ZIP_READ_CHUNK_BYTES,
  type BackupEntrySink,
  type BackupEntryWriter,
  type CopyBackupEntriesOptions,
  type PlannedZipEntry,
  type StoredZipEntry,
  type StoredZipPlan,
  type ZipByteSource,
} from './zip';
