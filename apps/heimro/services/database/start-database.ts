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
import { pruneSnapshots } from './snapshot-retention';

/** The Drizzle database home-core works on (its `SyncDatabase`, which it does not export). */
export type SyncDatabase = Parameters<typeof setUpConnection>[0];

/** An open connection to `data/home.db`. */
export interface OpenedDatabase {
  /** The Drizzle database over the connection. */
  readonly database: SyncDatabase;
  /** Closes the native connection; throws if that fails. */
  close(): void;
}

/** Why the start failed. Never raw error text: the app maps it to an i18n message. */
export type StartFailureReason =
  | DatabaseErrorCode
  /**
   * The document directory is in a state the start must not touch (ADR-0012, section 5): a
   * restore marker, a leftover of a swap, or a `data/` without its database. Nothing was opened,
   * renamed, deleted or created; the start-up recovery (#59) takes over these states.
   */
  | 'data-folder-unexpected'
  /**
   * An interrupted restore could not be finished (ADR-0046). Never a result of `startDatabase`:
   * `hold-restore-recovery-failed.ts` puts it into the slot, and neither the start nor the retry
   * of safe mode opens `data/home.db` while it is there.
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
       * (`hold-restore-recovery-failed.ts`).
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
   * What this start's data-folder check (`prepareDataFolder`) returned, or null if the start
   * ended before the check returned. The start cleanup runs the leftover cleanup only after
   * `ready` (ADR-0025 §1); every other state belongs to start-up recovery. Always `unexpected`
   * with `restore-recovery-failed`.
   */
  readonly dataFolder: DataFolderCheck | null;
}

/** What `startDatabase` needs from the platform. */
export interface StartDatabaseDeps {
  /** Opens (or creates) `home.db` in the plain absolute `directory`. */
  readonly open: (directory: string) => OpenedDatabase;
  readonly files: DatabaseFiles;
  /** The clock (copy name, `applied_at`) and the UUID v7 generator (device ID). */
  readonly syncDeps: SyncDeps;
  /**
   * Receives every error the start turns into a failed status, and every failed deletion of an
   * old copy (`SnapshotRemovalFailedError`, which leaves the status `ready`), for logs in
   * development builds only: a driver message can name stored values (ADR-0012, section 11).
   * Called last, and an error it throws is dropped (`reportingThatNeverThrows`).
   */
  readonly reportError: ReportError;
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
 *    never thrown, and the status stays `ready`.
 *
 * After a failed ROLLBACK it closes the connection, so nothing writes on it again.
 *
 * Every error goes to `reportError` last, after the connection is closed or kept and the status
 * is set, and an error `reportError` throws is dropped: a failing logger must never leave a
 * connection open on `home.db` that the result does not hand back (ADR-0012, amendment 1), and
 * never turn a ready start into a failed one.
 */
export function startDatabase(deps: StartDatabaseDeps): StartedDatabase {
  const reportError = reportingThatNeverThrows(deps.reportError);
  let connection: OpenedDatabase | null = null;
  let dataFolder: DataFolderCheck | null = null;
  try {
    const layout = databaseLayout(supportedDocumentDirectory(deps.files.documentDirectory));
    dataFolder = prepareDataFolder(deps.files, layout);
    if (dataFolder !== 'ready' || prepareSnapshotsFolder(deps.files, layout) !== 'ready') {
      return { status: failed('data-folder-unexpected'), connection: null, dataFolder };
    }
    connection = deps.open(layout.dataDirectory);
    const status = migrate(connection.database, { ...deps, reportError }, layout);
    return { status, connection, dataFolder };
  } catch (error) {
    return failedStart({ error, connection, dataFolder, reportError });
  }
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

/** Steps 4 to 6; throws what home-core throws. */
function migrate(
  database: SyncDatabase,
  deps: StartDatabaseDeps,
  layout: DatabaseLayout,
): DatabaseStatus {
  const { clock, newId } = deps.syncDeps;
  setUpConnection(database);
  const run = runMigrations(database, {
    clock,
    copyBeforeMigrating: {
      kind: 'vacuum-into',
      pathFor: (range) => snapshotPath(layout.snapshotsDirectory, range, clock.now().getTime()),
      files: deps.files,
    },
  });
  // Null only without any bundled migration or with a `targetVersion`; neither applies here.
  if (run.database === null) throw new NoMigratedDatabaseError();
  const deviceId = ensureDeviceId(run.database, newId);
  // Only after the whole start succeeded, and only for a copy of the live database just taken.
  if (run.snapshotPath !== null) {
    pruneSnapshots(deps.files, layout.snapshotsDirectory, run.snapshotPath, deps.reportError);
  }
  return { kind: 'ready', database: run.database, deviceId, snapshotPath: run.snapshotPath };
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
