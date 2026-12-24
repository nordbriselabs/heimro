/**
 * The backup snapshot (ADR-0012 B2–B4, ADR-0013 §5): the working copy of the live database,
 * checked, with the stored files it references. B5–B9 (space check, hashing, the archive) build on
 * it in the app.
 */
import { DatabaseError } from '../database/errors';
import type { SyncDatabase } from '../database/types';
import type { Clock } from '../sync';
import type { OpenScratchDatabase } from './checks/reference-schema';
import {
  checkWorkingCopy,
  type CheckCopy,
  type CheckedWorkingCopy,
  type OpenCheckCopy,
  type SnapshotChecks,
} from './check-copy';
import {
  causeAndCleanupOf,
  isSnapshotError,
  snapshotFailed,
  mapSnapshotFailure,
  type FailureSite,
} from './snapshot-failure';
import {
  collectSnapshotFiles,
  InvalidPortResultError,
  STORAGE_RESERVE_BYTES,
  writeWorkingCopy,
  type BackupSnapshotFile,
  type BackupSnapshotFiles,
  type WorkingCopy,
} from './working-copy';

/** What `createBackupSnapshot` needs besides the live database. */
export interface CreateBackupSnapshotOptions {
  /**
   * The working copy's plain absolute path (`<document>/backup-work/database.sqlite`), in a
   * folder that exists, never inside `data/`.
   */
  readonly snapshotPath: string;
  /** Read once, right before `VACUUM INTO`, for `createdAt`. */
  readonly clock: Clock;
  readonly files: BackupSnapshotFiles;
  /** Opens the working copy for B3 (ADR-0012 R4 (a)). */
  readonly openCheckCopy: OpenCheckCopy;
  /** Opens the scratch database for the reference schema (ADR-0012 R4 (c)). */
  readonly openScratchDatabase: OpenScratchDatabase;
}

/**
 * A checked backup snapshot, deeply frozen. Structurally a `ManifestCapsSnapshot`, so the app
 * passes it to `checkBackupManifestCaps` as it is.
 */
export interface BackupSnapshot {
  /** The working copy, closed, as given in `snapshotPath`. */
  readonly databasePath: string;
  /** ms UTC, read right before `VACUUM INTO`: the manifest's `created_at`. */
  readonly createdAt: number;
  /** The highest version in the copy's `schema_migration`: the manifest's `schema_version`. */
  readonly schemaVersion: number;
  /** `full` at the app's schema version, `reduced` in safe mode (older or newer schema). */
  readonly checks: SnapshotChecks;
  /** The referenced files that are present, with their sizes, sorted by path, each once. */
  readonly files: readonly BackupSnapshotFile[];
  /** The referenced stored paths without a file (`missing_files`), sorted, each once. */
  readonly missingFiles: readonly string[];
  /**
   * Whether the live database keeps through a power loss what this snapshot holds: B3 asked the drive to
   * flush after B2 read the live database, and later checkpoints of its connection do the same. If
   * false, the snapshot itself is complete, but no earlier backup may go, and no later one may replace
   * this one (ADR-0054, addenda of #425 and #438).
   *
   * True is no proof: SQLite does not report a refused `F_FULLFSYNC`.
   */
  readonly liveDataSynced: boolean;
}

/**
 * Facade: B2 → B3 → B4 of a backup (ADR-0012 §3). Writes the working copy of `live`
 * (`writeWorkingCopy`), opens it with `openCheckCopy` and checks it (`checkWorkingCopy`), awaits
 * the copy's `close()` on every path, and only then collects the referenced files
 * (`collectSnapshotFiles`), so the copy is complete on its own before anything hashes it. `live`
 * is only read. The caller holds the data lock (B1) and deletes `backup-work/` after any failure
 * (B9); a `timed-out` open leaves no connection behind (`OpenedCheckCopy`).
 *
 * Closing the copy: if the checks failed and the close fails too, the checks' error is rejected
 * with the close's error as `cleanupError`. If only the close fails, it is `snapshot-failed` with
 * `not-closed` (or `storage-full` for `SQLITE_FULL`), the close's error as `cause`.
 *
 * @throws {DatabaseError} only `snapshot-failed` with its step (`B2`, `B3` or `B4`) or
 *   `snapshot-damaged` (ADR-0013 §5). Any other error, an internal one or a `TypeError` from a
 *   port included, becomes `snapshot-failed` with `error`, its step and the error as hidden
 *   `cause`.
 */
export async function createBackupSnapshot(
  live: SyncDatabase,
  options: CreateBackupSnapshotOptions,
): Promise<BackupSnapshot> {
  let site: FailureSite = { step: 'B2', bytesNeeded: STORAGE_RESERVE_BYTES };
  try {
    const workingCopy = writeWorkingCopy(live, {
      path: options.snapshotPath,
      clock: options.clock,
      files: options.files,
    });
    site = { step: 'B3', bytesNeeded: workingCopy.bytesNeeded };
    const checked = await openAndCheck(live, workingCopy, options);
    site = { step: 'B4', bytesNeeded: workingCopy.bytesNeeded };
    const collected = collectSnapshotFiles(workingCopy, checked.referencedPaths, options.files);
    return Object.freeze({
      databasePath: workingCopy.path,
      createdAt: workingCopy.createdAt,
      schemaVersion: checked.schemaVersion,
      checks: checked.checks,
      files: collected.files,
      missingFiles: collected.missingFiles,
      liveDataSynced: checked.liveDataSynced,
    });
  } catch (error) {
    throw isSnapshotError(error) ? error : mapSnapshotFailure(error, site);
  }
}

/** B3: opens the copy, checks it and closes it, whatever the checks did. */
async function openAndCheck(
  live: SyncDatabase,
  workingCopy: WorkingCopy,
  options: CreateBackupSnapshotOptions,
): Promise<CheckedWorkingCopy> {
  const site: FailureSite = { step: 'B3', bytesNeeded: workingCopy.bytesNeeded };
  const copy = await openCopy(workingCopy.path, options.openCheckCopy, site);
  let checked: CheckedWorkingCopy;
  try {
    checked = checkWorkingCopy(copy, {
      openScratchDatabase: options.openScratchDatabase,
      bytesNeeded: workingCopy.bytesNeeded,
      live,
    });
  } catch (error) {
    // `checkWorkingCopy` maps every failure itself, so the mapping here is unreachable today; it
    // stays as the defence of ADR-0013 §5, so a check added without its mapping is still `error`.
    const checkError = isSnapshotError(error) ? error : mapSnapshotFailure(error, site);
    throw await closeAfterFailure(copy, checkError);
  }
  const closeError = await closeCopy(copy);
  if (closeError !== null) throw notClosed(closeError, site);
  return checked;
}

/**
 * Opens the copy. A rejection is never damage (ADR-0013 §2), and `timed-out` is
 * `snapshot-failed` with `timeout`, with no check run.
 *
 * @throws {DatabaseError} `snapshot-failed` with the site's step (`B3`).
 */
async function openCopy(path: string, open: OpenCheckCopy, site: FailureSite): Promise<CheckCopy> {
  let opened: unknown;
  try {
    opened = await open(path);
  } catch (error) {
    throw mapSnapshotFailure(error, site);
  }
  return copyOf(opened, site);
}

/**
 * The copy of `opened`, what the port resolved with (an `OpenedCheckCopy`, checked at runtime,
 * since the adapter is the app's code); `timed-out` is `timeout`. Any other shape breaks the
 * port's contract (`InvalidPortResultError`), which is `error`. An `opened` copy of the wrong
 * shape is closed first if it has a `close` to call, so no connection stays open (ADR-0012 R9);
 * a failing close joins the error as `cleanupError`.
 */
async function copyOf(opened: unknown, site: FailureSite): Promise<CheckCopy> {
  if (isObject(opened) && opened['status'] === 'timed-out') {
    throw snapshotFailed(site.step, { reason: 'timeout' });
  }
  const copy = isObject(opened) && opened['status'] === 'opened' ? opened['copy'] : undefined;
  if (isCheckCopy(copy)) return copy;
  const portError = mapSnapshotFailure(new InvalidPortResultError('openCheckCopy'), site);
  throw isClosable(copy) ? await closeAfterFailure(copy, portError) : portError;
}

/** Anything with a `close` the adapter may have left open. */
interface Closable {
  close(): unknown;
}

const isClosable = (value: unknown): value is Closable =>
  isObject(value) && typeof value['close'] === 'function';

const isCheckCopy = (value: unknown): value is CheckCopy =>
  isObject(value) &&
  value['header'] instanceof Uint8Array &&
  isObject(value['db']) &&
  typeof value['close'] === 'function';

/** The error of `copy.close()`, thrown or rejected, or null once it settled without one. */
async function closeCopy(copy: Closable): Promise<unknown> {
  try {
    await copy.close();
    return null;
  } catch (error) {
    // `null` itself as a rejection still says the close failed.
    return error ?? new Error('closing the check copy rejected without a reason');
  }
}

/** Closes `copy` after `checkError`; a failing close joins it as `cleanupError`. */
async function closeAfterFailure(
  copy: Closable,
  checkError: DatabaseError,
): Promise<DatabaseError> {
  const closeError = await closeCopy(copy);
  if (closeError === null) return checkError;
  return new DatabaseError(checkError.detail, {
    ...causeAndCleanupOf(checkError),
    cleanupError: closeError,
  });
}

/** Only the close failed: `storage-full` for `SQLITE_FULL` (ADR-0013 §2), else `not-closed`. */
function notClosed(closeError: unknown, site: FailureSite): DatabaseError {
  const mapped = mapSnapshotFailure(closeError, site);
  const isStorageFull =
    mapped.detail.code === 'snapshot-failed' && mapped.detail.reason === 'storage-full';
  return isStorageFull
    ? mapped
    : snapshotFailed(site.step, { reason: 'not-closed' }, { cause: closeError });
}

const isObject = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null;
