/**
 * The one rule for erasing a single manual-backup folder (ADR-0034 §2 "Clearing a folder"): delete
 * it as a whole, and if `removeDirectory` refuses it for a link or another entry type inside,
 * clear it by its regular `*.zip` and `*.partial` files instead. B8 (`previous-backup-deletion.ts`),
 * the leftover cleanup (`leftover-cleanup.ts`) and the backup screen's delete
 * (`shown-backup-deletion.ts`) share it, so every path that erases a folder clears never more and
 * never less (ADR-0034 §5).
 */
import { EntryNotAFileError, EntryTypeRefusedError } from './entry-errors';
import type { LeftoverFiles } from './leftover-cleanup';

/** The file operations erasing a folder uses. */
export type FolderRemovalFiles = Pick<LeftoverFiles, 'removeDirectory' | 'clearDirectory'>;

/**
 * How erasing one folder ended.
 * - `removed`: the folder is gone.
 * - `cleared`: `removeDirectory` refused it, and clearing removed every regular `*.zip` and
 *   `*.partial` file; the folder and the refused entries (links, other entry types, folders named
 *   `*.zip` or `*.partial`) stay, each reported.
 * - `failed`: the delete failed for another reason, the clearing threw, or clearing left an entry
 *   for any other reason (a `removeFile` or an `lstat` that threw), so a regular ZIP may survive.
 *   A caller that must tell the user (B8's warning, ADR-0034 §2) counts this one.
 */
export type FolderRemoval = 'removed' | 'cleared' | 'failed';

/**
 * Deletes `folder`, or clears it if `removeDirectory` refuses it (`EntryTypeRefusedError`). Every
 * error goes to `report`: the refusal, each entry clearing refused (`ClearedDirectory.refused`)
 * and any other failure. Clearing runs only on a refusal: any other failure (a failed delete, a
 * redirected path) leaves the folder for the next try. Never throws.
 *
 * Call it only for a judged folder the caller may delete: it never decides that itself.
 */
export function removeOrClearFolder(
  files: FolderRemovalFiles,
  folder: string,
  report: (error: unknown) => void,
): FolderRemoval {
  try {
    files.removeDirectory(folder);
    return 'removed';
  } catch (error) {
    report(error);
    if (!(error instanceof EntryTypeRefusedError)) return 'failed';
  }
  try {
    const cleared = files.clearDirectory(folder);
    for (const error of cleared.refused) report(error);
    return cleared.refused.every(isRefusedEntry) ? 'cleared' : 'failed';
  } catch (error) {
    report(error);
    return 'failed';
  }
}

/**
 * Whether clearing left an entry because of its type, as ADR-0034 §2 says it must: a link or
 * another entry type, or a folder with a clearable name. Any other error (a failed delete or
 * `lstat`) may have left a regular file the user's new backup replaces.
 */
function isRefusedEntry(error: unknown): boolean {
  return error instanceof EntryTypeRefusedError || error instanceof EntryNotAFileError;
}
