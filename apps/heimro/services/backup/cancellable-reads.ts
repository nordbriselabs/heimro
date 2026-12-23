/**
 * Lets a cancel end a backup in the middle of B6, B7 or B8 (#322). Each of them reads through
 * `openForReading` chunk by chunk, so refusing the next read stops it at once instead of after
 * minutes with many photos; until then the backup holds the data lock, and deleting the unencrypted
 * copies in the cache waits for it.
 *
 * The step fails like after any read error: it closes its handles. `runBackupSteps` sees the aborted
 * signal before the failure, ends as cancelled and deletes the partial outputs (B9).
 *
 * A restore cancels R1 and R2 the same way, in its reads of the picked file (`restore-staging.ts`).
 */
import type { ReadableFile } from './backup-archive';
import type { CancelSignal } from './backup-service';

/**
 * A read was refused because the backup or restore was cancelled. Never shown: the cancel wins over
 * it.
 */
export class BackupCancelledError extends Error {
  override readonly name = 'BackupCancelledError';
  readonly code = 'backupCancelled';

  constructor() {
    super('the backup or restore was cancelled');
  }
}

/** Decorator: `files`, whose opened files refuse every read once `signal` is aborted. */
export function cancellableReads<T extends { openForReading(path: string): ReadableFile }>(
  files: T,
  signal: CancelSignal,
): T {
  return {
    ...files,
    openForReading: (path: string) => cancellableFile(files.openForReading(path), signal),
  };
}

/** Decorator: the opened `file`, which refuses every read once `signal` is aborted. */
export function cancellableFile(file: ReadableFile, signal: CancelSignal): ReadableFile {
  return {
    get offset() {
      return file.offset;
    },
    set offset(offset) {
      file.offset = offset;
    },
    get size() {
      return file.size;
    },
    readBytes: (length) =>
      signal.aborted ? Promise.reject(new BackupCancelledError()) : file.readBytes(length),
    close: () => file.close(),
  };
}
