/**
 * B8 of a backup, the read-back (ADR-0012 §3, ADR-0020 §1): before `<name>.zip.partial` may be
 * renamed to its final name, it is read back in full with the restore reader and compared with
 * what B6 and B7 wrote (`WrittenBackupArchive`). Only a backup that passes is ever renamed, so a
 * final name always means complete and verified.
 *
 * Template Method: `readBackBackupArchive` runs the checks in this fixed order, each only after
 * the one before passed:
 * 1. the file's size is the archive size B7 wrote;
 * 2. `readBackupManifestBytes`: the manifest's container part (R1);
 * 3. `readBackupManifestAtSchemaVersion` at the snapshot's `schemaVersion` – never the app's, so a
 *    backup in safe mode, whose schema can be newer than the app's, reads back as well;
 * 4. the manifest's entries are B7's, in number, order, name, size and SHA-256;
 * 5. `copyBackupEntries` (R2) through a sink that only hashes, so the whole archive is compared
 *    with the layout the manifest gives and every CRC-32 with the entry's data;
 * 6. the SHA-256 of every entry's data read back (R3) and its CRC-32 are B6's. The SHA-256 also
 *    finds a changed entry whose CRC-32 still matches.
 *
 * A passed read-back proves the bytes the file returns now. expo-file-system has no `fsync`
 * (SDK 58), so it cannot prove they are on the storage yet (ADR-0020, "Consequences").
 *
 * It only reads: it opens the partial file read-only and writes, renames and deletes nothing. The
 * rename, the cancel check before it and B9 belong to the backup service (#221). It logs nothing;
 * a caller logs a failure only in dev builds, and then only `name`, `code` and `step`.
 */
import {
  copyBackupEntries,
  crc32,
  readBackupManifestAtSchemaVersion,
  readBackupManifestBytes,
  type BackupEntrySink,
  type BackupErrorDetail,
  type BackupManifestEntry,
  type BackupSnapshot,
  type Result,
  type ZipByteSource,
} from '@nordbrise/home-core';

import {
  BackupArchiveError,
  readingFile,
  type BackupArchiveFiles,
  type WrittenBackupArchive,
  type WrittenBackupEntry,
} from './backup-archive';
import { createFileHandleByteSource } from './file-handle-byte-source';
import { createHashingEntrySink } from './hashing-entry-sink';
import type { CreateSha256 } from './sha256';

/** What `readBackBackupArchive` needs besides the snapshot and the written archive. */
export interface ReadBackBackupArchiveOptions {
  /** Read access only: B8 never writes. On the device, `createExpoBackupArchiveFiles`. */
  readonly files: Pick<BackupArchiveFiles, 'openForReading'>;
  readonly createSha256: CreateSha256;
}

/** Which check of the read-back failed; for tests and dev diagnostics, never shown or stored. */
export type ReadBackCheck =
  /** The file's size is not B7's archive size. */
  | 'archive-size'
  /** `readBackupManifestBytes` refused the file. */
  | 'manifest-bytes'
  /** `readBackupManifestAtSchemaVersion` refused the manifest. */
  | 'manifest'
  /** The manifest's entries differ from B7's. */
  | 'entries'
  /** `copyBackupEntries` refused the archive (records, layout, a CRC-32 against its data). */
  | 'entry-data'
  /** An entry's SHA-256 read back differs from B6's. */
  | 'sha256'
  /** An entry's CRC-32 read back differs from B6's. */
  | 'crc32';

/**
 * A check of the read-back failed: the written file is not what B7 wrote. Internal; always
 * mapped to `archive-failed` `B8` `error`, as its hidden `cause`. `detail` is the reader's result,
 * if a reader refused; codes only, never a path.
 */
export class ReadBackMismatchError extends Error {
  override readonly name = 'ReadBackMismatchError';
  readonly code = 'readBackMismatch';
  readonly check: ReadBackCheck;
  readonly detail: BackupErrorDetail | null;

  constructor(check: ReadBackCheck, detail: BackupErrorDetail | null = null) {
    super(`the backup read back differs from the written one: ${check}`);
    this.check = check;
    this.detail = detail;
  }
}

/**
 * B8's read-back of `archive`, written by `writeBackupArchive` from `snapshot`. Resolves only if
 * every check passed; the caller may then rename the partial file. Opens the partial file once,
 * read-only, and closes it on every path.
 *
 * @throws {BackupArchiveError} only, always `archive-failed` with step `B8` and reason `error`,
 *   whatever failed (ADR-0020 §1): a reader result that is not ok – mapped by its being not ok,
 *   whatever its `code`, and never by a `resultCode` – a mismatch (`ReadBackMismatchError`), or
 *   any thrown error (open, read, close, the SHA-256 port, a bug). The original is the hidden
 *   `cause`; `backup-corrupted` and `backup-not-recognized` never reach the caller.
 */
export async function readBackBackupArchive(
  snapshot: Pick<BackupSnapshot, 'schemaVersion'>,
  archive: WrittenBackupArchive,
  options: ReadBackBackupArchiveOptions,
): Promise<void> {
  try {
    await readingFile(options.files, archive.partialPath, (handle) =>
      verifyArchive(createFileHandleByteSource(handle), {
        schemaVersion: snapshot.schemaVersion,
        archive,
        createSha256: options.createSha256,
      }),
    );
  } catch (error) {
    throw new BackupArchiveError({ code: 'archive-failed', step: 'B8', reason: 'error' }, error);
  }
}

/** What `verifyArchive` compares the source with. */
interface Expected {
  readonly schemaVersion: number;
  readonly archive: WrittenBackupArchive;
  readonly createSha256: CreateSha256;
}

/** Checks 1–6 of the module comment, in order. */
async function verifyArchive(source: ZipByteSource, expected: Expected): Promise<void> {
  const { archive } = expected;
  if (source.size !== archive.archiveSize) throw new ReadBackMismatchError('archive-size');

  const manifestBytes = accepted(await readBackupManifestBytes(source), 'manifest-bytes');
  const manifest = accepted(
    readBackupManifestAtSchemaVersion(manifestBytes, {
      fileSize: source.size,
      schemaVersion: expected.schemaVersion,
    }),
    'manifest',
  );
  if (!sameManifestEntries(manifest.entries, archive.entries)) {
    throw new ReadBackMismatchError('entries');
  }

  const checksums = createChecksumSink();
  const sink = createHashingEntrySink(checksums.sink, expected.createSha256);
  accepted(
    await copyBackupEntries({ source, manifestBytes, entries: manifest.entries, sink }),
    'entry-data',
  );
  accepted(sink.verifyDigests(archive.entries), 'sha256');
  if (!sameChecksums(checksums.read(), archive.entries)) throw new ReadBackMismatchError('crc32');
}

/** The value of an ok `result`; any other result fails `check`, whatever its code. */
function accepted<T>(result: Result<T, BackupErrorDetail>, check: ReadBackCheck): T {
  if (!result.ok) throw new ReadBackMismatchError(check, result.error);
  return result.value;
}

/** Whether the manifest read back lists exactly B7's entries, in the same order. */
function sameManifestEntries(
  read: readonly BackupManifestEntry[],
  written: readonly WrittenBackupEntry[],
): boolean {
  return (
    read.length === written.length &&
    read.every((entry, index) => {
      const expected = written[index];
      return (
        expected !== undefined &&
        entry.path === expected.path &&
        entry.size === expected.size &&
        entry.sha256 === expected.sha256
      );
    })
  );
}

/** The CRC-32 of one entry's data as read back. */
interface ReadChecksum {
  readonly path: string;
  readonly crc32: number;
}

/**
 * A sink that discards every chunk and keeps only each entry's CRC-32, in the order the entries
 * were opened. Nothing is written anywhere.
 */
function createChecksumSink(): {
  readonly sink: BackupEntrySink;
  read(): readonly ReadChecksum[];
} {
  const checksums: { path: string; crc32: number }[] = [];
  return {
    sink: {
      openEntry: (entry) => {
        const record = { path: entry.path, crc32: 0 };
        checksums.push(record);
        return Promise.resolve({
          write: (chunk) => {
            record.crc32 = crc32(chunk, record.crc32);
            return Promise.resolve();
          },
          close: () => Promise.resolve(),
        });
      },
    },
    read: () => checksums,
  };
}

/** Whether every entry was read back once, in order, with B6's CRC-32. */
function sameChecksums(
  read: readonly ReadChecksum[],
  written: readonly WrittenBackupEntry[],
): boolean {
  return (
    read.length === written.length &&
    read.every((checksum, index) => {
      const expected = written[index];
      return (
        expected !== undefined &&
        checksum.path === expected.path &&
        checksum.crc32 === expected.crc32
      );
    })
  );
}
