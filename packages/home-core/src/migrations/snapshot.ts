/**
 * The copy of the database before migrating (ADR-0011, point 6): `VACUUM INTO` a path the app
 * picks, through a `.partial` file, so a crash never leaves a half-written copy under the final
 * name.
 */
import { sql } from 'drizzle-orm';
import { storageFailure } from '../database/driver-error';
import { DatabaseError, type DatabaseErrorOptions } from '../database/errors';
import type { SyncDatabase } from '../database/types';

/** Appended to the copy's path while `VACUUM INTO` writes it. */
export const PARTIAL_SUFFIX = '.partial';

/**
 * Adapter: the file operations the copy needs, implemented by the app over its file system
 * (expo-file-system), and over `node:fs` in tests. Paths are plain absolute file system paths, the
 * form `VACUUM INTO` takes, not `file://` URIs. The folder the copies go into must exist already;
 * nothing here creates it. Each call throws if it fails.
 */
export interface SnapshotFiles {
  /**
   * True if any entry sits at `path`: a file, a directory or any other type, including a symbolic
   * link, without following it (so a dangling link counts too).
   */
  exists(path: string): boolean;
  /**
   * Moves `from` to `to` in one atomic step that never replaces an existing `to` (iOS
   * `FileManager.moveItem`, Android `Files.move` without `REPLACE_EXISTING`, ADR-0012 section 5).
   * Not "check that `to` is free, then move": another writer could take `to` in between.
   */
  rename(from: string, to: string): void;
  /**
   * Deletes exactly one regular file at `path`. Never a directory and never recursively: if `path`
   * is anything but a regular file, it throws and deletes nothing.
   */
  remove(path: string): void;
}

/** The versions a copy sits between, for its file name (`pre-migration-<from>-<to>-<ms>.db`). */
export interface SnapshotRange {
  readonly fromVersion: number;
  readonly toVersion: number;
}

/**
 * Whether the runner copies the database before it migrates (ADR-0011, point 6, as amended by
 * ADR-0012 amendment 2).
 */
export type CopyBeforeMigrating =
  /** The live database: copy to `pathFor(range)` first, which must not exist yet. */
  | {
      readonly kind: 'vacuum-into';
      /**
       * The copy's plain absolute file system path (not a `file://` URI), in a folder that exists.
       * If it throws, no migration runs: `snapshot-failed` with `error`.
       */
      readonly pathFor: (range: SnapshotRange) => string;
      readonly files: SnapshotFiles;
    }
  /**
   * No copy. Only for an in-memory database, where nothing exists to lose, or for a staged backup
   * copy (ADR-0012, R5), where the backup file is the copy, and only once that copy has passed
   * R4 (c) and (e) on a connection with `trusted_schema = OFF`. Never for the live database.
   */
  | { readonly kind: 'none' };

/** Where and how to write one copy. */
export interface SnapshotTarget {
  readonly path: string;
  readonly files: SnapshotFiles;
  /** Reported as `bytesNeeded` if storage runs out (see `StorageFailure`). */
  readonly bytesNeeded: number;
}

/**
 * Copies `db` to `target.path`. Runs outside a transaction, as `VACUUM INTO` requires; with
 * `synchronous` FULL from the connection setup, SQLite syncs the copy to disk.
 *
 * 1. A file at `path` is never overwritten: `target-exists`.
 * 2. A `path.partial` left over from a crash is removed, since `VACUUM INTO` needs a new file.
 * 3. `VACUUM INTO path.partial`, then rename it to `path`.
 *
 * On failure the partial file is removed; if that fails too, its error is the `cleanupError` and
 * the app's leftover cleanup removes the file at the next start (ADR-0012, section 5).
 *
 * @throws {DatabaseError} `snapshot-failed` with `target-exists`, `storage-full` and the bytes
 *   needed, or `error` with the driver's or file system's error as `cause`.
 */
export function writeSnapshot(db: SyncDatabase, target: SnapshotTarget): void {
  const { path, files } = target;
  const partialPath = `${path}${PARTIAL_SUFFIX}`;
  try {
    if (files.exists(path)) {
      throw new DatabaseError({ code: 'snapshot-failed', reason: 'target-exists' });
    }
    if (files.exists(partialPath)) files.remove(partialPath);
    // The path is a bound parameter: INTO takes any expression that evaluates to a string.
    db.run(sql`VACUUM INTO ${partialPath}`);
    files.rename(partialPath, path);
  } catch (error) {
    if (error instanceof DatabaseError) throw error;
    throw new DatabaseError(
      { code: 'snapshot-failed', ...storageFailure(error, target.bytesNeeded) },
      { cause: error, ...removePartial(files, partialPath) },
    );
  }
}

/** Removes the partial copy if there is one; returns the error if that fails. */
function removePartial(files: SnapshotFiles, partialPath: string): DatabaseErrorOptions {
  try {
    if (files.exists(partialPath)) files.remove(partialPath);
    return {};
  } catch (cleanupError) {
    return { cleanupError };
  }
}
