/**
 * The failure mapping of a backup snapshot (ADR-0013 §1–§4), shared by B2, B3 and B4: which
 * `DatabaseError` a failure at a given call site becomes. Each call site passes its step, B2's
 * storage estimate and its own rule for which result codes are damage, so B2 and B3, whose rules
 * are opposite, share the rest. `reportsStorageFull` and `isToolingCode` are shared with R5 and R6
 * of a restore, which ADR-0014 §1 and §3 hold to the same rules. Internal: not exported from
 * `src/index.ts`.
 */
import { SQLITE_FULL, sqliteErrorCode, type SqlitePrimaryCode } from '../database/driver-error';
import {
  DatabaseError,
  type BackupSnapshotFailure,
  type BackupSnapshotStep,
  type DatabaseErrorOptions,
  type SnapshotCheck,
} from '../database/errors';

/**
 * Strategy: when a result code on the data is evidence of damage, and which check reports it. A
 * call site that is not on the data (a port, the scratch database, home-core's own checks of what
 * a port returned) has none: nothing it throws is damage.
 */
export interface DamageRule {
  readonly check: SnapshotCheck;
  isDamage(code: SqlitePrimaryCode): boolean;
}

/** Where a failure happened, as the mapping needs it. */
export interface FailureSite {
  readonly step: BackupSnapshotStep;
  /** B2's storage estimate, which every `storage-full` of the backup reports (ADR-0013 §1). */
  readonly bytesNeeded: number;
  /** Absent for a call site that is not on the data. */
  readonly damage?: DamageRule;
}

/**
 * The codes that describe the device or home-core's code, not the file (ADR-0013 §3): in B3 they
 * are `error`, and every other code is damage. Matched by primary code, which `sqliteErrorCode`
 * returns.
 */
const TOOLING_CODES: ReadonlySet<SqlitePrimaryCode> = new Set<SqlitePrimaryCode>([
  'SQLITE_ERROR',
  'SQLITE_PERM',
  'SQLITE_BUSY',
  'SQLITE_LOCKED',
  'SQLITE_NOMEM',
  'SQLITE_READONLY',
  'SQLITE_INTERRUPT',
  'SQLITE_IOERR',
  'SQLITE_CANTOPEN',
  'SQLITE_MISUSE',
  'SQLITE_RANGE',
]);

/** The codes that are damage in B2 (ADR-0013 §1): SQLite cannot read the live database. */
const UNREADABLE_CODES: ReadonlySet<SqlitePrimaryCode> = new Set<SqlitePrimaryCode>([
  'SQLITE_CORRUPT',
  'SQLITE_NOTADB',
]);

/** B2's rule: only a database SQLite cannot read is damage, reported as `snapshot`. */
export const LIVE_DATABASE_DAMAGE: DamageRule = Object.freeze({
  check: 'snapshot',
  isDamage: (code: SqlitePrimaryCode) => UNREADABLE_CODES.has(code),
});

/** True for a code on the list of ADR-0013 §3: the device's or home-core's, never the file's. */
export const isToolingCode = (code: SqlitePrimaryCode): boolean => TOOLING_CODES.has(code);

/** B3's rule for `check`: every code off the list of ADR-0013 §3 is damage. */
export const copyDamage = (check: SnapshotCheck): DamageRule =>
  Object.freeze({ check, isDamage: (code: SqlitePrimaryCode) => !isToolingCode(code) });

/**
 * How many errors of a cause chain `isClassifiedStorageFull` reads; as in `sqliteErrorCode`, the
 * bound is there so a cycle ends.
 */
const MAX_CHAIN_LENGTH = 8;

/**
 * Maps `error`, thrown at `site` (ADR-0013 §1, first matching row):
 * 1. home-core classified it as `storage-full` already, or its chain carries `SQLITE_FULL`:
 *    `storage-full` with the site's `bytesNeeded`;
 * 2. a result code that `site.damage` counts: `snapshot-damaged` with its check, and null table,
 *    column and count;
 * 3. anything else: `snapshot-failed` with `error` and the primary result code, or null.
 *
 * `options` defaults to `error` as the hidden `cause`.
 */
export function mapSnapshotFailure(
  error: unknown,
  site: FailureSite,
  options: DatabaseErrorOptions = { cause: error },
): DatabaseError {
  const resultCode = sqliteErrorCode(error);
  if (reportsStorageFull(error)) {
    return snapshotFailed(
      site.step,
      { reason: 'storage-full', bytesNeeded: site.bytesNeeded },
      options,
    );
  }
  if (resultCode !== null && site.damage?.isDamage(resultCode) === true) {
    return snapshotDamaged({ check: site.damage.check }, options);
  }
  return snapshotFailed(site.step, { reason: 'error', resultCode }, options);
}

/** Where a check found damage, as far as it knows; each part defaults to null. */
export interface DamageFound {
  readonly check: SnapshotCheck;
  readonly table?: string | null;
  readonly column?: string | null;
  readonly count?: number | null;
}

/** The factory of `snapshot-damaged`. */
export function snapshotDamaged(found: DamageFound, options?: DatabaseErrorOptions): DatabaseError {
  return new DatabaseError(
    {
      code: 'snapshot-damaged',
      check: found.check,
      table: found.table ?? null,
      column: found.column ?? null,
      count: found.count ?? null,
    },
    options,
  );
}

/** The factory of a backup's `snapshot-failed`. */
export function snapshotFailed(
  step: BackupSnapshotStep,
  failure: BackupSnapshotFailure,
  options?: DatabaseErrorOptions,
): DatabaseError {
  return new DatabaseError({ code: 'snapshot-failed', step, ...failure }, options);
}

/**
 * True for the two codes `createBackupSnapshot` may reject with (ADR-0013 §5): a backup's
 * `snapshot-failed`, which carries its step, or `snapshot-damaged`. The runner's `snapshot-failed`
 * for its copy before a migration has no step and is not one of them.
 */
export function isSnapshotError(error: unknown): error is DatabaseError {
  if (!(error instanceof DatabaseError)) return false;
  const { detail } = error;
  return (
    detail.code === 'snapshot-damaged' ||
    (detail.code === 'snapshot-failed' && detail.step !== undefined)
  );
}

/** The `cause` and `cleanupError` of `error`, those it has, for the error that replaces it. */
export function causeAndCleanupOf(error: DatabaseError): DatabaseErrorOptions {
  return {
    ...('cause' in error ? { cause: error.cause } : {}),
    ...('cleanupError' in error ? { cleanupError: error.cleanupError } : {}),
  };
}

/**
 * True if `error` means storage ran out (ADR-0013 §4, ADR-0014 §1): home-core classified it as
 * `storage-full` already, or its cause chain carries `SQLITE_FULL`.
 */
export const reportsStorageFull = (error: unknown): boolean =>
  isClassifiedStorageFull(error) || sqliteErrorCode(error) === SQLITE_FULL;

/**
 * True if home-core already classified `error`, or an error on its cause chain, as
 * `storage-full` (ADR-0013 §4): a `DatabaseError` whose failure says so, such as the runner's
 * `migration-failed` while it built the reference schema, also inside the `AggregateError` of a
 * failed build whose close failed too.
 */
function isClassifiedStorageFull(error: unknown): boolean {
  let current = error;
  for (let read = 0; read < MAX_CHAIN_LENGTH && current instanceof Error; read += 1) {
    if (current instanceof DatabaseError && isStorageFullDetail(current)) return true;
    current = current.cause;
  }
  return false;
}

const isStorageFullDetail = (error: DatabaseError): boolean =>
  'reason' in error.detail && error.detail.reason === 'storage-full';
