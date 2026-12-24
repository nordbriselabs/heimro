/**
 * The header check of R2 (ADR-0055 §2): the first 100 bytes of `database.sqlite` are checked with
 * the restore's rules (`checkRestoreHeader`) before `home.db` is created in `restore-staging/`. So a
 * staged file never holds a number of a passed restore that this app did not write, and no old
 * marker can turn a crafted backup into the app's data. R4 (b) checks the staged file again.
 */
import {
  checkRestoreHeader,
  SQLITE_HEADER_BYTES,
  type BackupEntrySink,
  type BackupEntryWriter,
  type BackupManifestEntry,
} from '@nordbrise/home-core';

import { DATABASE_ENTRY } from './staging-entry-sink';

/** The backup's database header breaks a rule of R4 (b). Nothing of the database was written. */
export class StagedHeaderRefusedError extends Error {
  override readonly name = 'StagedHeaderRefusedError';
  readonly code = 'stagedHeaderRefused';

  constructor() {
    super('the database header of the backup was refused');
  }
}

/**
 * Decorator: `sink`, with the target of `database.sqlite` opened only once its first 100 bytes have
 * arrived, in however many chunks, and passed. Until then they are kept in memory. Every other
 * entry goes straight through.
 *
 * The writer of the database throws `StagedHeaderRefusedError` for a header that is refused, or
 * from `close` for an entry that ends before it.
 */
export function gatedByDatabaseHeader(sink: BackupEntrySink): BackupEntrySink {
  return {
    openEntry: async (entry) =>
      entry.path === DATABASE_ENTRY ? headerGate(sink, entry) : sink.openEntry(entry),
  };
}

function headerGate(sink: BackupEntrySink, entry: BackupManifestEntry): BackupEntryWriter {
  /** The target once it is open; null before, and for good if it never opened. */
  let target: BackupEntryWriter | null = null;
  let start = new Uint8Array(0);
  let decided = false;
  return {
    write: async (chunk) => {
      if (target !== null) return target.write(chunk);
      start = joined(start, chunk);
      if (start.length < SQLITE_HEADER_BYTES) return;
      decided = true;
      requireAcceptedHeader(start.subarray(0, SQLITE_HEADER_BYTES));
      target = await sink.openEntry(entry);
      await target.write(start);
      start = new Uint8Array(0);
    },
    close: async () => {
      if (target !== null) return target.close();
      // Too short for a header. After a refusal or a failed open there is nothing to close.
      if (!decided) requireAcceptedHeader(start);
    },
  };
}

function requireAcceptedHeader(header: Uint8Array): void {
  if (checkRestoreHeader(header) !== null) throw new StagedHeaderRefusedError();
}

/** A copy of both parts: the chunk may be a view into a larger read. */
function joined(first: Uint8Array, second: Uint8Array): Uint8Array<ArrayBuffer> {
  const result = new Uint8Array(first.length + second.length);
  result.set(first);
  result.set(second, first.length);
  return result;
}
