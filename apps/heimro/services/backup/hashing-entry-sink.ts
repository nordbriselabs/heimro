/**
 * R3 (ADR-0012, section 4) and the hash part of B8: home-core's `copyBackupEntries` passes each
 * entry's data to the app's sink and leaves the SHA-256 to it. This sink hashes what the inner
 * sink was given and then compares every digest with the manifest, so SQLite never opens a file
 * whose digest did not match (R4 runs only after `verifyDigests` returned ok).
 */
import type {
  BackupEntrySink,
  BackupEntryWriter,
  BackupErrorDetail,
  BackupManifestEntry,
  Result,
} from '@nordbrise/home-core';

import type { CreateSha256 } from './sha256';

/** A `BackupEntrySink` that also knows the SHA-256 of every entry it wrote. */
export interface HashingEntrySink extends BackupEntrySink {
  /**
   * Compares the digests with `entries`, the manifest's, after `copyBackupEntries` succeeded.
   * Ok only if every entry was written and closed, in manifest order, and its SHA-256 matches;
   * otherwise `backup-corrupted` with reason `hash` and the number of entries that failed.
   */
  verifyDigests(entries: readonly BackupManifestEntry[]): Result<void, BackupErrorDetail>;
}

/** The entry an opened writer belongs to, and its digest once the writer closed. */
interface WrittenEntry {
  readonly path: string;
  sha256: string | null;
}

/**
 * Decorator: wraps `inner` (the staging target of a restore, or a sink that discards for B8) so
 * every chunk is hashed after `inner` accepted it.
 */
export function createHashingEntrySink(
  inner: BackupEntrySink,
  createSha256: CreateSha256,
): HashingEntrySink {
  const written: WrittenEntry[] = [];
  return {
    openEntry: async (entry) => {
      const writer = await inner.openEntry(entry);
      const record: WrittenEntry = { path: entry.path, sha256: null };
      written.push(record);
      return hashingWriter(writer, createSha256, record);
    },
    verifyDigests: (entries) => {
      const failed = countFailedEntries(entries, written);
      if (failed === 0) return { ok: true, value: undefined };
      return { ok: false, error: { code: 'backup-corrupted', reason: 'hash', count: failed } };
    },
  };
}

function hashingWriter(
  inner: BackupEntryWriter,
  createSha256: CreateSha256,
  record: WrittenEntry,
): BackupEntryWriter {
  const hash = createSha256();
  let failed = false;
  return {
    write: async (chunk) => {
      try {
        await inner.write(chunk);
      } catch (error) {
        failed = true;
        throw error;
      }
      hash.update(chunk);
    },
    close: async () => {
      await inner.close();
      // A failed write leaves the digest unset, so the entry can never verify.
      if (!failed) record.sha256 = hash.digestHex();
    },
  };
}

/** Entries without a matching digest, plus any written that the manifest does not list. */
function countFailedEntries(
  entries: readonly BackupManifestEntry[],
  written: readonly WrittenEntry[],
): number {
  const unlisted = Math.max(0, written.length - entries.length);
  const mismatched = entries.filter((entry, index) => {
    const record = written[index];
    return record?.path !== entry.path || record.sha256 !== entry.sha256;
  }).length;
  return mismatched + unlisted;
}
