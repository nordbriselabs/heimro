/**
 * Start-up recovery of an interrupted restore (ADR-0012 §5, as amended by ADR-0029): finds the row
 * of the start-up table the document directory is in and finishes that restore, to complete
 * restored or complete old data. Runs before the database is opened, under the data lock.
 *
 * | Marker                  | `data/` | `data.previous/` | `restore-staging/` | `RestoreRecoveryRow` |
 * | ----------------------- | ------- | ---------------- | ------------------ | -------------------- |
 * | `restore.json`          | yes     | no               | yes                | `R11`                |
 * | `restore.json`          | no      | yes              | yes                | `R11-second`         |
 * | `restore.json`          | yes     | yes              | no                 | `R12`                |
 * | `restore.json`          | yes     | no               | no                 | `finish-pass`        |
 * | `restore.json` (below)  | yes     | no               | no                 | `undo-finish`        |
 * | `restore-rollback.json` | yes     | yes              | no                 | `rollback-first`     |
 * | `restore-rollback.json` | no      | yes              | no                 | `rollback-second`    |
 * | `restore-rollback.json` | yes     | no               | no                 | `rollback-finish`    |
 *
 * The steps themselves are those of the running restore (`restore-swap.ts`); this module only
 * decides which of them apply. An unreadable `restore.json` undoes the restore in the `R11-second`
 * row, rolls back in the R12 row, and finishes the pass with the current time as `<ms>`.
 *
 * **A marker that came back (#396).** Without `fsync`, a power loss can bring a deleted
 * `restore.json` back, and the app may have written to `data/` since. So no row may go forward in a
 * way that puts `data/` aside if an undone restore can look like it:
 *
 * - `R11` always undoes, whatever the marker holds: `data/` was never moved.
 * - `undo-finish` is the undo whose cleanup had already deleted `restore-staging/`: `pending.zip` is
 *   there without `data.discard/`. In a pass, P1 creates that folder while `pending.zip` exists, and
 *   only a cleanup without a marker deletes it. Only the marker is deleted, so `pending.zip` does not
 *   replace `safety.zip`.
 *
 * **Anything else is not touched.** The outcome is then `failed` (`restore-recovery-failed`), with
 * nothing renamed, deleted or created. Besides the states the ADR names, that includes states no
 * step of a restore can leave, since this app cannot tell what they hold:
 *
 * - an entry of another type at one of these names (a file or a link where a folder belongs);
 * - `data.failed/` next to `restore.json`, or next to both `data/` and `data.previous/`: only the
 *   rollback creates it, after the marker is renamed, by moving `data/` there;
 * - `data.discard/` in any row but `finish-pass`: only P1 creates it, by moving `data.previous/`
 *   there. Finishing the row would leave it to the cleanup, which may delete it.
 *
 * **A crash during recovery** leaves a row of the same table, since the steps are the same, so the
 * next start goes on. A check that crashed left `restore-check.started`, so the next start rolls
 * back instead of looping.
 *
 * **Logs.** Only `name`, `code` and `step` through `report`, never a path (ADR-0012 §11).
 */
import { DATA_FOLDER, joinPath } from '../database/paths';
import {
  BACKUPS_FOLDER,
  DATA_DISCARD_FOLDER,
  DATA_FAILED_FOLDER,
  DATA_PREVIOUS_FOLDER,
  PENDING_ZIP,
  RESTORE_MARKER_FILE,
  RESTORE_ROLLBACK_MARKER_FILE,
  RESTORE_STAGING_FOLDER,
  SAFETY_BACKUPS_FOLDER,
} from './backup-layout';
import type { ReportBackup } from './backup-service';
import type { RestoreMarkerReading } from './restore-marker';
import {
  finishRestorePass,
  rollBackRestore,
  swapRestoredData,
  undoBeforeSwap,
  undoRestore,
  type RestoredDatabase,
  type RestoreRollbackStart,
  type RestoreSwapFiles,
  type RestoreSwapStart,
  type RestoreSwapStep,
} from './restore-swap';

/** What `recoverInterruptedRestore` needs. */
export interface RestoreRecoveryOptions<Connection> {
  readonly files: RestoreSwapFiles;
  readonly database: RestoredDatabase<Connection>;
  /** Reads `restore.json` (`readRestoreMarker`); called only in a row that has it. */
  readonly readMarker: () => Promise<RestoreMarkerReading>;
  /** The clock, in ms UTC: the `<ms>` of `data.damaged-<ms>/` if the marker is unreadable. */
  readonly now: () => number;
  readonly report: ReportBackup;
}

/** A row of the start-up table in which recovery acts. */
export type RestoreRecoveryRow =
  | 'R11'
  | 'R11-second'
  | 'R12'
  | 'finish-pass'
  | 'undo-finish'
  | 'rollback-first'
  | 'rollback-second'
  | 'rollback-finish';

/** Why recovery failed, besides the step of the swap that did; a fixed identifier. */
export type RestoreRecoveryFailure =
  /** A state the start-up table does not know; nothing was touched. */
  | 'unknown-state'
  /** The state could not be read (`lstat` failed); nothing was touched. */
  | 'read-state'
  /** `restore.json` could not be read at all; nothing was touched. */
  | 'read-marker'
  /** `restore.json` has a `marker_version` this app does not know; nothing was touched. */
  | 'marker-version'
  | RestoreSwapStep;

/** How recovery ended. */
export type RestoreRecoveryOutcome<Connection> =
  /** No marker and no folder of a swap: the start goes on with its own check. Nothing was touched. */
  | { readonly status: 'not-needed' }
  /**
   * The restored data is final in `data/`. `connection` is R12's and becomes the app's one handle;
   * null if an earlier run had checked the data already, and the start opens `data/home.db`.
   */
  | { readonly status: 'restored'; readonly connection: Connection | null }
  /** The old data is in `data/` again, unchanged; the start opens it. */
  | { readonly status: 'undone' }
  /** `restore-recovery-failed`: `data/home.db` must not be opened. */
  | {
      readonly status: 'failed';
      /** The row found; null for a state that is none, or could not be read. */
      readonly row: RestoreRecoveryRow | null;
      readonly failure: RestoreRecoveryFailure;
      /**
       * True if a connection may still be open: only closing the app completely helps, and
       * recovery must not run again in this process.
       */
      readonly restartRequired: boolean;
    };

/** `backups/safety/pending.zip`, relative to the document directory. */
const PENDING_ZIP_NAME = joinPath(joinPath(BACKUPS_FOLDER, SAFETY_BACKUPS_FOLDER), PENDING_ZIP);

/** The code reported for a state that recovery refuses. */
const REFUSED_CODE = 'restoreRecoveryRefused';

/** The `name` reported for a refusal that no error caused. */
const REFUSED_NAME = 'RestoreRecoveryRefused';

/**
 * Finds the row of the start-up table and finishes the restore; see the module comment. Never
 * throws unless `report` does. Calling it again after `failed` goes on from the state found then,
 * unless `restartRequired` is true.
 *
 * The caller holds the data lock, and no connection to `data/home.db` is open.
 */
export async function recoverInterruptedRestore<Connection>(
  options: RestoreRecoveryOptions<Connection>,
): Promise<RestoreRecoveryOutcome<Connection>> {
  let row: RestoreRecoveryRow | 'none' | 'unknown';
  try {
    row = findRow(options.files);
  } catch (error) {
    return refused(options, null, 'read-state', error);
  }
  switch (row) {
    case 'none':
      return { status: 'not-needed' };
    case 'unknown':
      return refused(options, null, 'unknown-state');
    case 'rollback-first':
      return rollBack(options, row, 'rollback-failed');
    case 'rollback-second':
      return rollBack(options, row, 'rollback-previous');
    case 'rollback-finish':
      return rollBack(options, row, 'rollback-cleanup');
    default:
      return recoverWithMarker(options, row);
  }
}

/** A row with `restore.json`, whose action depends on the marker's content. */
type MarkerRow = Exclude<
  RestoreRecoveryRow,
  'rollback-first' | 'rollback-second' | 'rollback-finish'
>;

/** The rows of `MarkerRow` that undo the restore whatever the marker holds. */
type UndoRow = Extract<MarkerRow, 'R11' | 'undo-finish'>;

/** Reads `restore.json` and finishes, checks or undoes the restore. */
async function recoverWithMarker<Connection>(
  options: RestoreRecoveryOptions<Connection>,
  row: MarkerRow,
): Promise<RestoreRecoveryOutcome<Connection>> {
  let reading: RestoreMarkerReading;
  try {
    reading = await options.readMarker();
  } catch (error) {
    return refused(options, row, 'read-marker', error);
  }
  switch (reading.status) {
    case 'missing':
      // `findRow` saw it a moment ago, so the state is not what it seemed.
      return refused(options, row, 'read-marker');
    case 'unknown-version':
      return refused(options, row, 'marker-version');
    case 'unreadable':
    case 'valid':
      break;
  }
  if (row === 'R11') return undone(row, undoBeforeSwap(options));
  if (row === 'undo-finish') return undone(row, undoRestore(options, 'undo-marker'));
  if (reading.status === 'unreadable') return recoverUnreadable(options, row);

  const { marker } = reading;
  if (row === 'finish-pass') return finishPass(options, marker.createdAt);
  const outcome = await swapRestoredData({ ...options, marker }, SWAP_STARTS[row]);
  switch (outcome.status) {
    case 'restored':
      return outcome;
    case 'undone':
      return { status: 'undone' };
    case 'restart-required':
      return {
        status: 'failed',
        row,
        failure: outcome.step,
        restartRequired: outcome.connectionMayBeOpen === true,
      };
  }
}

/** Where the swap goes on in each row before the pass. */
const SWAP_STARTS: Readonly<Record<Exclude<MarkerRow, UndoRow | 'finish-pass'>, RestoreSwapStart>> =
  {
    'R11-second': 'R11-staging',
    R12: 'R12-start',
  };

/** The rows with an unreadable `restore.json` (ADR-0012 §5, ADR-0029 §1). */
function recoverUnreadable<Connection>(
  options: RestoreRecoveryOptions<Connection>,
  row: Exclude<MarkerRow, UndoRow>,
): RestoreRecoveryOutcome<Connection> {
  switch (row) {
    case 'R11-second':
      return undone(row, undoRestore(options, 'undo-previous'));
    case 'R12':
      return rollBack(options, row, 'rollback-marker');
    case 'finish-pass':
      return finishPass(options, options.now());
  }
}

function finishPass<Connection>(
  options: RestoreRecoveryOptions<Connection>,
  createdAt: number,
): RestoreRecoveryOutcome<Connection> {
  const failed = finishRestorePass({ ...options, createdAt });
  if (failed !== null) return stepFailed('finish-pass', failed);
  return { status: 'restored', connection: null };
}

function rollBack<Connection>(
  options: RestoreRecoveryOptions<Connection>,
  row: RestoreRecoveryRow,
  from: RestoreRollbackStart,
): RestoreRecoveryOutcome<Connection> {
  return undone(row, rollBackRestore(options, from));
}

/** The outcome of an undo or a rollback: `failed` is the step that failed, or null. */
function undone(
  row: RestoreRecoveryRow,
  failed: RestoreSwapStep | null,
): RestoreRecoveryOutcome<never> {
  return failed === null ? { status: 'undone' } : stepFailed(row, failed);
}

/** A step failed without a connection ever open; `restore-swap.ts` reported it. */
function stepFailed(
  row: RestoreRecoveryRow,
  failure: RestoreSwapStep,
): RestoreRecoveryOutcome<never> {
  return { status: 'failed', row, failure, restartRequired: false };
}

/** Reports why recovery touched nothing. `error` is what made it refuse, if anything threw. */
function refused(
  { report }: { readonly report: ReportBackup },
  row: RestoreRecoveryRow | null,
  failure: Exclude<RestoreRecoveryFailure, RestoreSwapStep>,
  error?: unknown,
): RestoreRecoveryOutcome<never> {
  const name = error instanceof Error ? error.name : REFUSED_NAME;
  report({ name, code: REFUSED_CODE, step: failure });
  return { status: 'failed', row, failure, restartRequired: false };
}

/** What sits at each name the start-up table looks at. */
interface FoundEntries {
  readonly data: boolean;
  readonly previous: boolean;
  readonly staging: boolean;
  readonly failed: boolean;
  readonly discard: boolean;
  /** Whether anything sits at `backups/safety/pending.zip`. */
  readonly pending: boolean;
}

/**
 * The row the document directory is in; `none` if no restore is to be finished, `unknown` for
 * every state the table does not know.
 *
 * @throws whatever `lstat` throws.
 */
function findRow(files: RestoreSwapFiles): RestoreRecoveryRow | 'none' | 'unknown' {
  const typeAt = (name: string) =>
    files.fileStat.lstat(joinPath(files.documentDirectory, name))?.type ?? null;
  const marker = typeAt(RESTORE_MARKER_FILE);
  const rollbackMarker = typeAt(RESTORE_ROLLBACK_MARKER_FILE);
  const folders = {
    data: typeAt(DATA_FOLDER),
    previous: typeAt(DATA_PREVIOUS_FOLDER),
    staging: typeAt(RESTORE_STAGING_FOLDER),
    failed: typeAt(DATA_FAILED_FOLDER),
    discard: typeAt(DATA_DISCARD_FOLDER),
  };
  if (marker === null && rollbackMarker === null) {
    // `data.damaged-<ms>/` without `data/` is left to the start's own check (`data-folder.ts`).
    if (folders.previous !== null || folders.failed !== null) return 'unknown';
    if (folders.data !== null) return 'none';
    return folders.staging === null && folders.discard === null ? 'none' : 'unknown';
  }
  if (marker !== null && rollbackMarker !== null) return 'unknown';
  if ((marker ?? rollbackMarker) !== 'file') return 'unknown';
  if (Object.values(folders).some((type) => type !== null && type !== 'directory')) {
    return 'unknown';
  }
  const found: FoundEntries = {
    data: folders.data !== null,
    previous: folders.previous !== null,
    staging: folders.staging !== null,
    failed: folders.failed !== null,
    discard: folders.discard !== null,
    pending: typeAt(PENDING_ZIP_NAME) !== null,
  };
  return (marker === null ? rollbackRow(found) : markerRow(found)) ?? 'unknown';
}

/** The row with `restore.json`, or null. */
function markerRow(found: FoundEntries): MarkerRow | null {
  const { data, previous, staging, failed, discard, pending } = found;
  if (failed) return null;
  if (data && !previous && !staging) return pending && !discard ? 'undo-finish' : 'finish-pass';
  if (discard) return null;
  if (data && !previous) return 'R11';
  if (!data && previous && staging) return 'R11-second';
  if (data && previous && !staging) return 'R12';
  return null;
}

/** The row with `restore-rollback.json`, or null. */
function rollbackRow(found: FoundEntries): RestoreRecoveryRow | null {
  const { data, previous, staging, failed, discard } = found;
  if (staging || discard) return null;
  if (data && previous) return failed ? null : 'rollback-first';
  if (previous) return 'rollback-second';
  return data ? 'rollback-finish' : null;
}
