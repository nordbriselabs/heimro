/**
 * The migration history in `schema_migration` and what a run has to do with it (ADR-0011,
 * point 4, steps 1 and 2): read it without writing, then classify it against the bundled
 * migrations.
 *
 * The SQL here is fixed text run as strings, which `packages/home-core/CLAUDE.md` allows in the
 * migration runner. No part of it comes from input.
 */
import { readColumn } from '../database/connection';
import { DatabaseError, type MigrationHistoryMismatch } from '../database/errors';
import type { SyncDatabase } from '../database/types';
import type { Migration } from './migration';

/**
 * The exact DDL of the history table. Permanent: it stands in `sqlite_schema` on every device and
 * in every backup, which ADR-0012 R4 (c) compares with the reference schema; never change it.
 * One line, so line endings cannot change the stored text. `version INTEGER PRIMARY KEY` makes
 * the version the rowid, so SQLite stores only integers there.
 */
export const SCHEMA_MIGRATION_DDL =
  'CREATE TABLE schema_migration (version INTEGER PRIMARY KEY, name TEXT NOT NULL, checksum TEXT NOT NULL, applied_at INTEGER NOT NULL)';

/** One row of the history, as far as the classification needs it. */
export interface AppliedMigration {
  /** NaN if the stored value is not a number, so it never matches an expected version. */
  readonly version: number;
  /** Compared with the bundled checksum as it is stored. */
  readonly checksum: unknown;
}

/** What step 1 reads from the database before anything is written. */
export interface DatabaseState {
  readonly hasHistoryTable: boolean;
  /** The history ordered by version; empty without a history table. */
  readonly history: readonly AppliedMigration[];
  /** Tables, indexes, views and triggers besides SQLite's own and `schema_migration`. */
  readonly otherSchemaObjects: number;
  /** `page_count * page_size`: what a copy or a migration's journal needs at most. */
  readonly sizeInBytes: number;
}

/** What a run applies. */
export interface MigrationPlan {
  /** The highest applied version; null for a database without any migration. */
  readonly fromVersion: number | null;
  /** The schema version after the run; equals `fromVersion` when nothing is pending. */
  readonly toVersion: number | null;
  /** The migrations to apply, in order. */
  readonly pending: readonly Migration[];
  readonly createHistoryTable: boolean;
}

const HAS_HISTORY_TABLE =
  "SELECT count(*) AS count FROM sqlite_schema WHERE type = 'table' AND name = 'schema_migration'";

/** `_` is a wildcard in LIKE, so it is escaped to match SQLite's reserved `sqlite_` prefix only. */
const OTHER_SCHEMA_OBJECTS =
  "SELECT count(*) AS count FROM sqlite_schema WHERE name <> 'schema_migration' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\'";

const READ_HISTORY = 'SELECT version, checksum FROM schema_migration ORDER BY version';

/** Step 1: reads the history and the database size. Writes nothing. */
export function readDatabaseState(db: SyncDatabase): DatabaseState {
  const hasHistoryTable = readNumber(db, HAS_HISTORY_TABLE, 'count') > 0;
  const history = hasHistoryTable ? readHistory(db) : [];
  return {
    hasHistoryTable,
    history,
    otherSchemaObjects: readNumber(db, OTHER_SCHEMA_OBJECTS, 'count'),
    sizeInBytes:
      readNumber(db, 'PRAGMA page_count', 'page_count') *
      readNumber(db, 'PRAGMA page_size', 'page_size'),
  };
}

function readHistory(db: SyncDatabase): AppliedMigration[] {
  return db.all<Readonly<Record<string, unknown>>>(READ_HISTORY).map((row) => {
    const version = row['version'];
    return {
      version: typeof version === 'number' ? version : Number.NaN,
      checksum: row['checksum'],
    };
  });
}

/**
 * `column` of the first row `query` returns, which must be a number. Read through `readColumn`,
 * which leaves no statement active on expo-sqlite, so the `VACUUM INTO` copy after it runs (#127).
 *
 * @throws {TypeError} if there is no row or the value is no number.
 */
export function readNumber(db: SyncDatabase, query: string, column: string): number {
  const value = readColumn(db, query, column);
  if (typeof value !== 'number') throw new TypeError(`${query} returned no number`);
  return value;
}

/**
 * The version a run migrates to: `requested`, or the highest of `migrations` (null if there is
 * none).
 *
 * @throws {RangeError} if `requested` is not one of the versions in `migrations`; a caller's
 *   mistake, not a state of the user's data.
 */
export function resolveTargetVersion(
  migrations: readonly Migration[],
  requested: number | undefined,
): number | null {
  const highest = migrations.at(-1)?.version ?? null;
  if (requested === undefined) return highest;
  if (highest === null || !Number.isInteger(requested) || requested < 0 || requested > highest) {
    throw new RangeError(`targetVersion ${requested} is not a bundled version`);
  }
  return requested;
}

/**
 * Step 2: classifies `state` against `migrations` (sorted, versions 0, 1, 2 … as the bundle test
 * checks) and lists what is pending up to `targetVersion`.
 *
 * @throws {DatabaseError} `database-newer-than-app` if the history goes beyond `targetVersion`;
 *   `migration-history-mismatch` for a gap, a different checksum, or schema objects without a
 *   history. Every applied migration is checked, also when nothing is pending.
 */
export function planMigrations(
  state: DatabaseState,
  migrations: readonly Migration[],
  targetVersion: number | null,
): MigrationPlan {
  const fromVersion = checkHistory(state, migrations, targetVersion);
  const pending = migrations.filter(
    ({ version }) =>
      targetVersion !== null && version > (fromVersion ?? -1) && version <= targetVersion,
  );
  return {
    fromVersion,
    toVersion: pending.length === 0 ? fromVersion : targetVersion,
    pending,
    createHistoryTable: !state.hasHistoryTable,
  };
}

/** The highest applied version, after checking the history; null if there is none. */
function checkHistory(
  state: DatabaseState,
  migrations: readonly Migration[],
  targetVersion: number | null,
): number | null {
  const { history } = state;
  const last = history.at(-1);
  if (last === undefined) {
    if (state.otherSchemaObjects > 0) throw mismatch({ reason: 'tables-without-history' });
    return null;
  }
  if (targetVersion === null || last.version > targetVersion) {
    throw new DatabaseError({
      code: 'database-newer-than-app',
      databaseVersion: last.version,
      appVersion: targetVersion,
    });
  }
  history.forEach(({ version, checksum }, expectedVersion) => {
    if (version !== expectedVersion) throw mismatch({ reason: 'gap', version: expectedVersion });
    if (migrations[expectedVersion]?.checksum !== checksum) {
      throw mismatch({ reason: 'checksum', version });
    }
  });
  return last.version;
}

const mismatch = (detail: MigrationHistoryMismatch): DatabaseError =>
  new DatabaseError({ code: 'migration-history-mismatch', ...detail });
