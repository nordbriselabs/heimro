/**
 * Test-only: reads the foreign keys of a database and checks them against
 * `PURGE_REFERENCE_RULES` (ADR-0026, point 2). Import it from `*.test.ts`.
 *
 * Reading and judging are split: `readForeignKeyColumns` asks SQLite, and
 * `purgeReferenceViolations` is a pure function, so the schema test and its negative tests on
 * artificial schemas share one check.
 */
import { sql } from 'drizzle-orm';
import type { SyncDatabase } from '../database/types';
import type { PurgeReferenceRule } from '../schema/purge-references';

/** One column of one table that holds a foreign key, as SQLite reports it. */
export interface ForeignKeyColumn {
  readonly table: string;
  readonly column: string;
  readonly notNull: boolean;
}

/** A row of the query in `readForeignKeyColumns`. */
interface ForeignKeyRow {
  readonly table_name: string;
  readonly column_name: string;
  readonly not_null: number;
}

/**
 * Every foreign key column of every table in `db`, with its NOT NULL flag, by table name, then
 * column name. Reads `pragma_foreign_key_list` and `pragma_table_info` of each table in
 * `sqlite_schema`; a composite key lists each of its columns.
 */
export function readForeignKeyColumns(db: SyncDatabase): ForeignKeyColumn[] {
  const rows = db.all<ForeignKeyRow>(sql`
    SELECT DISTINCT m.name AS table_name, fk."from" AS column_name, ti."notnull" AS not_null
    FROM sqlite_schema AS m
    JOIN pragma_foreign_key_list(m.name) AS fk
    JOIN pragma_table_info(m.name) AS ti ON ti.name = fk."from"
    WHERE m.type = 'table'
    ORDER BY m.name, fk."from"
  `);
  return rows.map((row) => ({
    table: row.table_name,
    column: row.column_name,
    notNull: row.not_null === 1,
  }));
}

const key = ({ table, column }: { table: string; column: string }) => `${table}.${column}`;

/**
 * What is wrong between the foreign keys of a schema and the rules, one line per problem, naming
 * table and column only (never a stored value): a foreign key without a rule, a `parent` rule on a
 * nullable column, an `assignment` or `link` rule on a NOT NULL column, and a rule for a column
 * that holds no foreign key. Empty when they match.
 */
export function purgeReferenceViolations(
  foreignKeys: readonly ForeignKeyColumn[],
  rules: readonly PurgeReferenceRule[],
): string[] {
  const rulesByKey = new Map(rules.map((rule) => [key(rule), rule]));
  const foreignKeyNames = new Set(foreignKeys.map(key));

  const columnViolations = foreignKeys.flatMap((foreignKey) => {
    const rule = rulesByKey.get(key(foreignKey));
    if (rule === undefined) return [`${key(foreignKey)}: foreign key not classified`];
    if (rule.kind === 'parent' && !foreignKey.notNull) {
      return [`${key(foreignKey)}: parent reference is nullable`];
    }
    if (rule.kind !== 'parent' && foreignKey.notNull) {
      return [`${key(foreignKey)}: ${rule.kind} reference is NOT NULL`];
    }
    return [];
  });
  const staleRules = rules
    .filter((rule) => !foreignKeyNames.has(key(rule)))
    .map((rule) => `${key(rule)}: classified, but no foreign key`);

  return [...columnViolations, ...staleRules];
}
