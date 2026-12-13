/**
 * The one rule for erasing a single manual-backup folder (ADR-0034 §2 "Clearing a folder"): delete
 * it as a whole, and if `removeDirectory` refuses it for a link or another entry type inside,
 * clear it by its regular `*.zip` and `*.partial` files instead. B8 (`previous-backup-deletion.ts`)
 * and the leftover cleanup (`leftover-cleanup.ts`) share it, so every path that erases a folder
 * clears never more and never less (ADR-0034 §5).
 */
import { EntryTypeRefusedError } from './entry-errors';
import type { LeftoverFiles } from './leftover-cleanup';

/** The file operations erasing a folder uses. */
export type FolderRemovalFiles = Pick<LeftoverFiles, 'removeDirectory' | 'clearDirectory'>;

/**
 * How erasing one folder ended.
 * - `removed`: the folder is gone.
 * - `cleared`: `removeDirectory` refused it, and clearing ran; its regular `*.zip` and `*.partial`
 *   files are gone, while the folder and every refused entry stay (each refused entry reported).
 * - `failed`: the delete failed for another reason, or the clearing threw; the folder may stay as
 *   it was. A caller that must tell the user (B8's warning) counts this one.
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
    return 'cleared';
  } catch (error) {
    report(error);
    return 'failed';
  }
}
