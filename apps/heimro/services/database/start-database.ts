/**
 * The database start of ADR-0011 (points 4–9, as amended by ADR-0012): check the data folder,
 * open `data/home.db`, set up the connection, migrate after a copy, ensure the device ID, then
 * delete old copies (ADR-0012, amendment 3). Pure over injected dependencies, so Jest runs it with
 * fakes; `live-database.ts` wires the real ones.
 */
import {
  DatabaseError,
  ensureDeviceId,
  runMigrations,
  setUpConnection,
  type DatabaseErrorCode,
  type DatabaseErrorDetail,
  type DeviceId,
  type MigratedDatabase,
  type SyncDeps,
} from '@nordbrise/home-core';

import { reportingThatNeverThrows, type ReportError } from '../report-safely';
import { tryClose } from './close-connection';
import {
  prepareDataFolder,
  prepareSnapshotsFolder,
  type DataFolderCheck,
  type DatabaseFiles,
} from './data-folder';
import {
  databaseLayout,
  holdsCharacterExpoSqliteMisreads,
  snapshotPath,
  type DatabaseLayout,
} from './paths';
import {
  areSnapshotsKept,
  endSnapshotKeeping,
  type SnapshotKeepingScope,
} from './snapshot-keeping';
import { pruneSnapshots } from './snapshot-retention';

/** The Drizzle database home-core works on (its `SyncDatabase`, which it does not export). */
export type SyncDatabase = Parameters<typeof setUpConnection>[0];

/** An open connection to `data/home.db`. */
export interface OpenedDatabase {
  /** The Drizzle database over the connection. */
  readonly database: SyncDatabase;
  /**
   * Closes the native connection and confirms it (`closeConfirmed`); throws if it could not be
   * shown closed. R10 of a restore relies on that (`close-before-swap.ts`).
   */
  close(): void;
}

/** Why the start failed. Never raw error text: the app maps it to an i18n message. */
export type StartFailureReason =
  | DatabaseErrorCode
  /**
   * The document directory is in a state the start must not touch (ADR-0012, section 5): a
   * restore marker, a leftover of a swap, a `data/` without its database, an empty `home.db` or an
   * empty `data/` next to earlier data (ADR-0053), or `snapshots/` without `data/` (ADR-0049). Nothing
   * was opened, renamed, deleted or created. The start-up recovery (#59) takes over an interrupted
   * restore; Home and the backup screen offer to share what is left (ADR-0051).
   */
  | 'data-folder-unexpected'
  /**
   * An interrupted restore could not be finished (ADR-0046), or a running one is swapping `data/`.
   * Never a result of `startDatabase`: `hold-restore-recovery-failed.ts` and
   * `close-before-swap.ts` put it into the slot, and neither the start nor the retry of safe mode
   * opens `data/home.db` while it is there.
   */
  | 'restore-recovery-failed'
  /** Any other error, e.g. a wiring or file system error. */
  | 'unexpected';

/** The result of the database start. */
export type DatabaseStatus =
  | {
      readonly kind: 'ready';
      /** Fully migrated; the only database repositories accept (ADR-0011, point 7). */
      readonly database: MigratedDatabase;
      readonly deviceId: DeviceId;
      /**
       * The copy taken before migrating, which the retention kept as the newest; null if nothing
       * was pending or the first migration needed no copy.
       */
      readonly snapshotPath: string | null;
    }
  | {
      readonly kind: 'failed';
      readonly reason: StartFailureReason;
      /**
       * True if a ROLLBACK failed, so the connection may still be inside a transaction: the start
       * closed it, and only a full restart of the app helps (`SnapshotKeptReason` in home-core).
       * The retry of safe mode sets it too when it could not close the held connection
       * (`retry-database-start.ts`), and `restore-recovery-failed` when one may still be open
       * (`hold-restore-recovery-failed.ts`, `close-before-swap.ts`).
       */
      readonly restartRequired: boolean;
      /** True if SQLite ran out of storage (`storage-full`): freeing storage and retrying helps. */
      readonly storageFull: boolean;
      /**
       * With `storageFull`: the free storage a retry needs, as home-core estimates it
       * (`StorageFailure.bytesNeeded`: the total to have free, not the shortfall). Null without
       * `storageFull`, and when the error carries no positive number, e.g. a `write-failed`.
       */
      readonly bytesNeeded: number | null;
    };

/** The start's status plus the connection it holds open, if any. */
export interface StartedDatabase {
  readonly status: DatabaseStatus;
  /**
   * Null when opening failed or the connection was closed after a failed ROLLBACK. With
   * `restartRequired`, a connection named here may still be open, and nothing uses it any more.
   */
  readonly connection: OpenedDatabase | null;
  /**
   * What this start's data-folder check returned: `ready` only if `data/` (`prepareDataFolder`) and
   * `snapshots/` (`prepareSnapshotsFolder`) both passed. Null if a check threw or none ran. The start cleanup runs the leftover cleanup only after
   * `ready` (ADR-0025 §1); every other state belongs to start-up recovery. Always `unexpected`
   * with `restore-recovery-failed`.
   */
  readonly dataFolder: DataFolderCheck | null;
  /**
   * The restore markers, and `data.previous`, which counts as one, that this start was allowed to open
   * next to (`StartDatabaseDeps.toleratedMarkers`); missing if there are none. They count only while the
   * slot holds this start: what replaces it tolerates nothing. While they are here, no restore starts
   * (`data-operation.ts`), so no entry with the same name can be a newer one.
   */
  readonly toleratedMarkers?: readonly string[];
}

/** What `startDatabase` needs from the platform. */
export interface StartDatabaseDeps {
  /** Opens (or creates) `home.db` in the plain absolute `directory`. */
  readonly open: (directory: string) => OpenedDatabase;
  readonly files: DatabaseFiles;
  /** The clock (copy name, `applied_at`) and the UUID v7 generator (device ID). */
  readonly syncDeps: SyncDeps;
  /**
   * The restore markers that the start repair, right before this start, could not delete, and
   * `data.previous` if it could not set that folder aside, all found in no one's way
   * (`RestoreRecoveryOutcome.markersLeft`). Missing for every other start.
   */
  readonly toleratedMarkers?: readonly string[];
  /**
   * Receives every error the start turns into a failed status, and every failed deletion of an
   * old copy (`SnapshotRemovalFailedError`, which leaves the status `ready`), for logs in
   * development builds only: a driver message can name stored values (ADR-0012, section 11).
   * Called last, and an error it throws is dropped (`reportingThatNeverThrows`).
   */
  readonly reportError: ReportError;
  /** Where `snapshot-keeping.ts` keeps its slot; `globalThis` in the app. */
  readonly scope?: SnapshotKeepingScope;
}

/**
 * Starts the database. Never throws: every error becomes a `failed` status. Never falls back to
 * an empty database when `home.db` exists but fails to open, set up or migrate.
 *
 * 1. Reject a document path with `%`, `#` or `?` (`unexpected`). Check the data folder
 *    (`prepareDataFolder`); create `data/` only on a first start.
 * 2. Create `snapshots/` if missing.
 * 3. Open `data/home.db`.
 * 4. `setUpConnection`, then `runMigrations` with a `VACUUM INTO` copy into `snapshots/`.
 * 5. `ensureDeviceId` on the migrated database.
 * 6. Only if step 4 took a copy: delete old copies (`pruneSnapshots`). Its errors are reported,
 *    never thrown, and the status stays `ready`. None is deleted at the first `ready` after a
 *    restore without existing data (`snapshot-keeping.ts`).
 *
 * After a failed ROLLBACK it closes the connection, so nothing writes on it again.
 *
 * Every error goes to `reportError` last, after the connection is closed or kept and the status
 * is set, and an error `reportError` throws is dropped: a failing logger must never leave a
 * connection open on `home.db` that the result does not hand back (ADR-0012, amendment 1), and
 * never turn a ready start into a failed one.
 */
export function startDatabase(deps: StartDatabaseDeps): StartedDatabase {
  const { toleratedMarkers = [] } = deps;
  const started = openAndMigrate(deps, toleratedMarkers);
  // Only next to a data folder that passed its check: nothing else may go on with a marker.
  if (toleratedMarkers.length === 0 || started.dataFolder !== 'ready') return started;
  return { ...started, toleratedMarkers };
}

/** The steps of `startDatabase`. */
function openAndMigrate(
  deps: StartDatabaseDeps,
  toleratedMarkers: readonly string[],
): StartedDatabase {
  const reportError = reportingThatNeverThrows(deps.reportError);
  let connection: OpenedDatabase | null = null;
  let dataFolder: DataFolderCheck | null = null;
  try {
    const layout = databaseLayout(supportedDocumentDirectory(deps.files.documentDirectory));
    const dataCheck = prepareDataFolder(deps.files, layout, toleratedMarkers);
    // Set only once both checks returned: `ready` lets the start cleanup delete old backups.
    dataFolder = dataCheck === 'ready' ? prepareSnapshotsFolder(deps.files, layout) : dataCheck;
    if (dataFolder !== 'ready') {
      return { status: failed('data-folder-unexpected'), connection: null, dataFolder };
    }
    connection = deps.open(layout.dataDirectory);
    const migrated = setUpAndMigrate(connection.database, deps, layout);
    return finishStart({ connection, migrated }, deps);
  } catch (error) {
    return failedStart({ error, connection, dataFolder, reportError });
  }
}

/** A connection after step 4: set up and fully migrated, but not yet `ready`. */
export interface MigratedStart {
  readonly database: MigratedDatabase;
  /** The copy taken before migrating, or null (`DatabaseStatus`). */
  readonly snapshotPath: string | null;
  /** The folders the start works in; the retention needs `snapshots/`. */
  readonly layout: DatabaseLayout;
}

/**
 * Step 4 of `startDatabase` on an open connection; `snapshots/` exists. Shared with the check of
 * restored data (`start-after-restore.ts`), so it deletes no old copy: the restore can still fail.
 * Closes nothing.
 *
 * @throws whatever `setUpConnection` and `runMigrations` throw.
 */
export function setUpAndMigrate(
  database: SyncDatabase,
  { files, syncDeps: { clock } }: Pick<StartDatabaseDeps, 'files' | 'syncDeps'>,
  layout: DatabaseLayout,
): MigratedStart {
  setUpConnection(database);
  const run = runMigrations(database, {
    clock,
    copyBeforeMigrating: {
      kind: 'vacuum-into',
      pathFor: (range) => snapshotPath(layout.snapshotsDirectory, range, clock.now().getTime()),
      files,
    },
  });
  // Null only without any bundled migration or with a `targetVersion`; neither applies here.
  if (run.database === null) throw new NoMigratedDatabaseError();
  return { database: run.database, snapshotPath: run.snapshotPath, layout };
}

/** What `finishStart` works on. */
export interface FinishStartInput {
  readonly connection: OpenedDatabase;
  /** What `setUpAndMigrate` returned for `connection`. */
  readonly migrated: MigratedStart;
}

/**
 * Steps 5 and 6 of `startDatabase` on a migrated connection whose data folder is `ready`. Shared
 * with the handover after a restore (`start-after-restore.ts`). Never throws: an error ends as a
 * failed start, which closes the connection only after a failed ROLLBACK.
 */
export function finishStart(
  { connection, migrated }: FinishStartInput,
  deps: Pick<StartDatabaseDeps, 'files' | 'syncDeps' | 'reportError' | 'scope'>,
): StartedDatabase {
  const reportError = reportingThatNeverThrows(deps.reportError);
  const { database, snapshotPath: copyPath, layout } = migrated;
  let deviceId: DeviceId;
  try {
    deviceId = ensureDeviceId(database, deps.syncDeps.newId);
  } catch (error) {
    return failedStart({ error, connection, dataFolder: 'ready', reportError });
  }
  const scope = deps.scope ?? globalThis;
  // Only after the whole start succeeded, and only for a copy of the live database just taken. Not at
  // the first `ready` after a restore without existing data (ADR-0057 §5).
  if (copyPath !== null && !areSnapshotsKept(scope)) {
    pruneSnapshots(deps.files, layout.snapshotsDirectory, copyPath, reportError);
  }
  endSnapshotKeeping(scope);
  return {
    status: { kind: 'ready', database, deviceId, snapshotPath: copyPath },
    connection,
    dataFolder: 'ready',
  };
}

/** What `failedStart` needs: the caught error and what the start held when it was thrown. */
interface FailedStartInput {
  readonly error: unknown;
  readonly connection: OpenedDatabase | null;
  readonly dataFolder: DataFolderCheck | null;
  /** Never throws (`reportingThatNeverThrows`). */
  readonly reportError: ReportError;
}

/**
 * The result of a start that threw. After a failed ROLLBACK it closes the connection first; only
 * then does it report the error, and after it a failed close.
 */
function failedStart(input: FailedStartInput): StartedDatabase {
  const { error, connection, dataFolder, reportError } = input;
  const status = failedStatus(error);
  if (connection === null || !status.restartRequired) {
    reportError(error);
    return { status, connection, dataFolder };
  }
  const close = tryClose(connection);
  reportError(error);
  if (close.closed) return { status, connection: null, dataFolder };
  reportError(close.error);
  return { status, connection, dataFolder };
}

/**
 * `documentDirectory`, or throws if it holds a character expo-sqlite could misread, so `home.db`
 * never opens somewhere other than `data/`.
 */
function supportedDocumentDirectory(documentDirectory: string): string {
  if (holdsCharacterExpoSqliteMisreads(documentDirectory)) {
    throw new UnsupportedDocumentPathError();
  }
  return documentDirectory;
}

type FailedStatus = Extract<DatabaseStatus, { readonly kind: 'failed' }>;

function failed(reason: StartFailureReason): FailedStatus {
  return { kind: 'failed', reason, restartRequired: false, storageFull: false, bytesNeeded: null };
}

function failedStatus(error: unknown): FailedStatus {
  if (!(error instanceof DatabaseError)) return failed('unexpected');
  const { detail } = error;
  const storageFull = 'reason' in detail && detail.reason === 'storage-full';
  return {
    kind: 'failed',
    reason: detail.code,
    restartRequired: requiresRestart(error),
    storageFull,
    bytesNeeded: storageFull ? knownBytesNeeded(detail) : null,
  };
}

/**
 * The `bytesNeeded` of `detail`, or null if it carries none or not a positive finite number: a
 * new, empty database estimates 0, which would read "mindestens 0 MB".
 */
function knownBytesNeeded(detail: DatabaseErrorDetail): number | null {
  if (!('bytesNeeded' in detail)) return null;
  const { bytesNeeded } = detail;
  return Number.isFinite(bytesNeeded) && bytesNeeded > 0 ? bytesNeeded : null;
}

/**
 * True if a ROLLBACK failed: `rollback-failed` (a write transaction), or `migration-failed` with a
 * `cleanupError` that is not the removal of the copy. That covers `snapshotKept` `rollback-failed`,
 * `commit-uncertain` with a `cleanupError`, and a failed ROLLBACK of a run that took no copy (the
 * first migration of a new database), which carries no `snapshotKept` at all.
 */
function requiresRestart(error: DatabaseError): boolean {
  const { detail } = error;
  if (detail.code === 'rollback-failed') return true;
  if (detail.code !== 'migration-failed') return false;
  return 'cleanupError' in error && detail.snapshotKept !== 'remove-failed';
}

/**
 * The document path holds `%`, `#` or `?`. Reported as `unexpected` before anything is opened or
 * created; `message` holds no path.
 */
export class UnsupportedDocumentPathError extends Error {
  override readonly name = 'UnsupportedDocumentPathError';
  readonly code = 'unsupportedDocumentPath';

  constructor() {
    super('the document path holds a character expo-sqlite could misread');
  }
}

/** `runMigrations` returned no migrated database. A wiring error; reported as `unexpected`. */
export class NoMigratedDatabaseError extends Error {
  override readonly name = 'NoMigratedDatabaseError';
  readonly code = 'noMigratedDatabase';

  constructor() {
    super('runMigrations returned no migrated database');
  }
}
