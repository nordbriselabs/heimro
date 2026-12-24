/**
 * R4 → R7 of a restore (ADR-0012 §4, as amended by ADR-0014): the whole check of a backup's staged
 * copy, `restore-staging/home.db`, before anything touches the live data (#157, part 57-C of #57).
 * R1–R3 (manifest, staging, hashes) run before it in the app; R8 (the safety backup) after it.
 *
 * Every failure is a `BackupError` whose detail is a `BackupErrorDetail` (ADR-0014 §6): no
 * `DatabaseError`, internal error class or `TypeError` leaves it unmapped. The original error is
 * the hidden `cause`; SQLite's messages quote the file, so it is logged in dev builds only and
 * never shown or put into support data (ADR-0012 §11). The live database is only read: which file
 * it is on (R4) and its `device_local` rows (R7).
 */
import { switchToMemoryJournal, switchToWriteAheadLog } from '../database/connection';
import type { SyncDatabase } from '../database/types';
import type { Clock } from '../sync';
import { requireSeparateConnection, type CheckCopy, type OpenCheckCopy } from './check-copy';
import { checkRestoreHeader, SQLITE_HEADER_BYTES } from './checks/header';
import type { OpenScratchDatabase } from './checks/reference-schema';
import { carryOverDeviceLocal } from './device-local-carry-over';
import { BackupError, type RestoreCheckStep } from './errors';
import type { BackupManifest } from './manifest-types';
import {
  fileFailure,
  restoreCheckFailed,
  toolingFailure,
  type RestoreFailureSite,
} from './restore-failure';
import { reportsStorageFull } from './snapshot-failure';
import {
  backupCorrupted,
  checkStagedCopy,
  isBundledVersion,
  UNBUNDLED_VERSION,
  type StagedCopyStepRunner,
} from './staged-copy';
import { migrateAndCheckStagedCopy } from './staged-rows';
import { InvalidPortResultError } from './working-copy';

/**
 * Adapter port: reads up to the first 100 bytes (`SQLITE_HEADER_BYTES`) of the staged file at
 * `path` while no connection has it open, fewer if the file is shorter (ADR-0014 §5). It reads
 * that file and nothing else: bytes of another file would be judged as the backup's.
 */
export type ReadStagedHeader = (path: string) => Promise<Uint8Array>;

/** What `checkStagedBackup` needs. */
export interface CheckStagedBackupOptions {
  /**
   * The staged copy's plain absolute path (`<document>/restore-staging/home.db`), written by R2
   * into a new, empty folder and verified by R3, so no `-wal`, `-shm` or `-journal` file is next
   * to it.
   */
  readonly stagedPath: string;
  /** The manifest R1 checked: its `schema_version`, file entries and `missing_files`. */
  readonly manifest: Pick<BackupManifest, 'schemaVersion' | 'entries' | 'missingFiles'>;
  /**
   * The live database, only read; null when the restore runs without a live handle, because
   * opening it failed (ADR-0012 R0). Then R7 carries no rows over.
   */
  readonly live: SyncDatabase | null;
  /** Reads the staged file's header bytes before it is opened. */
  readonly readStagedHeader: ReadStagedHeader;
  /**
   * Opens the staged copy as `CheckCopy` says (ADR-0012 R4 (a)). Its `header` is not read: the
   * header rules ran on the bytes of `readStagedHeader`.
   */
  readonly openCheckCopy: OpenCheckCopy;
  /** Opens the scratch databases of the reference schemas (R4 and R6). */
  readonly openScratchDatabase: OpenScratchDatabase;
  /** Stamps `applied_at` of the history rows R5 writes. */
  readonly clock: Clock;
  /** R1's estimate for the whole restore, which every `insufficient-storage` reports. */
  readonly bytesNeeded: number;
}

/** What a staged copy that passed R4–R7 holds; deeply frozen. */
export interface CheckedStagedBackup {
  /** The versions R5 applied, in order; empty when the backup was at the latest schema. */
  readonly appliedVersions: readonly number[];
  /**
   * The staged stored paths (relative to `files/`) that no row references, sorted. The app deletes
   * them from `restore-staging/files/` (ADR-0012 R6).
   */
  readonly unreferencedPaths: readonly string[];
  /**
   * How many `device_local` rows of the live database the staged copy holds now (R7). 0 when none
   * could be carried over; the start path then creates a new `device_id`.
   */
  readonly deviceLocalRows: number;
}

/**
 * Facade, Template Method: R4 → R7 on the staged copy, in this fixed order; the first failure
 * ends it (ADR-0014 §5 for the order of R4):
 * 1. the manifest's `schema_version` is a bundled version, else `backup-corrupted` with
 *    `manifest`; no port is called;
 * 2. `readStagedHeader`, then the restore's header rules (`checkRestoreHeader`): a failure is
 *    `header`, and the open port is never called;
 * 3. `openCheckCopy`: a rejection with a result code off the list of ADR-0013 §3 is `open`, a
 *    timeout `timeout`;
 * 4. on the staged connection: it is on a file of its own, not the live database's
 *    (`requireSeparateConnection`); then R4 (`checkStagedCopy`), R5 and R6
 *    (`migrateAndCheckStagedCopy`) and R7 (`carryOverDeviceLocal`);
 * 5. the staged connection is closed on every path once it was opened. If only the close fails,
 *    it is `restore-check-failed` with `not-closed` (`insufficient-storage` for `SQLITE_FULL`);
 *    after an earlier failure, the close's error joins it as `cleanupError`.
 *
 * The mapping follows ADR-0014 §1–§3: `SQLITE_FULL` is `insufficient-storage`; a finding of a
 * check, or a result code off the list on the file, is `backup-corrupted`; a scratch database, a
 * port that does not read the file, home-core's checks of the connection and all of R7 are never
 * the file's, so they give `restore-check-failed`.
 *
 * The caller holds the data lock (R0) and deletes `restore-staging/` after a failure (R9), once
 * this has settled: a `timed-out` open leaves no connection behind (`OpenedCheckCopy`).
 *
 * @throws {BackupError} with `backup-corrupted`, `backup-migration-failed`,
 *   `insufficient-storage` or `restore-check-failed`; nothing else.
 */
export async function checkStagedBackup(
  options: CheckStagedBackupOptions,
): Promise<CheckedStagedBackup> {
  const site: RestoreFailureSite = { step: 'R4', bytesNeeded: options.bytesNeeded };
  try {
    if (!isBundledVersion(options.manifest.schemaVersion)) {
      throw new BackupError(UNBUNDLED_VERSION);
    }
    const header = await readHeader(options);
    const headerFailure = checkRestoreHeader(header);
    if (headerFailure !== null) throw new BackupError(backupCorrupted(headerFailure));
    const copy = await openCopy(options, site);
    return await checkAndClose(copy, { options, header });
  } catch (error) {
    // Each step maps its own failures; this only catches one a step left unmapped (ADR-0014 §6).
    throw error instanceof BackupError ? error : toolingFailure(error, site);
  }
}

/**
 * Step 2: the header bytes, checked to keep to the port's contract: bytes, at most
 * `SQLITE_HEADER_BYTES` of them. More bytes, or no bytes at all, are the port's error, not the
 * file's, and so is a rejection; fewer bytes are a short file, which the header rules judge.
 */
async function readHeader(options: CheckStagedBackupOptions): Promise<Uint8Array> {
  const header: unknown = await options.readStagedHeader(options.stagedPath);
  if (header instanceof Uint8Array && header.length <= SQLITE_HEADER_BYTES) return header;
  throw new InvalidPortResultError('readStagedHeader');
}

/** The parts of a `CheckCopy` the restore uses. */
type OpenedCopy = Pick<CheckCopy, 'db' | 'close'>;

/**
 * Step 3. A rejection is the file's for a result code off the list (`open`), since the port only
 * opens it, sets two pragmas and loads its schema (ADR-0014 §2); `timed-out` is `timeout`. A
 * result outside the port's contract is `restore-check-failed`, after closing what can be closed.
 */
async function openCopy(
  options: CheckStagedBackupOptions,
  site: RestoreFailureSite,
): Promise<OpenedCopy> {
  let opened: unknown;
  try {
    opened = await options.openCheckCopy(options.stagedPath);
  } catch (error) {
    throw fileFailure(error, site, 'open');
  }
  if (isObject(opened) && opened['status'] === 'timed-out') {
    throw new BackupError(Object.freeze({ code: 'backup-corrupted', reason: 'timeout' }));
  }
  const copy = isObject(opened) && opened['status'] === 'opened' ? opened['copy'] : undefined;
  if (isOpenedCopy(copy)) return copy;
  const portError = toolingFailure(new InvalidPortResultError('openCheckCopy'), site);
  throw isClosable(copy) ? await closeAfterFailure(copy, portError) : portError;
}

/** What step 4 works with besides the connection. */
interface CheckContext {
  readonly options: CheckStagedBackupOptions;
  /** The header bytes that passed the restore's rules in step 2. */
  readonly header: Uint8Array;
}

/** Step 4 on the opened copy, then step 5. */
async function checkAndClose(
  copy: OpenedCopy,
  context: CheckContext,
): Promise<CheckedStagedBackup> {
  let checked: CheckedStagedBackup;
  try {
    checked = checkOpenedCopy(copy.db, context);
  } catch (error) {
    // `checkOpenedCopy` throws only `BackupError`s; the mapping keeps a step added without one
    // from leaving unmapped, as R4, the first step on the connection.
    throw await closeAfterFailure(copy, asBackupError(error, 'R4', context.options.bytesNeeded));
  }
  const closeError = await closeCopy(copy);
  if (closeError !== null) throw notClosed(closeError, context.options.bytesNeeded);
  return checked;
}

/**
 * Step 4: R4 on the connection, then R5 and R6, then R7. Each step maps its own failures; a throw
 * one of them leaves unmapped is mapped at its step (`inStep`).
 *
 * R5 to R7 write with a rollback journal in memory, so `home.db-wal` never has content and there is
 * never a `home.db-journal`, wherever the app ends and also if the close fails. The leftover cleanup
 * relies on it (`stagingWasNeverUsed` in the app). The file is handed over in WAL mode.
 */
function checkOpenedCopy(db: SyncDatabase, context: CheckContext): CheckedStagedBackup {
  const { options, header } = context;
  const { manifest, bytesNeeded } = options;
  inStep('R4', bytesNeeded, () => requireSeparateConnection(db, options.live));
  const finding = inStep('R4', bytesNeeded, () =>
    checkStagedCopy(
      { header, db },
      {
        schemaVersion: manifest.schemaVersion,
        openScratchDatabase: options.openScratchDatabase,
        runStep: stagedCopyStepRunner({ step: 'R4', bytesNeeded }),
      },
    ),
  );
  if (finding !== null) throw new BackupError(finding);
  // From here on the copy is written to. A log left by an app that ended would look like one with
  // entries of the user (ADR-0053, addendum of #421).
  inStep('R4', bytesNeeded, () => switchToMemoryJournal(db));
  const migrated = inStep('R6', bytesNeeded, () =>
    migrateAndCheckStagedCopy(db, {
      manifest,
      openScratchDatabase: options.openScratchDatabase,
      clock: options.clock,
      bytesNeeded,
    }),
  );
  const deviceLocalRows = inStep('R7', bytesNeeded, () =>
    carryOverDeviceLocal(db, options.live, bytesNeeded),
  );
  // The last step: a write after it would go into the log.
  inStep('R7', bytesNeeded, () => switchToWriteAheadLog(db));
  return Object.freeze({ ...migrated, deviceLocalRows });
}

/**
 * The `StagedCopyStepRunner` of R4 on the staged copy (ADR-0014 §2): the reference build runs on
 * a scratch database, never the file, so its failures are `toolingFailure`; the setup and each
 * check run on the file, so a result code off the list there is `backup-corrupted` with `setup`
 * or the check as reason (`fileFailure`).
 */
function stagedCopyStepRunner(site: RestoreFailureSite): StagedCopyStepRunner {
  return (stepSite, run) => {
    try {
      return run();
    } catch (error) {
      throw stepSite === 'reference'
        ? toolingFailure(error, site)
        : fileFailure(error, site, stepSite);
    }
  };
}

/** `run()`; a throw that is no `BackupError` yet is mapped at `step` (`toolingFailure`). */
function inStep<T>(step: RestoreCheckStep, bytesNeeded: number, run: () => T): T {
  try {
    return run();
  } catch (error) {
    throw asBackupError(error, step, bytesNeeded);
  }
}

/** `error` itself if it is a `BackupError`, else mapped at `step`. */
function asBackupError(error: unknown, step: RestoreCheckStep, bytesNeeded: number): BackupError {
  return error instanceof BackupError ? error : toolingFailure(error, { step, bytesNeeded });
}

/** Anything with a `close` the adapter may have left open. */
interface Closable {
  close(): unknown;
}

const isObject = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null;

const isClosable = (value: unknown): value is Closable =>
  isObject(value) && typeof value['close'] === 'function';

const isOpenedCopy = (value: unknown): value is OpenedCopy =>
  isObject(value) && isObject(value['db']) && typeof value['close'] === 'function';

/** The error of `copy.close()`, thrown or rejected, or null once it settled without one. */
async function closeCopy(copy: Closable): Promise<unknown> {
  try {
    await copy.close();
    return null;
  } catch (error) {
    // `null` itself as a rejection still says the close failed.
    return error ?? new Error('closing the staged copy rejected without a reason');
  }
}

/** Closes `copy` after `failure`; a failing close joins it as `cleanupError`. */
async function closeAfterFailure(copy: Closable, failure: BackupError): Promise<BackupError> {
  const closeError = await closeCopy(copy);
  if (closeError === null) return failure;
  return new BackupError(failure.detail, {
    ...('cause' in failure ? { cause: failure.cause } : {}),
    cleanupError: closeError,
  });
}

/**
 * Only the close failed (ADR-0014 §2): `insufficient-storage` for `SQLITE_FULL`, else
 * `restore-check-failed` with `not-closed` at `R7`, the step that ran last.
 */
function notClosed(closeError: unknown, bytesNeeded: number): BackupError {
  const site: RestoreFailureSite = { step: 'R7', bytesNeeded };
  return reportsStorageFull(closeError)
    ? toolingFailure(closeError, site)
    : restoreCheckFailed(site.step, closeError, 'not-closed');
}
