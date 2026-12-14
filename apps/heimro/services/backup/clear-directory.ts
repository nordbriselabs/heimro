/**
 * Clearing a folder that `removeDirectory` refused (ADR-0034 §2 "Clearing a folder"): a link or
 * another entry type anywhere in a manual-backup folder blocks the whole-folder delete, so a path
 * that may erase the folder removes at least its backup files instead. Only regular files named
 * `*.zip` or `*.partial` directly in the folder go; every other entry, and the folder itself,
 * stays. ADR-0034 §5 makes this rule permanent: a later version clears never more than this.
 *
 * The adapter (`expo-leftover-files.ts`) and the test fake share this one rule. It acts only
 * through `kind`, `list` and `removeFile`, which never follow a link (#175).
 */
import type { EntryKind } from '../database/data-folder';
import { joinPath } from '../database/paths';
import { PARTIAL_SUFFIX, ZIP_SUFFIX } from './backup-layout';
import { EntryNotAFileError, type ClearedDirectory, type LeftoverFiles } from './leftover-cleanup';

/** The file operations clearing uses. */
export type ClearDirectoryFiles = Pick<LeftoverFiles, 'kind' | 'list' | 'removeFile'>;

/**
 * Removes each regular file named `*.zip` or `*.partial` directly in `directory` and reports what
 * stayed. One entry that is refused or fails never stops the others.
 *
 * @param directory a folder the caller has just confirmed as a directory reached without a link
 *   (the adapter by `lstat` and `realpath`), and one it may delete.
 * @throws whatever `files.list` throws, before anything is removed.
 */
export function clearDirectoryEntries(
  files: ClearDirectoryFiles,
  directory: string,
): ClearedDirectory {
  let keptByName = 0;
  const refused: unknown[] = [];
  for (const name of files.list(directory)) {
    const outcome = clearEntry(files, joinPath(directory, name), isClearableName(name));
    if (outcome.kind === 'kept-by-name') keptByName += 1;
    if (outcome.kind === 'refused') refused.push(outcome.error);
  }
  return { keptByName, refused };
}

/**
 * Whether clearing removes an entry of this name, if it is a regular file: a backup file
 * (`*.zip`) or one still being written (`*.partial`). `removeDirectory` deletes these first, too.
 */
export function isClearableName(name: string): boolean {
  return name.endsWith(ZIP_SUFFIX) || name.endsWith(PARTIAL_SUFFIX);
}

/** What clearing did with one entry. */
type EntryOutcome =
  /** Removed, or gone since the listing: nothing of it stays. */
  | { readonly kind: 'gone' }
  /** A regular file or folder whose name clearing never removes. */
  | { readonly kind: 'kept-by-name' }
  /** Stayed because it was refused or a call on it threw. */
  | { readonly kind: 'refused'; readonly error: unknown };

/**
 * Checks the entry at `path` by `lstat` (`kind`, which throws for a link or another type, so
 * such an entry is refused under any name) and removes it only if it is a regular file with a
 * clearable name. `removeFile` checks it once more right before the delete.
 */
function clearEntry(files: ClearDirectoryFiles, path: string, clearable: boolean): EntryOutcome {
  let kind: EntryKind;
  try {
    kind = files.kind(path);
  } catch (error) {
    return { kind: 'refused', error };
  }
  if (kind === 'missing') return { kind: 'gone' };
  if (!clearable) return { kind: 'kept-by-name' };
  if (kind !== 'file') return { kind: 'refused', error: new EntryNotAFileError() };
  try {
    files.removeFile(path);
  } catch (error) {
    return { kind: 'refused', error };
  }
  return { kind: 'gone' };
}
