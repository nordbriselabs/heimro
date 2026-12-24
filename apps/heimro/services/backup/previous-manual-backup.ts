/**
 * Finds the manual backup that a new manual backup in safe mode would replace (ADR-0012 §6, B8 as
 * amended by ADR-0034 §2), so the safe mode can ask before it starts one (#355, ADR-0034 §4
 * "Confirmation in safe mode"). It only reads: it lists `backups/manual/` and reads the end of
 * each final-named ZIP, and never renames, deletes or writes anything.
 *
 * Which folders a new backup replaces is decided by the one rule B8 deletes by
 * (`foldersReplacedInSafeMode`, ADR-0054 addendum point 3): every backup from normal mode that may
 * be restorable (`keepMarked`), every unjudged folder, every protected one (`keepProtected`,
 * ADR-0048 §2) and every one with a `*.partial` that may be a finished backup (addendum point 5)
 * stay, so none is ever named as replaced. The lookup does not know the origin, so a named one
 * stays too if the backup then protects it. Among the folders that go, only one that may hold a
 * finished backup counts: a ZIP whose end record is intact, judged in one place with the leftover
 * cleanup (`manual-backup-folders.ts`) – without `fsync`, a power loss right after B8's rename can
 * cut it short, and only such a ZIP is ever passed to `shareAsync` (ADR-0012 §6) – or a ZIP that
 * cannot be read, which counts as "may be a finished backup", so the user is asked rather
 * than not asked.
 *
 * The lookup and B8 judge the folders separately (#124): the lookup runs before the backup, B8
 * judges them again after the new ZIP reads back intact (`previous-backup-deletion.ts`). Both use
 * the same rule, but a read that fails in one and not in the other, or a folder that changes in
 * between, can make them see different states, so what the dialog names or offers to share is
 * what the rule would delete at the time of the lookup, not a promise about B8's deletion.
 *
 * `findShareableManualBackups` lists every intact backup instead, for the offers to share after a
 * backup (ADR-0048 §3, §5).
 */
import { joinPath } from '../database/paths';
import { BACKUPS_FOLDER, MANUAL_BACKUPS_FOLDER } from './backup-layout';
import { nameOfError, type ReportBackup } from './backup-service';
import { EntryTypeRefusedError } from './entry-errors';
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

/** A manual backup whose ZIP ends intact, so it may be shared (ADR-0012 §6). */
export interface ShareableManualBackup {
  /** Its `<ms>` folder name (ADR-0012 §6). */
  readonly takenAt: number;
  /** Its ZIP, whose end record read back intact. */
  readonly shareablePath: string;
}

/** What `findPreviousManualBackup` found in `backups/manual/`. */
export type PreviousManualBackup =
  /** No folder a new backup would delete may hold a finished backup: nothing of worth goes. */
  | { readonly kind: 'none' }
  /**
   * The newest manual backup a new one would delete, taken at `takenAt` (its `<ms>` folder name,
   * ADR-0012 §6). `shareablePath` is its ZIP if the end record read back intact, or null if it
   * could not be read. Only when it could not be read and the new backup also deletes an older
   * backup whose ZIP ends intact, `olderShareable` is the newest of those (#124); otherwise it is
   * absent.
   */
  | {
      readonly kind: 'found';
      readonly takenAt: number;
      readonly shareablePath: string | null;
      readonly olderShareable?: ShareableManualBackup;
    }
  /** `backups/manual/` or a folder in it could not be read, so a finished backup may be there. */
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
 * leftover cleanup. If there is none but a folder was skipped, since it could not be checked or listed,
 * `unknown`: the backup may be able to read it again. Never throws: a judgement that throws is
 * reported and gives `unknown` too.
 */
export function findPreviousManualBackup(
  options: FindPreviousManualBackupOptions,
): PreviousManualBackup {
  let skipped = false;
  try {
    const folders = judgeManualFolders(options, (_path, error) => {
      // A link or special entry is foreign: the app wrote none, so it hides no backup.
      if (!(error instanceof EntryTypeRefusedError)) skipped = true;
    });
    const previous = pickPreviousBackup(foldersReplacedInSafeMode(folders));
    return skipped && previous.kind === 'none' ? { kind: 'unknown' } : previous;
  } catch (error) {
    options.report({ name: nameOfError(error), ...LOOKUP_REPORT });
    return { kind: 'unknown' };
  }
}

/**
 * Every manual backup whose ZIP ends intact, newest first; sharing one checks it again
 * (`ShareableZip`). Never throws: a folder that cannot be listed is reported and left out, so it
 * hides no other backup.
 */
export function findShareableManualBackups(
  options: FindPreviousManualBackupOptions,
): readonly ShareableManualBackup[] {
  try {
    return judgeManualFolders(options)
      .flatMap(shareableOf)
      .sort((a, b) => b.takenAt - a.takenAt);
  } catch (error) {
    options.report({ name: nameOfError(error), ...LOOKUP_REPORT });
    return [];
  }
}

/** Every `<ms>` folder in `backups/manual/` with its state, in listing order. */
function judgeManualFolders(
  { files, report }: FindPreviousManualBackupOptions,
  onSkippedEntry: (path: string, error: unknown) => void = () => undefined,
): ManualBackupFolder[] {
  const manual = joinPath(joinPath(files.documentDirectory, BACKUPS_FOLDER), MANUAL_BACKUPS_FOLDER);
  return judgeManualBackupFolders({
    files,
    manualFolder: manual,
    reportReadError: (error) => report({ name: nameOfError(error), ...LOOKUP_REPORT }),
    onSkippedEntry,
  });
}

/**
 * Picks the backup to name from the `replaced` folders: the newest that may be finished, with the
 * path to share if its ZIP ends intact.
 *
 * Edge case (#124): next to an older intact folder that is replaced too, a newer one whose ZIP
 * cannot be read right now is named – without a path to share – because the dialog names the
 * newest backup that goes (ADR-0034 §4). So the older one is not deleted without a share offer,
 * the newest intact folder among the replaced ones is returned as `olderShareable`. It is rare:
 * two replaced backups are there only after a failed delete or a power loss.
 */
function pickPreviousBackup(replaced: readonly JudgedManualBackupFolder[]): PreviousManualBackup {
  const newest = newestOf(replaced.filter(mayBeFinishedBackup));
  if (newest === null) return { kind: 'none' };
  const shareablePath = intactZipPathOf(newest);
  const found = { kind: 'found', takenAt: newest.takenAt, shareablePath } as const;
  if (shareablePath !== null) return found;
  const older = newestOf(replaced.flatMap(shareableOf));
  return older === null ? found : { ...found, olderShareable: older };
}

/** `folder` as a backup to share if its ZIP ends intact, else nothing. */
function shareableOf(folder: ManualBackupFolder): ShareableManualBackup[] {
  const shareablePath = intactZipPathOf(folder);
  return shareablePath === null ? [] : [{ takenAt: folder.takenAt, shareablePath }];
}

/** The entry with the largest `<ms>` in `entries`, or null if there is none. */
function newestOf<Entry extends { readonly takenAt: number }>(
  entries: readonly Entry[],
): Entry | null {
  return entries.reduce<Entry | null>(
    (found, entry) => (found === null || entry.takenAt > found.takenAt ? entry : found),
    null,
  );
}

/**
 * Whether `folder` may hold a finished backup: its ZIP ends intact, or could not be read. A ZIP
 * cut short or a folder without a final-named ZIP holds nothing a user could restore.
 */
function mayBeFinishedBackup(folder: JudgedManualBackupFolder): boolean {
  return folder.state.kind === 'intact' || folder.state.kind === 'unreadable';
}
