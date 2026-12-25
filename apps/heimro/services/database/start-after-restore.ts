/**
 * The one connection to `data/home.db` after a restore, or after the repair of an interrupted one
 * (ADR-0012 amendment 1, ADR-0055 §3). Two ways lead to it:
 *
 * - `createRestoredDatabaseStart`, for the running restore only: the restored data passed its check
 *   (R12) on an open connection. That connection becomes the app's one handle; `home.db` is not
 *   opened again.
 * - `startDatabaseAfterRestore`: no connection is open (after every start repair, and after a restore
 *   that was rolled back), so the normal database start runs once.
 *
 * Both put their result into the database slot in one synchronous step, instead of the failed start
 * that sat there, so no other code sees the slot empty and opens `home.db` as well. Pure over
 * injected dependencies, so Jest runs them with fakes. For the repair at start and for the running
 * restore; the caller holds the data lock, with writes blocked.
 */
import { DatabaseError } from '@nordbrise/home-core';

import { reportingThatNeverThrows, type ReportError } from '../report-safely';
import { CLOSED, tryClose } from './close-connection';
import { prepareSnapshotsFolder } from './data-folder';
import { heldDatabase, replaceHeldDatabase, type SlotScope } from './live-database-slot';
import { databaseLayout, type DatabaseLayout } from './paths';
import { startAndHold } from './retry-database-start';
import type { SnapshotKeepingScope } from './snapshot-keeping';
import { removeUndoneSnapshot } from './snapshot-retention';
import {
  finishStart,
  setUpAndMigrate,
  type MigratedStart,
  type OpenedDatabase,
  type StartDatabaseDeps,
  type StartedDatabase,
  type SyncDatabase,
} from './start-database';

/** How the handover or the normal start after a restore ended. */
export interface StartAfterRestoreResult {
  /**
   * `held`: the slot holds the new start, `ready` or failed (safe mode). `refused`: the slot
   * already held a connection or asked for a restart; it is unchanged, and nothing was opened.
   */
  readonly outcome: 'held' | 'refused';
  /** What the slot holds now. */
  readonly started: StartedDatabase;
  /**
   * True if a connection may be open that is not the app's one usable handle in the slot: outside
   * the slot, or named there only because it could not be shown closed. The caller then keeps the
   * latch in process memory (ADR-0046 §5); it releases it only for false.
   */
  readonly strayConnection: boolean;
}

/** What `createRestoredDatabaseStart` needs; the same as the normal start, except `open`. */
export interface RestoredDatabaseStartDeps extends Pick<
  StartDatabaseDeps,
  'files' | 'syncDeps' | 'reportError'
> {
  /** Where the slots live; `globalThis` in the app. */
  readonly scope?: SlotScope & SnapshotKeepingScope;
}

/** The parts of a database start around the check of restored data (R12 to P3, or the rollback). */
export interface RestoredDatabaseStart {
  /**
   * `setUp` of R12 (`expo-restored-database.ts`): creates `snapshots/` if it is missing, sets the
   * connection up and migrates it, with a copy, like the normal start. Deletes no old copy, since
   * the restore can still fail.
   *
   * @throws {SnapshotsFolderUnexpectedError} if a file sits at `snapshots/`.
   * @throws whatever `setUpAndMigrate` throws; the restore is then rolled back.
   */
  setUp(database: SyncDatabase): void;
  /**
   * Deletes the copy of the backup's data that `setUp` of this same object took, also one that a
   * failed migration kept (`snapshotKept`). Call it only for a restore that ended `undone`: rolled
   * back completely, with the old data in `data/` and the connection closed. Call it before the
   * normal start, whose own migration would otherwise count the copy (`pruneSnapshots`).
   *
   * Does nothing if `setUp` took no copy or the restore passed (`handOver`), and keeps the copy in
   * doubt (`removeUndoneSnapshot`). A copy whose run crashed, or failed before its rollback was
   * complete, is known to no later run: it stays until the retention deletes it. Tries once; a
   * failure is only reported. Never throws.
   */
  deleteCopyAfterUndo(): void;
  /**
   * Hands R12's connection over after the restore passed (`restored` with a connection): ensures
   * the device ID on it, puts it into the slot as `ready` and, if `setUp` took a copy, deletes old
   * ones. A failure to delete is only reported.
   *
   * If the device ID fails, the slot holds a failed start with the connection, as after a normal
   * start; the restored data stays. After a failed ROLLBACK the connection is closed first and the
   * status has `restartRequired`.
   *
   * If the slot already holds a connection or requires a restart, the slot stays as it is and
   * `connection` is closed, so it is no second handle. Never throws.
   */
  handOver(connection: OpenedDatabase): StartAfterRestoreResult;
}

/** See `RestoredDatabaseStart`. */
export function createRestoredDatabaseStart(
  deps: RestoredDatabaseStartDeps,
): RestoredDatabaseStart {
  const scope = deps.scope ?? globalThis;
  const reportError = reportingThatNeverThrows(deps.reportError);
  // By database, so a connection of an earlier, failed check is never taken for the current one.
  const migratedStarts = new WeakMap<SyncDatabase, MigratedStart>();
  // The copy `setUp` took, until the restore passed or was undone. Only in memory: after a crash
  // nobody knows it any more, and it stays.
  let ownCopy: { readonly path: string; readonly layout: DatabaseLayout } | null = null;
  return {
    setUp: (database) => {
      const layout = databaseLayout(deps.files.documentDirectory);
      if (prepareSnapshotsFolder(deps.files, layout) !== 'ready') {
        throw new SnapshotsFolderUnexpectedError();
      }
      let copyPath: string | null = null;
      try {
        const migrated = setUpAndMigrate(database, deps, layout);
        copyPath = migrated.snapshotPath;
        migratedStarts.set(database, migrated);
      } catch (error) {
        copyPath = keptCopyPath(error);
        throw error;
      } finally {
        ownCopy = copyPath === null ? null : { path: copyPath, layout };
      }
    },
    deleteCopyAfterUndo: () => {
      const copy = ownCopy;
      ownCopy = null;
      if (copy !== null) removeUndoneSnapshot(deps.files, copy.layout, copy.path, reportError);
    },
    handOver: (connection) => {
      ownCopy = null;
      const held = heldDatabase(scope);
      if (held !== undefined && !isReplaceable(held)) {
        return refuseConnection(held, connection, reportError);
      }
      const migrated = migratedStarts.get(connection.database);
      if (migrated === undefined) {
        const started = notSetUpStart(connection);
        replaceHeldDatabase(started, scope);
        reportError(new RestoredDatabaseNotSetUpError());
        return heldResult(started);
      }
      const started = finishStart({ connection, migrated }, deps);
      replaceHeldDatabase(started, scope);
      return heldResult(started);
    },
  };
}

/** The copy a failed migration kept, as home-core's runner names it, or null. */
function keptCopyPath(error: unknown): string | null {
  if (!(error instanceof DatabaseError) || error.detail.code !== 'migration-failed') return null;
  return error.detail.snapshotPath ?? null;
}

/** What `startDatabaseAfterRestore` needs. */
export interface StartDatabaseAfterRestoreDeps {
  /** Runs the normal database start (`startDatabase` with its platform dependencies). */
  readonly start: () => StartedDatabase;
  /** Receives an error of `start`, for logs in development builds only. */
  readonly reportError: ReportError;
  /** Where the slot lives; `globalThis` in the app. */
  readonly scope?: SlotScope;
}

/**
 * Runs the normal database start once, after a restore that left no connection open, and holds its
 * result. A failure is a normal failure of safe mode, also if `start` throws. Until `start`
 * returned, the slot keeps what it held. Never throws.
 *
 * If the slot already holds a connection or requires a restart, nothing is started.
 */
export function startDatabaseAfterRestore(
  deps: StartDatabaseAfterRestoreDeps,
): StartAfterRestoreResult {
  const scope = deps.scope ?? globalThis;
  const held = heldDatabase(scope);
  if (held !== undefined && !isReplaceable(held)) {
    return { outcome: 'refused', started: held, strayConnection: requiresRestart(held) };
  }
  const reportError = reportingThatNeverThrows(deps.reportError);
  return heldResult(startAndHold({ start: deps.start, reportError }, scope));
}

/**
 * True for a failed start that names no connection and requires no restart. With `restartRequired`
 * a connection may be open that nobody can name, so the slot must go on locking `home.db`.
 * The repair asks this too, before it touches anything (`run-restore-recovery.ts`).
 */
export function isReplaceable({ status, connection }: StartedDatabase): boolean {
  return status.kind === 'failed' && !status.restartRequired && connection === null;
}

/** True for a failed start that only a full restart of the app helps. */
export function requiresRestart({ status }: StartedDatabase): boolean {
  return status.kind === 'failed' && status.restartRequired;
}

/**
 * True for a failed start that requires a restart and names a connection: closing it failed, so it may
 * still be open. Without a connection it was closed. The leftover cleanup asks this too
 * (`LeftoverCleanupOptions.connectionMayBeOpen`).
 */
export function namesStrayConnection(started: StartedDatabase): boolean {
  return requiresRestart(started) && started.connection !== null;
}

/** The result for a start just stored. Its connection is stray only if closing it failed. */
function heldResult(started: StartedDatabase): StartAfterRestoreResult {
  return { outcome: 'held', started, strayConnection: namesStrayConnection(started) };
}

/** Closes `connection`, unless it is the one the slot holds, and leaves the slot as it is. */
function refuseConnection(
  held: StartedDatabase,
  connection: OpenedDatabase,
  reportError: ReportError,
): StartAfterRestoreResult {
  const isHeldOne = held.connection?.database === connection.database;
  const close = isHeldOne ? CLOSED : tryClose(connection);
  if (!close.closed) reportError(close.error);
  return {
    outcome: 'refused',
    started: held,
    strayConnection: !close.closed || requiresRestart(held),
  };
}

/** A failed start that names `connection`, so safe mode can close it and start again. */
function notSetUpStart(connection: OpenedDatabase): StartedDatabase {
  return {
    status: {
      kind: 'failed',
      reason: 'unexpected',
      restartRequired: false,
      storageFull: false,
      bytesNeeded: null,
    },
    connection,
    dataFolder: 'ready',
  };
}

/**
 * A file sits where `snapshots/` belongs, so no copy could be taken before migrating. Nothing was
 * replaced; the normal start refuses this state as well. `message` holds no path.
 */
export class SnapshotsFolderUnexpectedError extends Error {
  override readonly name = 'SnapshotsFolderUnexpectedError';
  readonly code = 'snapshotsFolderUnexpected';

  constructor() {
    super('a file sits where the folder of the copies before migrating belongs');
  }
}

/**
 * The handed-over connection was not migrated by `setUp` of the same object. A programming error;
 * reported as `unexpected`, and nothing was written on the connection.
 */
export class RestoredDatabaseNotSetUpError extends Error {
  override readonly name = 'RestoredDatabaseNotSetUpError';
  readonly code = 'restoredDatabaseNotSetUp';

  constructor() {
    super('the handed-over connection was not set up here');
  }
}
