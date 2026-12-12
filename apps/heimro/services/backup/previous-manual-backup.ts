/**
 * Finds the manual backup that a new manual backup would replace (ADR-0012 §6, B8), so the safe
 * mode can ask before it starts one (#355). It only reads: it lists `backups/manual/` and reads
 * the end of each final-named ZIP, and never renames, deletes or writes anything.
 *
 * A manual backup counts as finished only if its ZIP's end record is intact, judged in one place
 * with the leftover cleanup (`manual-backup-folders.ts`): without `fsync`, a power loss right after B8's rename can cut it
 * short, and only such a ZIP is ever passed to `shareAsync` (ADR-0012 §6). Whatever cannot be
 * read counts as "may be a finished backup", so the user is asked rather than not asked: a new
 * backup would still delete it.
 */
import { joinPath } from '../database/paths';
import { BACKUPS_FOLDER, MANUAL_BACKUPS_FOLDER } from './backup-layout';
import { nameOfError, type ReportBackup } from './backup-service';
import type { LeftoverFiles } from './leftover-cleanup';
import { judgeManualBackupFolders, type ManualBackupFolder } from './manual-backup-folders';

/** The read-only file operations the lookup needs; the leftover cleanup's adapter fits. */
export type PreviousBackupFiles = Pick<
  LeftoverFiles,
  'documentDirectory' | 'kind' | 'list' | 'readEnd'
>;

/** What `findPreviousManualBackup` found in `backups/manual/`. */
export type PreviousManualBackup =
  /** No final-named ZIP that may be a finished backup: a new backup replaces nothing of worth. */
  | { readonly kind: 'none' }
  /**
   * A manual backup taken at `takenAt` (its `<ms>` folder name, ADR-0012 §6). `shareablePath` is
   * its ZIP if the end record read back intact, or null if it could not be read.
   */
  | { readonly kind: 'found'; readonly takenAt: number; readonly shareablePath: string | null }
  /** `backups/manual/` could not be listed, so a finished backup may be there. */
  | { readonly kind: 'unknown' };

/** What `findPreviousManualBackup` needs. */
export interface FindPreviousManualBackupOptions {
  readonly files: PreviousBackupFiles;
  /** Receives every read that failed, for dev logs: the error's name only, never a path. */
  readonly report: ReportBackup;
}

/** The `code` and `step` of a failed read in a `BackupReport`. */
const LOOKUP_REPORT = Object.freeze({ code: 'error', step: 'previous-backup-lookup' });

/**
 * The newest manual backup whose ZIP ends intact; else the newest one whose ZIP could not be
 * read, without a path to share; else `none`. "Newest" is the largest `<ms>`, as in the leftover
 * cleanup. Folders without a final-named ZIP are unfinished and do not count. Never throws: a
 * failed listing is reported and gives `unknown`.
 */
export function findPreviousManualBackup(
  options: FindPreviousManualBackupOptions,
): PreviousManualBackup {
  try {
    const folders = judgeManualFolders(options);
    return pickPreviousBackup(folders);
  } catch (error) {
    options.report({ name: nameOfError(error), ...LOOKUP_REPORT });
    return { kind: 'unknown' };
  }
}

/** Every `<ms>` folder in `backups/manual/` with its state, newest first. */
function judgeManualFolders({
  files,
  report,
}: FindPreviousManualBackupOptions): ManualBackupFolder[] {
  const manual = joinPath(joinPath(files.documentDirectory, BACKUPS_FOLDER), MANUAL_BACKUPS_FOLDER);
  return judgeManualBackupFolders({
    files,
    manualFolder: manual,
    reportReadError: (error) => report({ name: nameOfError(error), ...LOOKUP_REPORT }),
  }).sort((a, b) => b.takenAt - a.takenAt);
}

/**
 * Picks the backup to name from `folders`, newest first.
 *
 * Edge case: next to an older intact folder, a newer one whose ZIP cannot be read right now is
 * not named – the dialog shows only the older date – although a new backup deletes both (B8).
 * It is rare, because the leftover cleanup at start keeps only one manual folder, and the older
 * intact backup is the one that can be shared and restored.
 */
function pickPreviousBackup(folders: readonly ManualBackupFolder[]): PreviousManualBackup {
  const intact = folders.find((folder) => folder.state.kind === 'intact');
  if (intact?.state.kind === 'intact') {
    return { kind: 'found', takenAt: intact.takenAt, shareablePath: intact.state.zipPath };
  }
  const unreadable = folders.find((folder) => folder.state.kind === 'unreadable');
  if (unreadable !== undefined) {
    return { kind: 'found', takenAt: unreadable.takenAt, shareablePath: null };
  }
  return { kind: 'none' };
}
