/**
 * Reads the number of a passed restore from a data folder without SQLite (ADR-0055 §2): the first
 * 100 bytes of `<folder>/home.db`. It opens no database and changes nothing.
 *
 * The bytes show only what a checkpoint brought into the file. A number that is still in
 * `home.db-wal` reads as "no number", so a caller that wants to rule that out looks at the log too
 * (`restore-swap.ts`).
 */
import { restoreNumberOf, SQLITE_HEADER_BYTES } from '@nordbrise/home-core';

import { DATABASE_FILE, joinPath } from '../database/paths';
import type { FileStat } from '../files/file-stat';
import { EntryTypeRefusedError } from './entry-errors';
import { confirmNamedEntry } from './named-entry';

/** Adapter: the file access of `readRestoreNumber`. */
export interface RestoreNumberFiles {
  /** The app's document directory, a plain absolute path without trailing `/`. */
  readonly documentDirectory: string;
  /** File facts without following links (ADR-0015). */
  readonly fileStat: FileStat;
  /**
   * Up to `SQLITE_HEADER_BYTES` from the start of the file `path`, fewer only at its end. Reads
   * read-only; rejects if it cannot read.
   */
  readHeader(path: string): Promise<Uint8Array>;
}

/** What `readRestoreNumber` found. */
export type RestoreNumberReading =
  /** The restore with this `created_at` passed its check. */
  | { readonly status: 'number'; readonly number: number }
  /** No `home.db`, a file too short for a header, another header, or no number in it. */
  | { readonly status: 'none' }
  /** Nothing is known: a read failed, or no regular file sits at that path. */
  | { readonly status: 'failed'; readonly error: unknown };

/**
 * The number in `<folder>/home.db`, where `folder` is a folder of the document directory. The file
 * must be a regular one at its own path (`lstat`, `realpath`). Never rejects.
 */
export async function readRestoreNumber(
  files: RestoreNumberFiles,
  folder: string,
): Promise<RestoreNumberReading> {
  const { fileStat, documentDirectory } = files;
  const path = joinPath(folder, DATABASE_FILE);
  try {
    if (fileStat.lstat(path) === null) return { status: 'none' };
    const entry = confirmNamedEntry({ fileStat, documentDirectory, path });
    if (entry.type !== 'file') throw new EntryTypeRefusedError();
    const header = await files.readHeader(path);
    // Fewer bytes than the file has are a failed read, not a file without a number.
    if (header.length < Math.min(entry.size, SQLITE_HEADER_BYTES)) throw new HeaderCutShortError();
    const number = restoreNumberOf(header);
    return number === null ? { status: 'none' } : { status: 'number', number };
  } catch (error) {
    return { status: 'failed', error };
  }
}

/** A read returned fewer header bytes than the file has. `message` holds no path. */
export class HeaderCutShortError extends Error {
  override readonly name = 'HeaderCutShortError';
  readonly code = 'headerCutShort';

  constructor() {
    super('the header of the database file could not be read in full');
  }
}
