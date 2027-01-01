/**
 * The one check before the user deletes a copy of the data on the backup screen: a manual backup or a
 * further copy (`shown-backup-deletion.ts`), a safety backup (`safety-backup-deletion.ts`), a
 * data folder set aside (`data-folder-aside-deletion.ts`) or the copies from before a restore
 * (`copies-before-restore-deletion.ts`). After a repair that could not be finished, any of them may be the
 * last good copy (#494), so in doubt nothing may be deleted.
 *
 * It holds only while the caller holds the data lock: a restore or a repair changes the slot and the
 * document directory under that lock. Call it there, in one synchronous step with the first delete,
 * never before.
 */
import { isStoppedByRestoreMarker } from '../database/data-folder';
import { namesNeedRecovery } from '../database/restore-recovery-need';
import type { StartedDatabase } from '../database/start-database';
import type { LeftoverFiles } from './leftover-cleanup';

/** What `isUserDeletionLocked` looks at. */
export interface UserDeletionLockOptions {
  /** What the database slot holds (`heldDatabase`). */
  readonly heldStart: () => StartedDatabase | undefined;
  readonly files: Pick<LeftoverFiles, 'documentDirectory' | 'list'>;
}

/**
 * Whether nothing may be deleted and the user has to restart the app:
 * - the slot holds `restore-recovery-failed`, also without a marker (such as only `data.failed/`);
 * - the slot is empty: no start says yet that a restore needs no repair;
 * - a restore marker or `data.previous/` is there that the held start does not tolerate
 *   (`StartedDatabase.toleratedMarkers`; ADR-0012, addenda on #430);
 * - the held start could not check the data folder (`dataFolder: null`), and the names there now call
 *   for a repair that never ran (`namesNeedRecovery`), such as only `data.failed/`.
 *
 * `data.failed/` does not lock after a start that did check: the repair may have left it next to the
 * right `data/` (ADR-0012, addendum on #407). `data-folder-unexpected` does not lock by itself either.
 *
 * @throws whatever listing the document directory throws; delete nothing then.
 */
export function isUserDeletionLocked({ heldStart, files }: UserDeletionLockOptions): boolean {
  const held = heldStart();
  if (held === undefined || isLockedAfterRestore(held)) return true;
  const names = files.list(files.documentDirectory);
  if (held.dataFolder === null && namesNeedRecovery(names)) return true;
  return isStoppedByRestoreMarker(names, held.toleratedMarkers);
}

/** Whether `started` is the lock of `hold-restore-recovery-failed.ts`. */
export function isLockedAfterRestore(started: StartedDatabase | undefined): boolean {
  return started?.status.kind === 'failed' && started.status.reason === 'restore-recovery-failed';
}
