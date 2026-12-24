/**
 * Whether `restore-staging/` may hold entries of the user, for the text of the notice about an
 * interrupted restore (ADR-0055, remaining risks 1 and 2). It decides only what the user is told, never
 * what is deleted: the leftover cleanup sets the folder aside in any case.
 *
 * It only reads, through expo-file-system and without `FileStat`, since the notice comes before the
 * crash guard of the start cleanup (ADR-0025 §4).
 */
import { restoreNumberOf, SQLITE_HEADER_BYTES } from '@nordbrise/home-core';

import type { DatabaseFiles } from '../database/data-folder';
import { DATABASE_FILE, joinPath } from '../database/paths';
import { RESTORE_STAGING_FOLDER } from './backup-layout';
import type { RestoreNumberFiles } from './restore-number';

/** The file access of `stagingMayHoldEntries`. */
export type StagingEntriesFiles = Pick<
  DatabaseFiles,
  'documentDirectory' | 'exists' | 'list' | 'size'
> &
  Pick<RestoreNumberFiles, 'readHeader'>;

/**
 * True if the database in `restore-staging/` has the number of a passed restore, so the app may have
 * used it, or a `home.db-wal` that is not empty. Also true if any of that cannot be read: the notice
 * must not say "unchanged" without knowing it. Never rejects.
 */
export async function stagingMayHoldEntries(files: StagingEntriesFiles): Promise<boolean> {
  try {
    const staging = joinPath(files.documentDirectory, RESTORE_STAGING_FOLDER);
    // Throws if the folder cannot be read, which looking up one name would not show.
    files.list(staging);
    const log = joinPath(staging, `${DATABASE_FILE}-wal`);
    if (files.exists(log) && files.size(log) > 0) return true;

    const database = joinPath(staging, DATABASE_FILE);
    if (!files.exists(database)) return false;
    const header = await files.readHeader(database);
    // Fewer bytes than the file has are a failed read, not a file without a number.
    if (header.length < Math.min(files.size(database), SQLITE_HEADER_BYTES)) return true;
    return restoreNumberOf(header) !== null;
  } catch {
    return true;
  }
}
