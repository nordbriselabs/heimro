/**
 * B8's deletion of the previous manual backups (ADR-0012 §3 B8 as amended by ADR-0034 §2), run
 * by the backup service once the new ZIP is renamed and its end record reads back intact.
 *
 * Only a folder on the list the plan made before the rename goes (`planProtection`, ADR-0054 addendum
 * point 3). The judgement here can only take folders off that list, by the same rule of the mode the
 * new backup was taken in (`replacedFolders`):
 * - **Normal mode** can replace every other `<ms>` folder but those below, marked, unmarked and
 *   unjudged: the live data was opened in normal mode, and the new backup carries the marker.
 * - **Safe mode** keeps the folders `keepMarked` and `keepUnjudged` keep among the others
 *   (`foldersReplacedInSafeMode`): every backup from normal mode that may be restorable stays as a
 *   way back, and a folder whose marker cannot be judged is never deleted or cleared.
 *
 * No mode deletes or clears a folder with a `*.partial` that is not provably cut short (ADR-0054,
 * addendum point 5): it can be a finished backup the cleanup could not give its final name.
 *
 * No mode deletes or clears a protected folder (ADR-0048 §2): one with a `keep.mark`. One the backup
 * protected before its rename is not on the list, so it stays even if its `keep.mark` is gone.
 *
 * Every folder is judged before anything is deleted; a judgement that throws, since `backups/manual/`
 * itself cannot be listed, deletes nothing. A folder that cannot be listed stays, and the others go.
 * Each folder is then erased on its own by the rule the leftover cleanup shares
 * (`removeOrClearFolder`), so one refused or failing folder never keeps the others.
 */
import { removeOrClearFolder } from './manual-backup-folder-removal';
import {
  foldersReplacedInSafeMode,
  isProtected,
  judgeManualBackupFolders,
  mayHoldBackup,
  mayHoldFinishedPartial,
  needsConfirmation,
  type ManualBackupFolder,
} from './manual-backup-folders';
import type { LeftoverFiles } from './leftover-cleanup';

/** The mode the new backup was taken in; only it decides which folders B8 keeps. */
export type PreviousBackupDeletionMode = 'normal' | 'safe';

/** A folder B8 may delete, as the plan before the rename found it (`planProtection`). */
export interface ReplaceableFolder {
  readonly path: string;
  /**
   * True if the plan read all of this: the folder has the origin marker of the current database, which
   * also shows that this was fully synced when the backup was made (addendum of #438), no `keep.mark`
   * and none of the files missing now. False if it held nothing that needs a confirmation
   * (`needsConfirmation`); it goes only if that still holds.
   */
  readonly confirmed: boolean;
  /**
   * Whether the plan saw that it may hold a backup (`mayHoldBackup`). If not, the plan compared no
   * backup in it with the missing files, so one that only B8 sees stays.
   */
  readonly mayHoldBackup: boolean;
}

/** What `deletePreviousManualBackups` needs. */
export interface PreviousBackupDeletionOptions {
  readonly files: LeftoverFiles;
  /** The path of `backups/manual/`. */
  readonly manualFolder: string;
  /** The path of the new backup's `<ms>/` folder, which is never touched. */
  readonly newFolder: string;
  readonly mode: PreviousBackupDeletionMode;
  /** The only folders that may go, from the plan before the rename (ADR-0054, addendum point 3). */
  readonly replaceable: readonly ReplaceableFolder[];
  /**
   * Receives every error B8 goes on after: each failed read of the judgement (an unjudged folder,
   * a skipped `<ms>` entry or folder, an unreadable ZIP end), each refusal, each entry clearing
   * refused, and each failed delete. For logs only: none of them is a warning on its own.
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
 * that is on the list and that the mode still replaces, folder by folder. Entries whose name is no
 * `<ms>`, `<ms>` entries whose own kind cannot be checked and folders that cannot be listed stay
 * untouched; the last two are reported.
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
  }).filter((folder) => folder.path !== options.newFolder);
  const listedByPath = new Map(options.replaceable.map((listed) => [listed.path, listed]));
  let failed = false;
  for (const folder of replacedFolders(previous, options.mode)) {
    const listed = listedByPath.get(folder.path);
    if (listed === undefined || (!listed.confirmed && needsConfirmation(folder))) continue;
    if (!listed.mayHoldBackup && mayHoldBackup(folder)) continue;
    if (removeOrClearFolder(files, folder.path, reportError) === 'failed') failed = true;
  }
  if (failed) throw new PreviousBackupNotDeletedError();
}

/**
 * The folders among `previous` that a new backup in `mode` can replace, in their order: in normal mode
 * all but the protected ones and those with a `*.partial` that may be a finished backup; in safe mode
 * also not those in `keepMarked` and `keepUnjudged` (`foldersReplacedInSafeMode`, which the safe-mode
 * confirmation shares). The plan before the rename and B8 share this rule; only the plan knows the
 * origin and the missing files.
 */
export function replacedFolders(
  previous: readonly ManualBackupFolder[],
  mode: PreviousBackupDeletionMode,
): readonly ManualBackupFolder[] {
  if (mode === 'normal') {
    return previous.filter((folder) => !isProtected(folder) && !mayHoldFinishedPartial(folder));
  }
  return foldersReplacedInSafeMode(previous);
}
