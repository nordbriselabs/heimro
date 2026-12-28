/**
 * The migration runner of ADR-0011 (point 4), as amended by ADR-0012 (amendment 2): applies the
 * pending migrations all or nothing, in one `BEGIN IMMEDIATE` transaction, after a copy of the
 * database.
 *
 * The SQL here is fixed text or a migration's checksummed SQL, run as strings, which
 * `packages/home-core/CLAUDE.md` allows in the migration runner. Values go in as bound parameters.
 */
import { sql } from 'drizzle-orm';
import { storageFailure } from '../database/driver-error';
import {
  DatabaseError,
  type DatabaseErrorOptions,
  type KeptSnapshot,
  type MigrationFailure,
  type MigrationFailurePosition,
  type SnapshotKeptReason,
} from '../database/errors';
import type { MigratedDatabase, SyncDatabase } from '../database/types';
import type { Clock } from '../sync';
import { bundledMigrations } from './bundle.generated';
import {
  SCHEMA_MIGRATION_DDL,
  planMigrations,
  readDatabaseState,
  readNumber,
  resolveTargetVersion,
  type DatabaseState,
  type MigrationPlan,
} from './history';
import type { Migration } from './migration';
import {
  writeSnapshot,
  type CopyBeforeMigrating,
  type SnapshotFiles,
  type SnapshotRange,
} from './snapshot';
import { splitStatements } from './statements';

/** Options of `runMigrations`. */
export interface RunMigrationsOptions {
  /** Stamps `applied_at` (ms UTC, ADR-0007). */
  readonly clock: Clock;
  /** Required, so no caller skips the copy of the live database by leaving it out. */
  readonly copyBeforeMigrating: CopyBeforeMigrating;
  /**
   * Stop after this version. Meant for an empty database: ADR-0012, R4 builds a backup's
   * reference schema with it. On a database already past it, the run fails with
   * `database-newer-than-app`, whose `appVersion` is then this target. Default: the highest
   * bundled version.
   */
  readonly targetVersion?: number;
}

/** What a successful run did. */
export interface MigrationRun {
  /** The schema version before the run; null for a database without any migration. */
  readonly fromVersion: number | null;
  /** The schema version after the run. */
  readonly toVersion: number | null;
  /** The versions this run applied, in order; empty when the database was up to date. */
  readonly appliedVersions: readonly number[];
  /**
   * The copy taken before migrating, for the app's retention (ADR-0012, amendment 3); null when
   * none was taken: nothing pending, no migration applied yet, or `kind: 'none'`.
   */
  readonly snapshotPath: string | null;
  /**
   * The migrated database, the same object that was passed in, typed so that repositories and
   * `ensureDeviceId` accept it (ADR-0011, point 7). Null when the run stopped at a `targetVersion`
   * below the highest version, since its schema is then not the one the repositories expect,
   * and when there were no migrations at all, since then there is no schema to expect.
   */
  readonly database: MigratedDatabase | null;
}

/** Where a run fails before its first migration. */
const BEGIN_POSITION: MigrationFailurePosition = {
  step: 'begin',
  version: null,
  statementIndex: null,
};

/**
 * Migrates `db` with the bundled migrations. Run it right after `setUpConnection()`, outside a
 * transaction, on every start and on every staged backup copy. A database that is up to date is
 * only read, so a second run does nothing. On the live database, the start path then calls
 * `ensureDeviceId(run.database, newId)` before any repository; never on a staged backup copy
 * (ADR-0012, R7).
 *
 * 1. Read the history and the database size, writing nothing.
 * 2. Classify: newer than the app or not matching the bundled history → error, nothing written.
 * 3. If migrations are pending on a database with at least one applied, copy it first
 *    (`copyBeforeMigrating`); if the copy fails, no migration runs.
 * 4. `BEGIN IMMEDIATE`; create `schema_migration` if missing; run each pending migration
 *    statement by statement and insert its history row.
 * 5. `PRAGMA foreign_key_check` must return no rows; then `COMMIT`.
 * 6. Any error → `ROLLBACK`; the database is as before the run, except after a failing COMMIT,
 *    which WAL recovery may still replay after a crash. The run removes its copy again only when
 *    the database is provably unchanged (founder decision (A) on #80). It keeps the copy and
 *    names it in `snapshotPath`, with `snapshotKept` saying why, when the COMMIT failed
 *    (`commit-uncertain`), the ROLLBACK failed (`rollback-failed`) or the removal failed
 *    (`remove-failed`, its error the `cleanupError`). After `rollback-failed`, or
 *    `commit-uncertain` with a `cleanupError`, the connection may still be inside this
 *    transaction: the app closes it, never retries or writes on it, and asks for a full restart
 *    (see `SnapshotKeptReason`).
 *
 * @throws {DatabaseError} `database-newer-than-app`, `migration-history-mismatch`,
 *   `snapshot-failed` or `migration-failed`. The first error is always the `cause`; a failing
 *   ROLLBACK after it (SQLite may have rolled back already after `SQLITE_FULL`) is only the
 *   `cleanupError`. A `foreign-key-violation` throws nothing, so its first failure is in `detail`
 *   and the error has no `cause`; it can still carry a `cleanupError`.
 * @throws {RangeError} if `targetVersion` is not a bundled version.
 */
export function runMigrations(db: SyncDatabase, options: RunMigrationsOptions): MigrationRun {
  return applyMigrations(db, bundledMigrations, options);
}

/**
 * `runMigrations` over any `migrations`, sorted with versions 0, 1, 2 …; tests pass fixture
 * migrations. Not exported from `src/index.ts`: the app runs exactly the bundle.
 */
export function applyMigrations(
  db: SyncDatabase,
  migrations: readonly Migration[],
  options: RunMigrationsOptions,
): MigrationRun {
  const targetVersion = resolveTargetVersion(migrations, options.targetVersion);
  const state = readState(db);
  const plan = planMigrations(state, migrations, targetVersion);
  const lastPending = plan.pending.at(-1);
  const highest = highestVersion(migrations);
  const finished = { db, plan, isFullyMigrated: highest !== null && plan.toVersion === highest };
  if (lastPending === undefined) return runResult(finished, null);

  const planned = plannedSnapshot(options.copyBeforeMigrating, plan, lastPending.version);
  // A retry needs room for everything this run writes: the copy, if it takes one, and the
  // migration's WAL, each about the size of the database.
  const bytesNeeded = (planned === null ? 1 : 2) * state.sizeInBytes;
  const snapshot = planned === null ? null : takeSnapshot(db, planned, bytesNeeded);
  const failure = applyInTransaction(db, plan, {
    clock: options.clock,
    bytesNeeded,
    lastVersion: lastPending.version,
  });
  if (failure === null) return runResult(finished, snapshot?.path ?? null);
  throw migrationFailed(failure, discardSnapshot(snapshot, failure));
}

/**
 * Whether `db` has every bundled migration and nothing else, so `runMigrations` would do nothing. Only
 * reads: for a restore that checks data which must not be migrated any more (ADR-0057 §2).
 *
 * @throws {DatabaseError} `database-newer-than-app`, `migration-history-mismatch` or, if the history
 *   cannot be read, `migration-failed`, as `runMigrations` does.
 */
export function isAtLatestSchema(db: SyncDatabase): boolean {
  const targetVersion = resolveTargetVersion(bundledMigrations, undefined);
  return planMigrations(readState(db), bundledMigrations, targetVersion).pending.length === 0;
}

/** Step 1, with a read error reported as `migration-failed` at `read-history`. */
function readState(db: SyncDatabase): DatabaseState {
  try {
    return readDatabaseState(db);
  } catch (error) {
    throw new DatabaseError(
      {
        code: 'migration-failed',
        step: 'read-history',
        version: null,
        statementIndex: null,
        reason: 'error',
      },
      { cause: error },
    );
  }
}

/** The `CopyBeforeMigrating` variant that takes a copy. */
type VacuumInto = Extract<CopyBeforeMigrating, { readonly kind: 'vacuum-into' }>;

/** A copy the run is about to take. */
interface PlannedSnapshot {
  readonly copy: VacuumInto;
  readonly range: SnapshotRange;
}

/** A copy the run took. */
interface TakenSnapshot {
  readonly path: string;
  readonly files: SnapshotFiles;
}

/** Step 3: the copy to take, or null if none is needed. */
function plannedSnapshot(
  copy: CopyBeforeMigrating,
  plan: MigrationPlan,
  toVersion: number,
): PlannedSnapshot | null {
  // A database without any applied migration holds nothing to lose.
  if (copy.kind === 'none' || plan.fromVersion === null) return null;
  return { copy, range: { fromVersion: plan.fromVersion, toVersion } };
}

/** Step 3: writes the copy; throws `snapshot-failed`, before any migration runs. */
function takeSnapshot(
  db: SyncDatabase,
  planned: PlannedSnapshot,
  bytesNeeded: number,
): TakenSnapshot {
  const { files } = planned.copy;
  const path = snapshotPathFor(planned);
  writeSnapshot(db, { path, files, bytesNeeded });
  return { path, files };
}

/** The app's `pathFor`, with an error it throws reported as `snapshot-failed`. */
function snapshotPathFor({ copy, range }: PlannedSnapshot): string {
  try {
    return copy.pathFor(range);
  } catch (error) {
    throw new DatabaseError({ code: 'snapshot-failed', reason: 'error' }, { cause: error });
  }
}

/** What the error of a failed run says about its copy, and the options it carries. */
interface SnapshotOutcome {
  readonly kept: KeptSnapshot;
  readonly options: DatabaseErrorOptions;
}

/**
 * After a failed migration: removes the run's copy, so a retry does not pile up copies, but only
 * when the database is provably unchanged (see `keepReason`). Otherwise, or if removing it fails,
 * the copy stays and the error names it with the reason.
 */
function discardSnapshot(snapshot: TakenSnapshot | null, failure: StepFailure): SnapshotOutcome {
  const { options } = failure;
  if (snapshot === null) return { kept: {}, options };
  const reason = keepReason(failure);
  if (reason !== null) {
    return { kept: { snapshotPath: snapshot.path, snapshotKept: reason }, options };
  }
  try {
    snapshot.files.remove(snapshot.path);
    return { kept: {}, options };
  } catch (cleanupError) {
    return {
      kept: { snapshotPath: snapshot.path, snapshotKept: 'remove-failed' },
      options: { ...options, cleanupError },
    };
  }
}

/**
 * Why the database may differ from the copy, or null when it is provably unchanged. A failing
 * COMMIT comes first: in WAL mode the commit may be replayed after a crash whatever the ROLLBACK
 * did.
 */
function keepReason({ position, rollbackFailed }: StepFailure): SnapshotKeptReason | null {
  if (position.step === 'commit') return 'commit-uncertain';
  if (rollbackFailed) return 'rollback-failed';
  return null;
}

/** What the transaction needs besides the plan. */
interface TransactionContext {
  readonly clock: Clock;
  readonly bytesNeeded: number;
  /** The last pending version, which the foreign key check and the COMMIT report. */
  readonly lastVersion: number;
}

/** A step of the transaction that failed; `options` gains a failed ROLLBACK's `cleanupError`. */
interface StepFailure {
  readonly position: MigrationFailurePosition;
  readonly failure: MigrationFailure;
  /** The driver's error; absent for a failed foreign key check, which throws nothing. */
  readonly options: DatabaseErrorOptions;
  /** True if the ROLLBACK threw; false after a successful one or when none was run. */
  readonly rollbackFailed: boolean;
}

/** A failed step before the ROLLBACK decides `rollbackFailed`. */
type FailedStep = Omit<StepFailure, 'rollbackFailed'>;

/** Steps 4–6: the failure after the ROLLBACK, or null after the COMMIT. */
function applyInTransaction(
  db: SyncDatabase,
  plan: MigrationPlan,
  context: TransactionContext,
): StepFailure | null {
  try {
    db.run('BEGIN IMMEDIATE');
  } catch (error) {
    // No ROLLBACK: the runner opened no transaction, and one the caller holds is not its own.
    return {
      position: BEGIN_POSITION,
      failure: storageFailure(error, context.bytesNeeded),
      options: { cause: error },
      rollbackFailed: false,
    };
  }
  const stepFailure = applyAndCommit(db, plan, context);
  if (stepFailure === null) return null;
  const rollbackError = rollBack(db);
  if (rollbackError === null) return { ...stepFailure, rollbackFailed: false };
  return {
    ...stepFailure,
    options: { ...stepFailure.options, cleanupError: rollbackError.error },
    rollbackFailed: true,
  };
}

/** Runs steps 4 and 5 inside the open transaction; the failure, or null after the COMMIT. */
function applyAndCommit(
  db: SyncDatabase,
  plan: MigrationPlan,
  context: TransactionContext,
): FailedStep | null {
  let position: MigrationFailurePosition = { ...BEGIN_POSITION, step: 'record-history' };
  try {
    if (plan.createHistoryTable) db.run(SCHEMA_MIGRATION_DDL);
    for (const migration of plan.pending) {
      for (const statement of splitStatements(migration.sql)) {
        position = {
          step: 'statement',
          version: migration.version,
          statementIndex: statement.index,
        };
        db.run(statement.text);
      }
      position = { step: 'record-history', version: migration.version, statementIndex: null };
      recordApplied(db, migration, context.clock.now().getTime());
    }
    position = { step: 'foreign-key-check', version: context.lastVersion, statementIndex: null };
    const violations = readNumber(
      db,
      'SELECT count(*) AS violations FROM pragma_foreign_key_check',
      'violations',
    );
    if (violations > 0) {
      return { position, failure: { reason: 'foreign-key-violation', violations }, options: {} };
    }
    position = { ...position, step: 'commit' };
    db.run('COMMIT');
    return null;
  } catch (error) {
    return {
      position,
      failure: storageFailure(error, context.bytesNeeded),
      options: { cause: error },
    };
  }
}

function recordApplied(db: SyncDatabase, migration: Migration, appliedAt: number): void {
  const { version, name, checksum } = migration;
  db.run(
    sql`INSERT INTO schema_migration (version, name, checksum, applied_at) VALUES (${version}, ${name}, ${checksum}, ${appliedAt})`,
  );
}

/**
 * Rolls the runner's transaction back; returns the error, boxed so that any thrown value counts,
 * if that fails, or null. Never throws it.
 */
function rollBack(db: SyncDatabase): { readonly error: unknown } | null {
  try {
    db.run('ROLLBACK');
    return null;
  } catch (error) {
    return { error };
  }
}

const migrationFailed = (
  { position, failure }: StepFailure,
  { kept, options }: SnapshotOutcome,
): DatabaseError =>
  new DatabaseError({ code: 'migration-failed', ...position, ...failure, ...kept }, options);

const highestVersion = (migrations: readonly Migration[]): number | null =>
  migrations.at(-1)?.version ?? null;

/** A run that succeeded, before its result is built. */
interface FinishedRun {
  readonly db: SyncDatabase;
  readonly plan: MigrationPlan;
  /**
   * True if the schema is now at the highest version of the run's migrations; false for a run
   * without migrations, which leaves no schema a repository could rely on.
   */
  readonly isFullyMigrated: boolean;
}

const runResult = (
  { db, plan, isFullyMigrated }: FinishedRun,
  snapshotPath: string | null,
): MigrationRun => ({
  fromVersion: plan.fromVersion,
  toVersion: plan.toVersion,
  appliedVersions: plan.pending.map(({ version }) => version),
  snapshotPath,
  // The only place that brands a database as migrated: right after a successful run to the end.
  database: isFullyMigrated ? (db as MigratedDatabase) : null,
});
