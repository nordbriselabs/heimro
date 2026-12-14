/**
 * Finds the manual backup that a new manual backup in safe mode would replace (ADR-0012 §6, B8 as
 * amended by ADR-0034 §2), so the safe mode can ask before it starts one (#355, ADR-0034 §4
 * "Confirmation in safe mode"). It only reads: it lists `backups/manual/` and reads the end of
 * each final-named ZIP, and never renames, deletes or writes anything.
 *
 * Which folders a new backup replaces is decided by the one rule B8 deletes by
 * (`foldersReplacedInSafeMode`, ADR-0034 §3): the kept marked backup (`keepMarked`) and every
 * unjudged folder (`keepUnjudged`) stay, so neither is ever named as replaced. Among the folders
 * that go, only one that may hold a finished backup counts: a ZIP whose end record is intact,
 * judged in one place with the leftover cleanup (`manual-backup-folders.ts`) – without `fsync`, a
 * power loss right after B8's rename can cut it short, and only such a ZIP is ever passed to
 * `shareAsync` (ADR-0012 §6) – or a ZIP that cannot be read, which counts as "may be a finished
 * backup", so the user is asked rather than not asked.
 */
import { joinPath } from '../database/paths';
import { BACKUPS_FOLDER, MANUAL_BACKUPS_FOLDER } from './backup-layout';
import { nameOfError, type ReportBackup } from './backup-service';
import type { LeftoverFiles } from './leftover-cleanup';
import {
  foldersReplacedInSafeMode,
  intactZipPathOf,
  judgeManualBackupFolders,
  type JudgedManualBackupFolder,
  type ManualBackupFolder,
} from './manual-backup-folders';

/** The read-only file operations the lookup needs; the leftover cleanup's adapter fits. */
export type PreviousBackupFiles = Pick<
  LeftoverFiles,
  'documentDirectory' | 'kind' | 'list' | 'readEnd'
>;

/** What `findPreviousManualBackup` found in `backups/manual/`. */
export type PreviousManualBackup =
  /** No folder a new backup would delete may hold a finished backup: nothing of worth goes. */
  | { readonly kind: 'none' }
  /**
   * The newest manual backup a new one would delete, taken at `takenAt` (its `<ms>` folder name,
   * ADR-0012 §6). `shareablePath` is its ZIP if the end record read back intact, or null if it
   * could not be read.
   */
  | { readonly kind: 'found'; readonly takenAt: number; readonly shareablePath: string | null }
  /** `backups/manual/` could not be judged, so a finished backup may be there. */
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
 * The newest manual backup that a new backup in safe mode would delete and that may be finished
 * (its ZIP ends intact or cannot be read), else `none`. "Newest" is the largest `<ms>`, as in the
 * leftover cleanup. Never throws: a judgement that throws is reported and gives `unknown`.
 */
export function findPreviousManualBackup(
  options: FindPreviousManualBackupOptions,
): PreviousManualBackup {
  try {
    const replaced = foldersReplacedInSafeMode(judgeManualFolders(options));
    return pickPreviousBackup(replaced);
  } catch (error) {
    options.report({ name: nameOfError(error), ...LOOKUP_REPORT });
    return { kind: 'unknown' };
  }
}

/** Every `<ms>` folder in `backups/manual/` with its state, in listing order. */
function judgeManualFolders({
  files,
  report,
}: FindPreviousManualBackupOptions): ManualBackupFolder[] {
  const manual = joinPath(joinPath(files.documentDirectory, BACKUPS_FOLDER), MANUAL_BACKUPS_FOLDER);
  return judgeManualBackupFolders({
    files,
    manualFolder: manual,
    reportReadError: (error) => report({ name: nameOfError(error), ...LOOKUP_REPORT }),
  });
}

/**
 * Picks the backup to name from the `replaced` folders: the newest that may be finished, with the
 * path to share if its ZIP ends intact.
 *
 * Edge case: next to an older intact folder that is replaced too, a newer one whose ZIP cannot be
 * read right now is named – without a path to share – because the dialog names the newest backup
 * that goes (ADR-0034 §4). The older one is then deleted without a share offer. It is rare: the
 * leftover cleanup keeps such a pair only after a power loss or a failing read, and both are
 * unmarked, so neither is the way back the kept marked backup is.
 */
function pickPreviousBackup(replaced: readonly JudgedManualBackupFolder[]): PreviousManualBackup {
  const newest = replaced
    .filter(mayBeFinishedBackup)
    .reduce<JudgedManualBackupFolder | null>(
      (found, folder) => (found === null || folder.takenAt > found.takenAt ? folder : found),
      null,
    );
  if (newest === null) return { kind: 'none' };
  return { kind: 'found', takenAt: newest.takenAt, shareablePath: intactZipPathOf(newest) };
}

/**
 * Whether `folder` may hold a finished backup: its ZIP ends intact, or could not be read. A ZIP
 * cut short or a folder without a final-named ZIP holds nothing a user could restore.
 */
function mayBeFinishedBackup(folder: JudgedManualBackupFolder): boolean {
  return folder.state.kind === 'intact' || folder.state.kind === 'unreadable';
}
