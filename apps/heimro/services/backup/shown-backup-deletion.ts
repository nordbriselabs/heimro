/**
 * The backup screen's delete of a manual backup (ADR-0034 §4, as bound by §5 and §7 "The user's
 * choice holds"): the delete of a shown backup, and the delete of a further copy: an unjudged
 * folder the screen shows because it holds a regular `*.zip`, or a folder kept only because of a
 * `*.partial` that may be a finished backup (`keepForPartial`, ADR-0054 addendum point 6). The
 * screen itself is #104 and #290.
 *
 * Both run under the data lock of B1 (`data-lock.ts`), so they never run during a backup or a
 * restore, and both touch only `backups/manual/`. They judge the folders again under the lock,
 * but act only on what the screen showed (by `<ms>`):
 * - **A shown backup's delete** erases the chosen folder, and besides it only leftovers: every
 *   `<ms>` folder outside the kept sets of the judgement under the lock that the screen did not
 *   show. It never touches another shown backup or a further copy, whatever the judgement under
 *   the lock says of them. If that judgement throws, it erases only the chosen folder.
 * - **A further copy's delete** erases only its own folder, and only while the judgement under
 *   the lock still finds it unjudged or kept only because of a `*.partial`; otherwise, and when that
 *   judgement throws, it erases nothing and asks the screen to reload: a short `lstat` failure can
 *   make a real backup look like a further copy, and the cleanup can have given a `*.partial` its
 *   final name since.
 *
 * Every folder is erased by the one rule all erasing paths share (`removeOrClearFolder`): deleted
 * as a whole, or cleared by its regular `*.zip` and `*.partial` files if a link or another entry
 * type inside refuses that. Nothing is ever followed through a link.
 *
 * With a restore marker or `data.previous/` in the document directory nothing is erased: start-up
 * recovery has not finished that restore yet, and a manual backup may be the last good copy of the data.
 * Only one that this start tolerates (`toleratedMarkers`) stops nothing: that restore is finished.
 *
 * Logs: only `name`, `code` and `step` of each error, through `report`; never a `cause`, a
 * `message` or a path (ADR-0012 §11).
 */
import { isStoppedByRestoreMarker } from '../database/data-folder';
import { joinPath } from '../database/paths';
import { BACKUPS_FOLDER, MANUAL_BACKUPS_FOLDER } from './backup-layout';
import { codeOfError, nameOfError, type ReportBackup } from './backup-service';
import type { DataLock } from './data-lock';
import type { LeftoverFiles } from './leftover-cleanup';
import { removeOrClearFolder, type FolderRemoval } from './manual-backup-folder-removal';
import {
  isManualBackupFolderName,
  judgeManualBackupFolders,
  keptManualBackupFolders,
  type ManualBackupFolder,
} from './manual-backup-folders';

/** What the screen showed when the user chose a delete, each entry by its `<ms>`. */
export interface ShownManualBackups {
  /** The `<ms>` of each backup shown as a backup (`keepMarked`, `keepUnmarked`, `keepProtected`). */
  readonly backups: readonly number[];
  /**
   * The `<ms>` of each further copy shown: an unjudged folder with a regular `*.zip`, or one of
   * `keepForPartial`.
   */
  readonly furtherCopies: readonly number[];
}

/**
 * What stayed of the folder the user chose to delete, so the screen can say so (ADR-0034 §4).
 * - `nothing`: the folder is gone, or was gone already.
 * - `refused-entries`: every regular `*.zip` and `*.partial` is gone, but the folder stays with
 *   entries the app never deletes (a link, another entry type, a folder named `*.zip`). No ZIP the
 *   app wrote is left.
 * - `zip`: erasing failed, so a ZIP may still be on the device; the screen keeps showing it and
 *   offers "Erneut versuchen".
 */
export type ChosenFolderRemains = 'nothing' | 'refused-entries' | 'zip';

/** How a shown backup's delete ended. */
export type ShownBackupDeletion =
  /** The delete ran; `remains` says what stayed of the chosen folder. */
  | { readonly status: 'done'; readonly remains: ChosenFolderRemains }
  /** A restore marker exists: nothing was erased; the user has to restart the app. */
  | { readonly status: 'restart-required' };

/** How a further copy's delete ended. */
export type FurtherCopyDeletion =
  /** The delete ran; `remains` says what stayed of the further copy's folder. */
  | { readonly status: 'done'; readonly remains: ChosenFolderRemains }
  /**
   * Under the lock the folder was neither unjudged nor kept only because of a `*.partial`, was gone,
   * or the folders could not be judged: nothing was erased, and the screen reads the folders again.
   */
  | { readonly status: 'reload' }
  /** A restore marker exists: nothing was erased; the user has to restart the app. */
  | { readonly status: 'restart-required' };

/** What both deletes need. */
interface ManualBackupDeleteOptions {
  readonly lock: Pick<DataLock, 'runExclusive'>;
  readonly files: LeftoverFiles;
  /**
   * The restore markers and `data.previous/` this start opened next to
   * (`StartedDatabase.toleratedMarkers`), asked under the lock. Without it each of them stops the delete.
   */
  readonly toleratedMarkers?: () => readonly string[];
  /** The `<ms>` of the entry the user chose to delete. */
  readonly takenAt: number;
  /** Receives every error the delete goes on after, for dev logs. */
  readonly report: ReportBackup;
}

/** What `deleteShownBackup` needs. */
export interface DeleteShownBackupOptions extends ManualBackupDeleteOptions {
  /** What the screen showed; `takenAt` must be one of its `backups`. */
  readonly shown: ShownManualBackups;
}

/** What `deleteFurtherCopy` needs. */
export type DeleteFurtherCopyOptions = ManualBackupDeleteOptions;

/**
 * The `<ms>` passed to a delete is no manual-backup folder name, or a shown backup's delete was
 * asked for a backup the screen did not show as one. A wiring error: nothing was erased, and the
 * lock was not taken. No `message` holds a path.
 */
export class InvalidBackupDeleteRequestError extends Error {
  override readonly name = 'InvalidBackupDeleteRequestError';
  readonly code = 'invalidBackupDeleteRequest';

  constructor() {
    super('the backup to delete is no shown manual backup');
  }
}

/** A delete reads and erases only the backups; a write to the data cannot harm it. */
const LETS_WRITES_THROUGH = { blocksWrites: false } as const;

/** The `step` of the reports of a shown backup's delete. */
const SHOWN_BACKUP_STEP = 'delete-shown-backup';

/** The `step` of the reports of a further copy's delete. */
const FURTHER_COPY_STEP = 'delete-further-copy';

/** What each outcome of `removeOrClearFolder` leaves of the folder. */
const REMAINS_AFTER: Readonly<Record<FolderRemoval, ChosenFolderRemains>> = {
  removed: 'nothing',
  cleared: 'refused-entries',
  failed: 'zip',
};

/**
 * Deletes the shown backup `takenAt` under the data lock (ADR-0034 §4): erases its folder,
 * whatever the judgement under the lock says of it, and every leftover – a `<ms>` folder outside
 * the kept sets of that judgement that the screen did not show. Never touches another shown
 * backup or a further copy. If the judgement under the lock throws, it is reported and only the
 * chosen folder is erased. A leftover that cannot be erased is reported only: the leftover
 * cleanup tries again at the next start.
 *
 * @throws {InvalidBackupDeleteRequestError} before the lock is taken, if `takenAt` is no `<ms>`
 *   name or not among `shown.backups`.
 * @throws whatever listing the document directory throws, before anything is erased.
 */
export function deleteShownBackup(options: DeleteShownBackupOptions): Promise<ShownBackupDeletion> {
  const { takenAt, shown } = options;
  if (!isFolderTime(takenAt) || !shown.backups.includes(takenAt)) {
    return Promise.reject(new InvalidBackupDeleteRequestError());
  }
  return options.lock.runExclusive(async (): Promise<ShownBackupDeletion> => {
    if (isStoppedByMarker(options)) return { status: 'restart-required' };
    return { status: 'done', remains: eraseShownBackup(options) };
  }, LETS_WRITES_THROUGH);
}

/**
 * Deletes the further copy `takenAt` under the data lock (ADR-0034 §4 "Unjudged folders on the
 * screen", ADR-0054 addendum point 6): erases its own folder only if the judgement under the lock
 * still finds it unjudged or in `keepForPartial`. Nothing else is ever erased.
 *
 * @throws {InvalidBackupDeleteRequestError} before the lock is taken, if `takenAt` is no `<ms>`
 *   name.
 * @throws whatever listing the document directory throws, before anything is erased.
 */
export function deleteFurtherCopy(options: DeleteFurtherCopyOptions): Promise<FurtherCopyDeletion> {
  if (!isFolderTime(options.takenAt)) return Promise.reject(new InvalidBackupDeleteRequestError());
  return options.lock.runExclusive(async (): Promise<FurtherCopyDeletion> => {
    if (isStoppedByMarker(options)) return { status: 'restart-required' };
    return eraseFurtherCopy(options);
  }, LETS_WRITES_THROUGH);
}

/** Whether `takenAt` names a manual-backup folder. */
function isFolderTime(takenAt: number): boolean {
  return Number.isSafeInteger(takenAt) && isManualBackupFolderName(String(takenAt));
}

/**
 * Whether a restore marker or `data.previous/` that this start does not tolerate sits in the document
 * directory.
 *
 * @throws whatever listing the document directory throws.
 */
function isStoppedByMarker({ files, toleratedMarkers }: ManualBackupDeleteOptions): boolean {
  return isStoppedByRestoreMarker(files.list(files.documentDirectory), toleratedMarkers?.());
}

/** The path of `backups/manual/`. */
function manualFolderOf(files: LeftoverFiles): string {
  return joinPath(joinPath(files.documentDirectory, BACKUPS_FOLDER), MANUAL_BACKUPS_FOLDER);
}

/** A `ReportBackup` call for `error` under `step`: its name and fixed code, never a path. */
function reporterFor(report: ReportBackup, step: string): (error: unknown) => void {
  return (error) => report({ name: nameOfError(error), code: codeOfError(error), step });
}

/**
 * Judges every `<ms>` folder in `manualFolder`, or returns null (reported) if the judgement
 * throws. A folder that cannot be listed is reported and not in it, so no caller acts on it.
 */
function judgeOrNull(
  files: LeftoverFiles,
  manualFolder: string,
  reportError: (error: unknown) => void,
): ManualBackupFolder[] | null {
  try {
    return judgeManualBackupFolders({ files, manualFolder, reportReadError: reportError });
  } catch (error) {
    reportError(error);
    return null;
  }
}

/** The steps of a shown backup's delete, under the lock and after the marker check. */
function eraseShownBackup(options: DeleteShownBackupOptions): ChosenFolderRemains {
  const { files, takenAt } = options;
  const reportError = reporterFor(options.report, SHOWN_BACKUP_STEP);
  const manualFolder = manualFolderOf(files);
  // Judged before the chosen folder is erased, so the judgement sees the folders the screen saw.
  const folders = judgeOrNull(files, manualFolder, reportError);
  const remains = eraseChosenFolder(files, joinPath(manualFolder, String(takenAt)), reportError);
  if (folders !== null) {
    for (const leftover of leftoversOf(folders, options.shown)) {
      // Each failure is reported already; a leftover that stays is no news for the user.
      removeOrClearFolder(files, leftover.path, reportError);
    }
  }
  return remains;
}

/**
 * The folders among `folders` that a shown backup's delete erases besides the chosen one: those
 * outside the kept sets (ADR-0034 §3) whose `<ms>` the screen showed neither as a backup nor as a
 * further copy. The chosen folder is a shown backup, so it is never among them.
 */
function leftoversOf(
  folders: readonly ManualBackupFolder[],
  shown: ShownManualBackups,
): ManualBackupFolder[] {
  const keptPaths = new Set(keptManualBackupFolders(folders).kept.map((folder) => folder.path));
  const shownTimes = new Set([...shown.backups, ...shown.furtherCopies]);
  return folders.filter((folder) => !keptPaths.has(folder.path) && !shownTimes.has(folder.takenAt));
}

/**
 * Erases the chosen folder at `path` by the shared rule, or nothing if it is gone already. A
 * check that throws (a `<ms>` link, a failing `lstat`) is reported, and the shared rule then
 * refuses the entry itself without following it.
 */
function eraseChosenFolder(
  files: LeftoverFiles,
  path: string,
  reportError: (error: unknown) => void,
): ChosenFolderRemains {
  if (isGone(files, path, reportError)) return 'nothing';
  return REMAINS_AFTER[removeOrClearFolder(files, path, reportError)];
}

/** Whether nothing sits at `path`; false (reported) if that cannot be checked. */
function isGone(
  files: LeftoverFiles,
  path: string,
  reportError: (error: unknown) => void,
): boolean {
  try {
    return files.kind(path) === 'missing';
  } catch (error) {
    reportError(error);
    return false;
  }
}

/** The steps of a further copy's delete, under the lock and after the marker check. */
function eraseFurtherCopy(options: DeleteFurtherCopyOptions): FurtherCopyDeletion {
  const { files, takenAt } = options;
  const reportError = reporterFor(options.report, FURTHER_COPY_STEP);
  const folders = judgeOrNull(files, manualFolderOf(files), reportError);
  const copy = furtherCopiesOf(folders ?? []).find((folder) => folder.takenAt === takenAt);
  if (copy === undefined) return { status: 'reload' };
  return {
    status: 'done',
    remains: REMAINS_AFTER[removeOrClearFolder(files, copy.path, reportError)],
  };
}

/** The folders among `folders` that hold a further copy at most, never a backup of their own. */
function furtherCopiesOf(folders: readonly ManualBackupFolder[]): ManualBackupFolder[] {
  const unjudged = folders.filter((folder) => folder.marking === 'unjudged');
  return [...unjudged, ...keptManualBackupFolders(folders).keepForPartial];
}
