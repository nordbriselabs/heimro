/**
 * Backup archives of format v1 in memory, and the ports of the strict reader over them, for the
 * reader's tests. Node only (test code); never import it from source.
 */

import { createHash } from 'node:crypto';
import type { BackupEntrySink, BackupEntryWriter } from '../backup/zip/backup-reader';
import type { ZipByteSource } from '../backup/zip/byte-source';
import { ZIP_FIELD_LIMITS, type StoredZipPlan, type ZipFieldLimits } from '../backup/zip/plan';
import type { BackupManifestEntry } from '../backup/manifest-types';
import { encodeBackupManifest } from '../backup/manifest-writer';
import { buildStoredZip, type TestZipFile } from './stored-zip';

/** A backup archive with what the reader needs besides the bytes. */
export interface TestBackupArchive {
  readonly bytes: Uint8Array;
  /** The layout, the manifest entry first. */
  readonly plan: StoredZipPlan;
  readonly manifestBytes: Uint8Array;
  readonly entries: readonly BackupManifestEntry[];
}

/** Options of `buildBackupArchive`. */
export interface BuildBackupArchiveOptions {
  /** Forces ZIP64 on small data. */
  readonly limits?: ZipFieldLimits;
  /**
   * What the archive holds after the manifest, if it differs from what the manifest lists: an
   * extra, missing or changed entry for the negative corpus.
   */
  readonly archiveFiles?: readonly TestZipFile[];
}

/**
 * A backup archive of format v1 for `files` (the database first, then `files/…` entries), behind
 * a real manifest from `encodeBackupManifest` that lists them.
 */
export function buildBackupArchive(
  files: readonly TestZipFile[],
  { limits = ZIP_FIELD_LIMITS, archiveFiles = files }: BuildBackupArchiveOptions = {},
): TestBackupArchive {
  const entries = files.map(({ name, data }) => ({
    path: name,
    size: data.length,
    sha256: createHash('sha256').update(data).digest('hex'),
  }));
  const manifest = encodeBackupManifest({
    schemaVersion: 1,
    createdAt: 1_798_761_600_000,
    app: { id: 'de.nordbriselabs.wallory', version: '1.0.0' },
    entries,
    missingFiles: [],
  });
  if (!manifest.ok) throw new Error('the test manifest is too large');
  const { bytes, plan } = buildStoredZip(
    [{ name: 'manifest.json', data: manifest.value }, ...archiveFiles],
    limits,
  );
  return { bytes, plan, manifestBytes: manifest.value, entries };
}

/** Options of `memorySource`. */
export interface MemorySourceOptions {
  /** Most bytes one read returns, below what was asked for: tests chunk boundaries. */
  readonly maxRead?: number;
  /** The size the source reports, if it differs from the bytes it holds. */
  readonly size?: number;
}

/** A `ZipByteSource` over `bytes`, keeping to the port's contract. */
export function memorySource(bytes: Uint8Array, options: MemorySourceOptions = {}): ZipByteSource {
  return {
    size: options.size ?? bytes.length,
    read: (offset, length) =>
      Promise.resolve(
        bytes.slice(offset, offset + Math.min(length, options.maxRead ?? Number.MAX_SAFE_INTEGER)),
      ),
  };
}

/** One entry the recording sink was given. */
export interface RecordedEntry {
  readonly path: string;
  readonly chunks: Uint8Array[];
  closed: boolean;
}

/** A sink that keeps every entry and chunk it is given, copied, in order. */
export function recordingSink(): BackupEntrySink & { readonly entries: RecordedEntry[] } {
  const entries: RecordedEntry[] = [];
  return {
    entries,
    openEntry(entry): Promise<BackupEntryWriter> {
      const recorded: RecordedEntry = { path: entry.path, chunks: [], closed: false };
      entries.push(recorded);
      return Promise.resolve({
        write(chunk) {
          recorded.chunks.push(chunk.slice());
          return Promise.resolve();
        },
        close() {
          recorded.closed = true;
          return Promise.resolve();
        },
      });
    },
  };
}

/** The data a recorded entry received, in one array. */
export function recordedData(entry: RecordedEntry): Uint8Array {
  return new Uint8Array(Buffer.concat(entry.chunks));
}
