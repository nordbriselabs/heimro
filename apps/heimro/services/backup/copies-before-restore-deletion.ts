/**
 * The user's delete of the copies from before a restore (ADR-0061 §2): all the copies shown, and nothing
 * else. It never deletes a copy the app may need for its own updates, never the folder `snapshots/`, and
 * starts no leftover cleanup.
 *
 * What it deletes can be all that is left of the data, and the other copies in the folder are the only way
 * back from a broken migration. So in doubt it deletes nothing. The list that was shown is a snapshot taken
 * without the data lock, so under the lock:
 * 1. The user may have called it off, or a restore may be unfinished (`isUserDeletionLocked`): nothing goes.
 * 2. The list is read again (`readCopiesBeforeRestore`), with the number of the database that is open now
 *    and a new look at the other data folders. It must name the same copies, with the same size and time of
 *    change. One without a known time proves nothing (`not-recognisable`).
 * 3. In one synchronous step with the delete, the database slot must hold the start of step 2, and `lstat`
 *    and `realpath` must show each copy as step 2 classified it. All are checked before the first one goes,
 *    and each again right before its own `unlink`.
 *
 * Each copy goes on its own with the native `unlink`, which never removes a folder. Nothing is written. So
 * after an error or the end of the app some copies are gone and the others are whole: the next list shows
 * them, and they can be deleted again.
 *
 * Logs: only `name`, `code` and `step` of each error, through `report`; never a path or a name of a copy.
 */
import { joinPath, SNAPSHOTS_FOLDER } from '../database/paths';
import type { StartedDatabase } from '../database/start-database';
import type { FileTree } from '../files/file-stat';
import { codeOfError, nameOfError, type ReportBackup } from './backup-service';
import type { CopiesBeforeRestore, CopyBeforeRestore } from './copies-before-restore';
import type { DataLock } from './data-lock';
import { confirmNamedEntry } from './named-entry';
import { eraseIfConfirmed, type NotErased } from './shown-backup-deletion';
import type { UserDeletionLockOptions } from './user-deletion-lock';

/** A copy as it was shown. Its time is part of its name. */
export type ShownCopyBeforeRestore = Pick<CopyBeforeRestore, 'name' | 'sizeInBytes' | 'modifiedAt'>;

/** How the delete ended. */
export type CopiesBeforeRestoreDeletion =
  /**
   * The delete was tried. `nothing`: all the copies are gone. `copies`: at least one is still there, or may
   * be. The screen reads the list again and offers another try with it.
   */
  | { readonly status: 'done'; readonly remains: 'nothing' | 'copies' }
  /**
   * Nothing was deleted: the time of change of a copy is not known, so nothing shows that it is the one the
   * user saw. Another try helps only if it can be read then.
   */
  | { readonly status: 'not-recognisable' }
  /**
   * `reload`: nothing was deleted. The copies are not the ones shown any more, a copy or `snapshots/` cannot
   * be read, or another start took the database slot. The screen reads the list again.
   * `cancelled`: the delete was called off before it began.
   * `restart-required`: a restore may be unfinished; the user has to restart the app.
   */
  | NotErased;

/** What `deleteCopiesBeforeRestore` needs. */
export interface DeleteCopiesBeforeRestoreOptions {
  readonly lock: Pick<DataLock, 'runExclusive'>;
  readonly tree: Pick<FileTree, 'list' | 'lstat' | 'realpath' | 'unlink'>;
  /** The app's document directory, a plain absolute path without trailing `/`. */
  readonly documentDirectory: string;
  /** What the database slot holds (`heldDatabase`). Read only once the lock is held. */
  readonly heldStart: UserDeletionLockOptions['heldStart'];
  /** Reads the list again (`readCopiesBeforeRestore`). Called only once the lock is held. */
  readonly readCopies: () => Promise<CopiesBeforeRestore>;
  /** All the copies the user saw, in the order of the list. */
  readonly shown: readonly ShownCopyBeforeRestore[];
  /** Whether the user called it off. Asked last in one synchronous step with the delete. */
  readonly isCancelled: () => boolean;
  /** Receives every error the delete goes on after, for dev logs. */
  readonly report: ReportBackup;
}

/** The delete was asked for without a copy. A wiring error: the lock was not taken. */
export class NoCopiesToDeleteError extends Error {
  override readonly name = 'NoCopiesToDeleteError';
  readonly code = 'noCopiesToDelete';

  constructor() {
    super('there is no copy to delete');
  }
}

/** The list as it was read under the lock. */
interface ClassifiedCopies {
  /** What the slot held before the list was read. */
  readonly start: StartedDatabase | undefined;
  readonly copies: readonly CopyBeforeRestore[];
}

/** The `step` of the reports. */
const STEP = 'delete-copies-before-restore';

/**
 * Deletes the copies `shown` under the data lock if they are still exactly the copies from before a restore.
 *
 * @throws {NoCopiesToDeleteError} before the lock is taken, if `shown` is empty.
 * @throws whatever listing the document directory or `readCopies` throws, before anything is deleted.
 */
export function deleteCopiesBeforeRestore(
  options: DeleteCopiesBeforeRestoreOptions,
): Promise<CopiesBeforeRestoreDeletion> {
  const { lock, tree, documentDirectory, heldStart, readCopies, shown, isCancelled } = options;
  if (shown.length === 0) return Promise.reject(new NoCopiesToDeleteError());
  const files = {
    documentDirectory,
    list: (path: string) => tree.list(path).map(({ name }) => name),
  };
  let classified: ClassifiedCopies | null = null;
  const stillHolds = async (): Promise<boolean> => {
    const start = heldStart();
    const now = await readCopies();
    if (now.status !== 'read' || !isSameList(now.copies, shown)) return false;
    classified = { start, copies: now.copies };
    return true;
  };
  return eraseIfConfirmed(
    { lock, heldStart, files, confirmation: { stillHolds, isCancelled } },
    () => (classified === null ? { status: 'reload' } : deleteClassified(options, classified)),
  );
}

/** Whether both lists name the same copies in the same state. */
function isSameList(
  now: readonly CopyBeforeRestore[],
  shown: readonly ShownCopyBeforeRestore[],
): boolean {
  return (
    now.length === shown.length &&
    now.every((copy, index) => {
      const before = shown[index];
      return (
        copy.name === before?.name &&
        copy.sizeInBytes === before.sizeInBytes &&
        copy.modifiedAt === before.modifiedAt
      );
    })
  );
}

/** Step 3 of the module comment. Synchronous on purpose. Its paths come from the new list only. */
function deleteClassified(
  options: DeleteCopiesBeforeRestoreOptions,
  { start, copies }: ClassifiedCopies,
): CopiesBeforeRestoreDeletion {
  const { tree, heldStart } = options;
  // Both times are unknown then, and a file swapped for one of the same size would look the same.
  if (copies.some(({ modifiedAt }) => modifiedAt === null)) return { status: 'not-recognisable' };
  const mayGo = (copy: CopyBeforeRestore): boolean =>
    heldStart() === start && isAsClassified(copy, options);
  if (!copies.every(mayGo)) return { status: 'reload' };

  for (const copy of copies) {
    // Something else changes the folder, so none of the others is certain any more either.
    if (!mayGo(copy)) break;
    try {
      tree.unlink(pathOf(copy, options));
    } catch (error) {
      // The others were shown and confirmed as well, and each is checked again on its own.
      reportError(error, options);
    }
  }
  // Asked in every case: a delete that threw can have landed, and "gone" is said only if it was seen.
  return {
    status: 'done',
    remains: copies.every((copy) => isGone(copy, options)) ? 'nothing' : 'copies',
  };
}

/** Whether the same regular file is still at its own path; false (reported) if that cannot be checked. */
function isAsClassified(
  copy: CopyBeforeRestore,
  options: DeleteCopiesBeforeRestoreOptions,
): boolean {
  const { tree, documentDirectory } = options;
  try {
    const path = pathOf(copy, options);
    const entry = confirmNamedEntry({ fileStat: tree, documentDirectory, path });
    return (
      entry.type === 'file' && entry.size === copy.sizeInBytes && entry.mtimeMs === copy.modifiedAt
    );
  } catch (error) {
    reportError(error, options);
    return false;
  }
}

/** Whether nothing sits at the path of `copy`; false (reported) if that cannot be checked. */
function isGone(copy: CopyBeforeRestore, options: DeleteCopiesBeforeRestoreOptions): boolean {
  try {
    return options.tree.lstat(pathOf(copy, options)) === null;
  } catch (error) {
    reportError(error, options);
    return false;
  }
}

function pathOf(
  { name }: CopyBeforeRestore,
  { documentDirectory }: DeleteCopiesBeforeRestoreOptions,
): string {
  return joinPath(joinPath(documentDirectory, SNAPSHOTS_FOLDER), name);
}

function reportError(error: unknown, { report }: DeleteCopiesBeforeRestoreOptions): void {
  report({ name: nameOfError(error), code: codeOfError(error), step: STEP });
}
