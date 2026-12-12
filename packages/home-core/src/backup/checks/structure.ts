/**
 * ADR-0012 R4 (c)–(e) on a database copy: its schema, its integrity and its migration history.
 * Shared by B3 of a backup and R4 of a restore (#56, #57), which run them in this order after
 * R4 (a) and (b): (d) evaluates CHECK constraints and expression indexes, so it runs only once (c)
 * has shown the schema is the reference's.
 *
 * Each returns a `CheckFailure`, or null when the copy passes. A driver error propagates as it is
 * (ADR-0013, section 2). Every statement reads to its end (`db.all`), so none stays active on
 * expo-sqlite (#127). Internal: not exported from `src/index.ts`.
 */
import { sql } from 'drizzle-orm';
import type { SyncDatabase } from '../../database/types';
import { bundledMigrations } from '../../migrations/bundle.generated';
import type { Migration } from '../../migrations/migration';
import { decodeStoredText } from '../utf8';
import { checkFailure, runPlainly, type CheckFailure, type CheckRunner } from './check-failure';
import {
  readFlag,
  readSchemaObjects,
  type ReferenceSchema,
  type SchemaObject,
} from './reference-schema';

/** The table of the migration history, as the runner creates it (`SCHEMA_MIGRATION_DDL`). */
const HISTORY_TABLE = 'schema_migration';

/** The one row `PRAGMA integrity_check` returns for a database without problems. */
const INTEGRITY_OK = 'ok';

/**
 * Template Method: R4 (c), (d) and (e) on `db` in this fixed order, the first failure ending them;
 * null when the copy passes all three. The one sequence B3 of a backup and R4 of a restore both
 * run, so neither can skip (c) or run (d) or (e) before it: every changed schema would pass (d),
 * and (e) reads `schema_migration` as only (c) guarantees it (with `version` a rowid alias).
 * `reference` is built at the copy's schema version, which (e) compares the history up to.
 *
 * `runCheck` wraps each check (`CheckRunner`); by default it only runs it.
 *
 * @throws whatever the single checks throw, as it is.
 */
export function checkCopyStructure(
  db: SyncDatabase,
  reference: ReferenceSchema,
  runCheck: CheckRunner = runPlainly,
): CheckFailure | null {
  return (
    runCheck('schema', () => checkSchemaObjects(db, reference)) ??
    runCheck('integrity', () => checkIntegrity(db)) ??
    runCheck('history', () => checkHistory(db, reference.version))
  );
}

/**
 * R4 (c): `sqlite_schema` of `db` equals the reference's, row for row and byte for byte
 * (`readSchemaObjects`), so no unknown table, column, index, trigger, view, CHECK, default or
 * generated column reaches (d). Nothing may be extra, `sqlite_stat1` and `sqlite_stat4` included:
 * B3 drops them before it checks, and a restore never does.
 *
 * A failure is `schema` with `count`: how many objects one side has without an identical one on
 * the other. An extra trigger counts 1; a changed object 2, since the reference's form is missing
 * and the changed one is extra. It never names an object, since the name may come from the file.
 *
 * Reads into JavaScript only rows whose values are no longer than the reference's longest, and at
 * most one row more than the reference has (`readSchemaObjects`). Every row not read counts as
 * extra: a longer value equals none of the reference, and past the limit the copy has more
 * objects than the reference anyway. So a copy that differs never passes, and the count is exact
 * unless a row past the limit would have matched; then it counts twice, and the count exceeds the
 * exact difference.
 *
 * @throws {TypeError} if the driver returns rows in a shape the query does not select.
 */
export function checkSchemaObjects(
  db: SyncDatabase,
  reference: ReferenceSchema,
): CheckFailure | null {
  const { total, objects } = readSchemaObjects(db, {
    longestValueBytes: reference.longestValueBytes,
    maxRows: reference.objects.length + 1,
  });
  const differences =
    total -
    objects.length +
    countDifferences(
      objects.map((object) => (object === null ? null : objectKey(object))),
      reference.objects.map(objectKey),
    );
  return differences === 0 ? null : checkFailure('schema', { count: differences });
}

/**
 * R4 (d): `PRAGMA integrity_check` returns exactly one row, `ok`. A failure is `integrity` with
 * the number of rows SQLite reported (at most 100, its default limit) as `count`; the messages
 * are never used.
 *
 * Never `quick_check`: it does not compare indexes with their tables, so two active rows with the
 * same `setting.key`, or active rows missing from a partial unique index, pass it (#57, comments
 * of 25.11.; pinned by `structure.test.ts`).
 */
export function checkIntegrity(db: SyncDatabase): CheckFailure | null {
  const rows = db.all<{ readonly integrity_check: unknown }>(sql`PRAGMA integrity_check`);
  const [first] = rows;
  if (rows.length === 1 && first?.integrity_check === INTEGRITY_OK) return null;
  return checkFailure('integrity', { count: rows.length });
}

/** One row of `schema_migration` as `checkHistory` reads it. */
interface HistoryRow {
  readonly version: unknown;
  /** 1 if `checksum` is stored as text. */
  readonly isText: unknown;
  /** `checksum` as a BLOB, compared byte for byte as `readSchemaObjects` compares. */
  readonly checksum: unknown;
}

/**
 * R4 (e): `schema_migration` of `db` holds exactly the versions and checksums of `migrations`
 * from 0 to `version` (the schema version of the copy). A failure is `history` with the table
 * and `count`: how many rows one side has without an identical one on the other (a changed
 * checksum counts 2, a missing version 1).
 *
 * Only `version` and `checksum` are compared, as the runner's own history check does
 * (`src/migrations/history.ts`): a migration's identity is its version and checksum. `name` is
 * for diagnosis, and `applied_at` differs on every device; R6 checks their storage types
 * (`applied_at` as a ms timestamp).
 *
 * Reads into JavaScript only rows with a version from 0 to `version` (a range of the rowid, so at
 * most `version + 1` rows) and a checksum no longer than the longest of `migrations`. Every other
 * row counts as extra: it equals no bundled migration.
 *
 * @throws {RangeError} if `version` is not one of `migrations`' versions (a caller's mistake).
 * @throws {TypeError} if the driver returns rows in a shape the query does not select.
 */
export function checkHistory(
  db: SyncDatabase,
  version: number,
  migrations: readonly Migration[] = bundledMigrations,
): CheckFailure | null {
  if (!migrations.some((migration) => migration.version === version)) {
    throw new RangeError(`version ${version} is not a bundled version`);
  }
  const bundled = migrations.filter((migration) => migration.version <= version);
  // Checksums are lower-case hex, ASCII, so their length is their size in bytes.
  const longestChecksum = bundled.reduce(
    (longest, migration) => Math.max(longest, migration.checksum.length),
    0,
  );
  const [counted] = db.all<{ readonly total: unknown }>(
    sql`SELECT count(*) AS total FROM main.schema_migration`,
  );
  const total = counted?.total;
  if (typeof total !== 'number') throw new TypeError('the driver returned no row count');
  const rows = db.all<HistoryRow>(
    sql`SELECT m.version AS version, typeof(m.checksum) = 'text' AS isText,
        CAST(m.checksum AS BLOB) AS checksum
      FROM main.schema_migration AS m
      WHERE m.version BETWEEN 0 AND ${version}
        AND length(CAST(m.checksum AS BLOB)) <= ${longestChecksum}
      ORDER BY m.version LIMIT ${version + 1}`,
  );
  const differences =
    total -
    rows.length +
    countDifferences(
      rows.map(storedHistoryKey),
      bundled.map((migration) => historyKey(migration.version, migration.checksum)),
    );
  if (differences === 0) return null;
  return checkFailure('history', { table: HISTORY_TABLE, count: differences });
}

const objectKey = (object: SchemaObject): string =>
  JSON.stringify([object.type, object.name, object.tbl_name, object.sql]);

const historyKey = (version: number, checksum: string): string =>
  JSON.stringify([version, checksum]);

/**
 * The key of a stored history row; null if its checksum cannot match any. Only rows with a version
 * from 0 to the one asked for are read, and `version` is an `INTEGER PRIMARY KEY`, so SQLite holds
 * an integer there: any other value comes from the driver.
 *
 * @throws {TypeError} if the driver returns no safe integer for the version, a flag that is not 0
 *   or 1, or a checksum read as a BLOB that is none.
 */
function storedHistoryKey(row: HistoryRow): string | null {
  const { version } = row;
  if (typeof version !== 'number' || !Number.isSafeInteger(version)) {
    throw new TypeError('the driver returned no integer for a version of the history');
  }
  if (!readFlag(row.isText)) return null;
  const checksum = decodeStoredText(row.checksum);
  if (checksum === null) return null;
  return historyKey(version, checksum);
}

/**
 * How many of `actual` have no equal key left in `expected`, plus how many of `expected` are left
 * over: the size of their difference as multisets. A null key equals nothing.
 */
function countDifferences(actual: readonly (string | null)[], expected: readonly string[]): number {
  const unmatched = new Map<string, number>();
  for (const key of expected) unmatched.set(key, (unmatched.get(key) ?? 0) + 1);
  let extra = 0;
  for (const key of actual) {
    const left = key === null ? 0 : (unmatched.get(key) ?? 0);
    if (key !== null && left > 0) unmatched.set(key, left - 1);
    else extra += 1;
  }
  let missing = 0;
  for (const left of unmatched.values()) missing += left;
  return extra + missing;
}
