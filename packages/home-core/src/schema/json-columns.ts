/**
 * The JSON columns of the schema, machine-readable. For home-core only; not exported from
 * `src/index.ts`, and not from `src/schema/index.ts` either, which holds tables only.
 *
 * This list is the source for the JSON check of the backup restore (ADR-0012 R6): every column
 * in it must pass its registered Zod schema. A column listed here without a registered Zod schema
 * rejects every value (default-reject, `packages/home-core/CLAUDE.md` → "Database", rule (a)), so
 * a staged backup with rows in such a table fails instead of being trusted unchecked.
 *
 * `json-columns.test.ts` fails while a TEXT column of `src/schema/index.ts` is neither in this
 * list nor in its list of plain-text columns, so every new TEXT column must be classified.
 */

/** One column of one table, by their stored SQLite names. */
export interface SchemaColumnRef {
  readonly table: string;
  readonly column: string;
}

/** Every column that stores JSON text (spec → "Data model"). Frozen: it is a security list. */
export const JSON_COLUMNS: readonly SchemaColumnRef[] = Object.freeze([
  Object.freeze({ table: 'annotation', column: 'points' }),
  Object.freeze({ table: 'calibration', column: 'point_a' }),
  Object.freeze({ table: 'calibration', column: 'point_b' }),
  Object.freeze({ table: 'photo_alignment', column: 'transform' }),
  Object.freeze({ table: 'photo_alignment', column: 'control_points' }),
  Object.freeze({ table: 'setting', column: 'value' }),
]);
