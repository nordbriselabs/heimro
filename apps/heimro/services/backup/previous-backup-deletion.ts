/**
 * B8's deletion of the previous manual backups (ADR-0012 §3 B8 as amended by ADR-0034 §2), run
 * by the backup service once the new ZIP is renamed and its end record reads back intact.
 *
 * Which folders go depends on the mode the new backup was taken in:
 * - **Normal mode** replaces every other `<ms>` folder but those below, marked, unmarked and unjudged:
 *   the live data was opened in normal mode, and the new backup carries the marker.
 * - **Safe mode** keeps the folders `keepMarked` and `keepUnjudged` keep among the others
 *   (`foldersReplacedInSafeMode`, ADR-0054 addendum point 3) and replaces every other one: every
 *   backup from normal mode that may be restorable stays as a way back, and a folder whose marker
 *   cannot be judged is never deleted or cleared.
 *
 * No mode deletes or clears a folder with a `*.partial` that is not provably cut short (ADR-0054,
 * addendum point 5): it can be a finished backup the cleanup could not give its final name.
 *
 * No mode deletes or clears a protected folder (ADR-0048 §2): one with a `keep.mark`, or one the
 * backup protected before its rename, even if this judgement no longer finds its `keep.mark`. That
 * includes every backup that nothing shows was made from the current database (ADR-0054 §2).
 *
 * Every folder is judged before anything is deleted; a judgement that throws deletes nothing.
 * Each folder is then erased on its own by the rule the leftover cleanup shares
 * (`removeOrClearFolder`), so one refused or failing folder never keeps the others.
 */
import { removeOrClearFolder } from './manual-backup-folder-removal';
import {
  foldersReplacedInSafeMode,
  isProtected,
  judgeManualBackupFolders,
  mayHoldFinishedPartial,
  type ManualBackupFolder,
} from './manual-backup-folders';
import type { LeftoverFiles } from './leftover-cleanup';

/** The mode the new backup was taken in; only it decides which folders B8 keeps. */
export type PreviousBackupDeletionMode = 'normal' | 'safe';

/** What `deletePreviousManualBackups` needs. */
export interface PreviousBackupDeletionOptions {
  readonly files: LeftoverFiles;
  /** The path of `backups/manual/`. */
  readonly manualFolder: string;
  /** The path of the new backup's `<ms>/` folder, which is never touched. */
  readonly newFolder: string;
  readonly mode: PreviousBackupDeletionMode;
  /** The paths of the folders found or made protected before the rename (ADR-0048 §3). */
  readonly protectedFolders: readonly string[];
  /**
   * Receives every error B8 goes on after: each failed read of the judgement (an unjudged folder,
   * a skipped `<ms>` entry, an unreadable ZIP end), each refusal and each entry clearing refused,
   * and each failed delete. For logs only: none of them is a warning on its own.
   */
  readonly reportError: (error: unknown) => void;
}

/**
 * At least one previous manual-backup folder could not be deleted or cleared. Thrown once, after
 * every folder was tried; the backup service turns it into the warning `previous-backup` with
 * code `error` (ADR-0020 §3, ADR-0034 §2). No `message` holds a path.
 */
export class PreviousBackupNotDeletedError extends Error {
  override readonly name = 'PreviousBackupNotDeletedError';
  readonly code = 'previousBackupNotDeleted';

  constructor() {
    super('a previous manual backup folder could not be deleted or cleared');
  }
}

/**
 * Judges every `<ms>` folder in `manualFolder` but the new one, then deletes (or clears) each one
 * the mode replaces, folder by folder. Entries whose name is no `<ms>`, and `<ms>` entries whose
 * own kind cannot be checked, stay untouched; the latter are reported.
 *
 * @throws whatever the judgement throws (`judgeManualBackupFolders`), before anything is deleted.
 * @throws {PreviousBackupNotDeletedError} after the loop, if any folder ended `failed`.
 */
export function deletePreviousManualBackups(options: PreviousBackupDeletionOptions): void {
  const { files, reportError } = options;
  const previous = judgeManualBackupFolders({
    files,
    manualFolder: options.manualFolder,
    reportReadError: reportError,
  })
    .filter((folder) => folder.path !== options.newFolder)
    // Before the rule runs, so such a folder also pushes no other backup out of a kept set.
    .map((folder): ManualBackupFolder =>
      options.protectedFolders.includes(folder.path) ? { ...folder, keepMark: 'present' } : folder,
    );
  let failed = false;
  for (const folder of replacedFolders(previous, options.mode)) {
    if (removeOrClearFolder(files, folder.path, reportError) === 'failed') failed = true;
  }
  if (failed) throw new PreviousBackupNotDeletedError();
}

/**
 * The folders among `previous` that the new backup replaces, in their order: in normal mode all but
 * the protected ones and those with a `*.partial` that may be a finished backup; in safe mode also
 * not those in `keepMarked` and `keepUnjudged` (`foldersReplacedInSafeMode`, which the safe-mode
 * confirmation shares).
 */
function replacedFolders(
  previous: readonly ManualBackupFolder[],
  mode: PreviousBackupDeletionMode,
): readonly ManualBackupFolder[] {
  if (mode === 'normal') {
    return previous.filter((folder) => !isProtected(folder) && !mayHoldFinishedPartial(folder));
  }
  return foldersReplacedInSafeMode(previous);
}
