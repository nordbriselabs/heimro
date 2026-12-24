/**
 * B3 of a backup snapshot (ADR-0012 §3, as amended by ADR-0013): check the working copy that B2
 * wrote, on a connection of its own that the app opened as in R4 (a), and read what B4 and the
 * manifest need from it. Internal, except the port types, which `src/index.ts` exports for the
 * app's adapter.
 *
 * Every failure is a `DatabaseError`, mapped at the call that failed (ADR-0013 §2):
 * - on the copy (its setup, the statistics, a check): `SQLITE_FULL` is `storage-full`, a code on
 *   the list of ADR-0013 §3 or no code at all is `error`, any other code is `snapshot-damaged`
 *   with the check it ran in;
 * - outside the copy (the scratch database of the reference schema, the header bytes the adapter
 *   read): `storage-full` or `error`, never damage;
 * - a violation a check reports: `snapshot-damaged` with check, table, column and count.
 */
import { sql } from 'drizzle-orm';
import {
  hasCheckpointFullFsync,
  setUpConnection,
  writeHeaderFields,
  type HeaderFields,
} from '../database/connection';
import type { SnapshotCheck } from '../database/errors';
import type { SyncDatabase } from '../database/types';
import { checkpointWal, type WalCheckpointOutcome } from '../database/wal-checkpoint';
import { APP_SCHEMA_VERSION } from '../migrations/bundle-version';
import { checkFailure, type CheckRunner } from './checks/check-failure';
import { checkCopyHeader } from './checks/header';
import { buildReferenceSchema, type OpenScratchDatabase } from './checks/reference-schema';
import { checkForeignKeys, checkStoredValues } from './checks/stored-values';
import { checkCopyStructure, checkIntegrity } from './checks/structure';
import {
  filePathColumnsIn,
  findFilePathColumns,
  readReferencedFilePaths,
  type FilePathColumn,
} from './file-paths';
import {
  copyDamage,
  mapSnapshotFailure,
  snapshotDamaged,
  type FailureSite,
} from './snapshot-failure';

/**
 * The working copy, opened for B3 by the app's adapter as ADR-0012 R4 (a) says, before home-core
 * runs anything on it:
 * 1. `header`: up to 100 bytes from the start of the file; fewer if the file is shorter (then
 *    `error`). Read while the file is still closed (the output of `VACUUM INTO`), before any
 *    connection opens it: after the WAL switch of the connection setup, even a 0-byte file would
 *    have a valid header.
 * 2. `db`: a new connection (`useNewConnection: true` on expo-sqlite, which otherwise returns a
 *    cached handle), with no extension loaded and never `ATTACH`ed; `PRAGMA trusted_schema = OFF`
 *    and `PRAGMA cell_size_check = ON` set first; then the schema loaded with
 *    `SELECT count(*) FROM sqlite_schema` through `getFirstAsync`, off the JS thread and with a
 *    timeout. `setUpConnection` has not run: B3 runs it.
 *
 * A restore's staged copy (`restore-staging/home.db`) is opened the same way for its R4
 * (`checkStagedBackup`). There the header rules run earlier, on bytes the restore's own port
 * (`ReadStagedHeader`) read before this port is called (ADR-0014 §5), and `header` here is not
 * read: a header shorter than 100 bytes is `backup-corrupted` with reason `header`, not `error`.
 *
 * The adapter runs SQL on expo-sqlite only through the database's own methods (`getAll*`,
 * `getFirst*` for reads, `run*`), never a `prepare*` without `finalize` or an unfinished
 * `getEach` iterator, so no statement stays active.
 */
export interface CheckCopy {
  /**
   * Up to 100 bytes from the start of the file; fewer if the file is shorter (then `error` in B3).
   * A restore does not read it: it checks the bytes of `ReadStagedHeader` before the open.
   */
  readonly header: Uint8Array;
  /** A connection of its own to the working copy, never the live database's (`live` of B3). */
  readonly db: SyncDatabase;
  /**
   * Closes the connection (`closeAsync` on expo-sqlite), which removes `-wal` and `-shm`. B3 has
   * checkpointed the WAL into the file before. B4 runs only after it settled.
   */
  close(): Promise<void>;
}

/**
 * What `OpenCheckCopy` resolves with: the opened copy, or `timed-out` when loading the schema did
 * not finish in time. On a timeout the adapter interrupts the call repeatedly (e.g. every 100 ms)
 * until it settles, makes no other call on that connection, and closes it; only then does it
 * resolve `timed-out` (ADR-0012 R4 (a)). If the call does not settle after a grace period, it
 * keeps the promise pending and the app asks the user to close the app.
 */
export type OpenedCheckCopy =
  { readonly status: 'opened'; readonly copy: CheckCopy } | { readonly status: 'timed-out' };

/**
 * Adapter port: opens the working copy at `path` (a plain absolute path) for B3, as `CheckCopy`
 * says. Rejects if it cannot open it; that is never taken as damage (ADR-0013 §2). An adapter that
 * cannot hand over a valid `CheckCopy` closes the connection itself before it resolves or rejects
 * (ADR-0012 R9); home-core closes one it rejects only as far as it has a `close` to call.
 */
export type OpenCheckCopy = (path: string) => Promise<OpenedCheckCopy>;

/** Which checks B3 ran: the restore's at the app's schema version, or those of safe mode. */
export type SnapshotChecks = 'full' | 'reduced';

/** What `checkWorkingCopy` needs besides the copy. */
export interface CheckWorkingCopyOptions {
  /** Opens the scratch database the reference schema is built on (full checks only). */
  readonly openScratchDatabase: OpenScratchDatabase;
  /** B2's storage estimate, which a `storage-full` of B3 reports. */
  readonly bytesNeeded: number;
  /**
   * The live database, never written here: B3 only reads which file it is on, to refuse a copy
   * whose connection is on that same file (`SharedCheckConnectionError`), and whether its checkpoints
   * sync fully (`isLiveDataSynced`).
   */
  readonly live: SyncDatabase;
}

/** What B3 read from the checked copy. */
export interface CheckedWorkingCopy {
  /** The highest version in the copy's `schema_migration`, a safe integer ≥ 0. */
  readonly schemaVersion: number;
  readonly checks: SnapshotChecks;
  /** Every stored path the copy references, trashed rows included, each once and sorted. */
  readonly referencedPaths: readonly string[];
  /** As in `BackupSnapshot`. */
  readonly liveDataSynced: boolean;
}

/** A pragma that B3 needs on the copy's connection and reads back. */
export type HardeningPragma = 'trusted_schema' | 'cell_size_check' | 'secure_delete';

/**
 * The copy's connection reads a hardening pragma back with another value than B3 needs:
 * `trusted_schema` not 0 or `cell_size_check` not 1 (the adapter did not set them, ADR-0012
 * R4 (a)), or `secure_delete` not 1 after B3 set it. A wiring or build problem, never the copy's
 * damage: mapped to `snapshot-failed` with `error` (ADR-0013 §2). Kept out of the public API; it
 * names the pragma, never a value.
 */
export class UnhardenedCheckCopyError extends Error {
  override readonly name = 'UnhardenedCheckCopyError';
  readonly code = 'unhardenedCheckConnection';
  readonly pragma: HardeningPragma;

  constructor(pragma: HardeningPragma) {
    super(`the check connection reads ${pragma} back with another value than required`);
    this.pragma = pragma;
  }
}

/**
 * The copy's connection is not on a file of its own: its main database is the live database's
 * file, or it has no file at all (in memory). B3 would set pragmas on it and drop its statistics,
 * so it refuses before any statement but the one that reads the file name. A wiring problem of the
 * adapter, never the copy's damage: mapped to `snapshot-failed` with `error`. Kept out of the
 * public API; it names no path.
 */
export class SharedCheckConnectionError extends Error {
  override readonly name = 'SharedCheckConnectionError';
  readonly code = 'sharedCheckConnection';

  constructor() {
    super('the check connection is not on a database file of its own');
  }
}

/**
 * The checkpoint of B3 did not end as `truncated`, so the copy's file may lack what B3 wrote. Only
 * another connection on the copy, or a copy without a write-ahead log, gives that: a wiring
 * problem, never the copy's damage, mapped to `snapshot-failed` with `error`. Kept out of the
 * public API; it carries only the outcome.
 */
export class IncompleteCheckpointError extends Error {
  override readonly name = 'IncompleteCheckpointError';
  readonly code = 'incompleteCheckpoint';
  readonly outcome: WalCheckpointOutcome;

  constructor(outcome: WalCheckpointOutcome) {
    super(`the checkpoint of the check copy ended as ${outcome}`);
    this.outcome = outcome;
  }
}

/** The table of the migration history, whose highest version is the copy's schema version. */
const HISTORY_TABLE = 'schema_migration';

/** The header fields of a database without the number of a passed restore, as format v1 demands. */
const NO_RESTORE_NUMBER: HeaderFields = Object.freeze({ applicationId: 0, userVersion: 0 });

/**
 * B3 on `copy`, in this order; the first failure ends it:
 * 0. the copy's connection is on a file of its own, not `options.live`'s and not in memory, else
 *    `SharedCheckConnectionError`; read through `PRAGMA database_list` on both, before anything
 *    else runs on the copy, and never mapped as damage;
 * 1. `trusted_schema` reads back 0 and `cell_size_check` 1, else `UnhardenedCheckCopyError`;
 * 2. `setUpConnection`, which also asks for `checkpoint_fullfsync` (`isLiveDataSynced` reads whether
 *    it is on), then `application_id` and `user_version` set to 0 and read back, in both
 *    modes: `VACUUM INTO` copies the number of a passed restore, and no backup carries it
 *    (ADR-0055 §5). Without the reset, safe mode, whose checks do not look at the header, would
 *    write a backup that no version of the app accepts;
 * 3. `PRAGMA secure_delete = ON`, read back as 1, then `sqlite_stat1` and `sqlite_stat4` dropped:
 *    query statistics only, but `sqlite_stat4` holds samples of indexed values, and without
 *    `secure_delete` they would stay in the copy's free pages. Then `checkpointWal`, which must end
 *    as `truncated`, else `IncompleteCheckpointError`: the copy is in WAL mode since step 2, so what
 *    B3 wrote is in `-wal` only until then, and SQLite reports no error of the checkpoint that the
 *    close runs. With the pragma of step 2 it is also the full sync of the data the backup holds.
 *    It is the last write; the steps after it only read;
 * 4. the schema version: the highest `version` of `schema_migration`, an ordinary table, a safe
 *    integer ≥ 0, else a `history` finding;
 * 5. at the app's schema version (`APP_SCHEMA_VERSION`), the full checks: the reference schema is
 *    built and its database closed first, then R4 (b)–(e) and R6, with R4 (b) on the bytes read
 *    before the open and so without the two fields step 2 reset (`checkCopyHeader`); at any other
 *    version, older or newer (safe mode), `integrity_check`, `foreign_key_check` and the path rule.
 *    The copy decides the mode, never the app;
 * 6. the referenced paths, read from every file path column (of the reference, or of the copy's
 *    own schema in safe mode) with the path rule checked on that same read.
 *
 * Every statement reads to its end (`db.all`, or `db.run` for statements without a row), so no
 * statement is active when `DROP TABLE` runs on expo-sqlite (#127). It does not close the copy.
 *
 * @throws {DatabaseError} `snapshot-failed` with step `B3` (`storage-full` with
 *   `options.bytesNeeded`, or `error`), or `snapshot-damaged` (see the module comment).
 */
export function checkWorkingCopy(
  copy: Pick<CheckCopy, 'header' | 'db'>,
  options: CheckWorkingCopyOptions,
): CheckedWorkingCopy {
  const { db } = copy;
  const site: FailureSite = { step: 'B3', bytesNeeded: options.bytesNeeded };
  outsideTheCopy(site, () => requireSeparateConnection(db, options.live));
  onTheCopy(site, 'setup', () => requireHardenedConnection(db));
  onTheCopy(site, 'setup', () => setUpConnection(db));
  const liveDataSynced = isLiveDataSynced(db, options.live);
  onTheCopy(site, 'header', () => writeHeaderFields(db, NO_RESTORE_NUMBER));
  onTheCopy(site, 'statistics', () => {
    dropStatistics(db);
    // Nothing after this line may write to the copy.
    bringIntoFile(db);
  });
  const schemaVersion = onTheCopy(site, 'history', () => readSchemaVersion(db));
  if (schemaVersion === null) {
    throw snapshotDamaged(checkFailure('history', { table: HISTORY_TABLE }));
  }
  const checked =
    schemaVersion === APP_SCHEMA_VERSION
      ? runFullChecks(copy, {
          site,
          schemaVersion,
          openScratchDatabase: options.openScratchDatabase,
        })
      : runReducedChecks(db, site);
  return Object.freeze({ schemaVersion, ...checked, liveDataSynced });
}

/**
 * Whether the live database keeps through a power loss what this backup holds (ADR-0054, addenda of
 * #425 and #438). Both connections need `checkpoint_fullfsync`, which their setup asked for.
 *
 * **The copy**, before the first write of B3: on iOS the checkpoint of step 3 then ends with
 * `F_FULLFSYNC`, which asks the drive to flush everything it holds in its cache. SQLite handed each
 * commit of the live database to the drive with `fsync` before B2 could read it, so that data is
 * flushed too, without a write to the live database. On Android the pragma changes nothing: there
 * each `fsync` flushes the drive.
 *
 * The checkpoint syncs only if it has something to bring over. Setting a header field writes page 1
 * even if the value stays the same, and B3 does that after this call. So it has, unless SQLite has
 * checkpointed by itself in between; then that checkpoint has synced fully already.
 *
 * **The live connection:** the newest entries may be stored for good only in its log. A later
 * checkpoint copies them into `home.db` and gives the log up, so it has to sync fully as well.
 *
 * Never throws: if one of them is off, the copy is as good as before, so the backup goes on, and B8
 * then deletes no earlier one.
 */
function isLiveDataSynced(copy: SyncDatabase, live: SyncDatabase): boolean {
  return hasCheckpointFullFsync(copy) && hasCheckpointFullFsync(live);
}

/** What the checks of one mode return. */
type ModeResult = Pick<CheckedWorkingCopy, 'checks' | 'referencedPaths'>;

/**
 * Step 5 at the app's schema version. The reference schema is built, read into frozen data and its
 * scratch database closed before the first check of the copy, so a failure during a check comes
 * from the copy's connection or from home-core (ADR-0013 §2).
 */
function runFullChecks(
  copy: Pick<CheckCopy, 'header' | 'db'>,
  context: {
    readonly site: FailureSite;
    readonly schemaVersion: number;
    readonly openScratchDatabase: OpenScratchDatabase;
  },
): ModeResult {
  const { site, schemaVersion } = context;
  const reference = outsideTheCopy(site, () =>
    buildReferenceSchema(context.openScratchDatabase, schemaVersion),
  );
  const runCheck: CheckRunner = (check, run) => onTheCopy(site, check, run);
  const failure =
    outsideTheCopy(site, () => checkCopyHeader(copy.header)) ??
    checkCopyStructure(copy.db, reference, runCheck) ??
    checkStoredValues(copy.db, reference, { runCheck });
  if (failure !== null) throw snapshotDamaged(failure);
  const referencedPaths = readCheckedPaths(copy.db, site, () =>
    filePathColumnsIn(reference.tables),
  );
  return { checks: 'full', referencedPaths };
}

/** Step 5 in safe mode, on a schema this app may not know: only what needs no reference. */
function runReducedChecks(db: SyncDatabase, site: FailureSite): ModeResult {
  const failure =
    onTheCopy(site, 'integrity', () => checkIntegrity(db)) ??
    onTheCopy(site, 'foreign-key', () => checkForeignKeys(db));
  if (failure !== null) throw snapshotDamaged(failure);
  const referencedPaths = readCheckedPaths(db, site, () => findFilePathColumns(db));
  return { checks: 'reduced', referencedPaths };
}

/**
 * Step 6: the stored paths in the columns `findColumns` names, from one read that also checks the
 * path rule; a value that breaks it is a `path` finding. In full mode R6 checked the rule already,
 * so this read finds the same. `findColumns` runs on the copy: in safe mode it reads the copy's
 * schema, and its `UnresolvedTableNameError` carries no code, so it is `error`.
 */
function readCheckedPaths(
  db: SyncDatabase,
  site: FailureSite,
  findColumns: () => readonly FilePathColumn[],
): readonly string[] {
  const { paths, invalid } = onTheCopy(site, 'path', () =>
    readReferencedFilePaths(db, findColumns()),
  );
  if (invalid !== null) throw snapshotDamaged(checkFailure('path', invalid));
  return paths;
}

/**
 * Step 0: `copy` is on a database file, and not on `live`'s. `live` is null for a restore without
 * a live handle (ADR-0012 R0); then only the first half applies. Shared with `checkStagedBackup`,
 * which runs it on the staged connection before anything else (ADR-0014 §2).
 *
 * @throws {SharedCheckConnectionError} when it is not.
 */
export function requireSeparateConnection(copy: SyncDatabase, live: SyncDatabase | null): void {
  const copyFile = mainDatabaseFile(copy);
  if (copyFile === null || copyFile === '') throw new SharedCheckConnectionError();
  if (live !== null && copyFile === mainDatabaseFile(live)) throw new SharedCheckConnectionError();
}

/**
 * The file of the `main` database of `db`, as `PRAGMA database_list` reports it: '' in memory,
 * null if the row or its file is missing. Read with `all`, so no statement stays active.
 */
function mainDatabaseFile(db: SyncDatabase): string | null {
  const databases = db.all<{ readonly name: unknown; readonly file: unknown }>(
    sql`PRAGMA database_list`,
  );
  const file = databases.find((database) => database.name === 'main')?.file;
  return typeof file === 'string' ? file : null;
}

/**
 * Step 1: the two pragmas the adapter set before the schema loaded (ADR-0012 R4 (a)). Also step 2
 * of R4 on a restore's staged copy (`staged-copy.ts`), which the adapter opens the same way.
 *
 * @throws {UnhardenedCheckCopyError} naming the first pragma with another value.
 */
export function requireHardenedConnection(db: SyncDatabase): void {
  const [trusted] = db.all<{ readonly trusted_schema: unknown }>(sql`PRAGMA trusted_schema`);
  if (trusted?.trusted_schema !== 0) throw new UnhardenedCheckCopyError('trusted_schema');
  const [cellSize] = db.all<{ readonly cell_size_check: unknown }>(sql`PRAGMA cell_size_check`);
  if (cellSize?.cell_size_check !== 1) throw new UnhardenedCheckCopyError('cell_size_check');
}

/**
 * Step 3. `PRAGMA secure_delete = ON` answers with a row, so it is read with `all`: through `run`
 * it would stay active on expo-sqlite and block the `DROP TABLE` after it.
 */
function dropStatistics(db: SyncDatabase): void {
  const [secureDelete] = db.all<{ readonly secure_delete: unknown }>(
    sql`PRAGMA secure_delete = ON`,
  );
  if (secureDelete?.secure_delete !== 1) throw new UnhardenedCheckCopyError('secure_delete');
  db.run(sql`DROP TABLE IF EXISTS main.sqlite_stat1`);
  db.run(sql`DROP TABLE IF EXISTS main.sqlite_stat4`);
}

/**
 * The end of step 3: everything written so far is in the copy's file, and `-wal` is empty.
 *
 * @throws {DatabaseError} `checkpoint-failed` from `checkpointWal`, with the driver's error.
 * @throws {IncompleteCheckpointError} for any outcome but `truncated`.
 */
function bringIntoFile(db: SyncDatabase): void {
  const outcome = checkpointWal(db);
  if (outcome !== 'truncated') throw new IncompleteCheckpointError(outcome);
}

/**
 * Step 4: the highest `version` of `schema_migration`; null if it is no ordinary table (a view,
 * say, which could compute any version), has no column of that name, is empty, or the highest is
 * no safe integer ≥ 0 (such as a text, which sorts above every number). The table and the column
 * are looked up first, so a copy without them is a finding, not the `no such column` of SQLite,
 * which ADR-0013 §3 lists as `error`. Also read by the purge's file step on the live database
 * (`purged-files.ts`), for the reference schema at its version.
 */
export function readSchemaVersion(db: SyncDatabase): number | null {
  const [table] = db.all<{ readonly found: unknown }>(
    sql`SELECT count(*) AS found FROM main.sqlite_schema AS h
      WHERE h.type = 'table' AND h.name = ${HISTORY_TABLE} COLLATE NOCASE`,
  );
  if (table?.found !== 1) return null;
  const [column] = db.all<{ readonly found: unknown }>(
    sql`SELECT count(*) AS found FROM pragma_table_xinfo(${HISTORY_TABLE}, 'main') AS c
      WHERE c.name = 'version' COLLATE NOCASE`,
  );
  if (column?.found !== 1) return null;
  const [row] = db.all<{ readonly version: unknown }>(
    sql`SELECT max(m.version) AS version FROM main.schema_migration AS m`,
  );
  const version = row?.version;
  return typeof version === 'number' && Number.isSafeInteger(version) && version >= 0
    ? version
    : null;
}

/** `run()`, a step on the copy: a driver error is mapped by its code, with `check` for damage. */
function onTheCopy<T>(site: FailureSite, check: SnapshotCheck, run: () => T): T {
  try {
    return run();
  } catch (error) {
    throw mapSnapshotFailure(error, { ...site, damage: copyDamage(check) });
  }
}

/** `run()`, a call that is not on the copy: whatever it throws is `storage-full` or `error`. */
function outsideTheCopy<T>(site: FailureSite, run: () => T): T {
  try {
    return run();
  } catch (error) {
    throw mapSnapshotFailure(error, site);
  }
}
