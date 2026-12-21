/**
 * The Zod schema of each JSON column (`JSON_COLUMNS`), and the one check every write of such a
 * column goes through. For home-core only, like `json-columns.ts`.
 *
 * Default-reject (`packages/home-core/CLAUDE.md` → "Database", rule (a)): a column of
 * `JSON_COLUMNS` without an entry in `JSON_COLUMN_SCHEMAS` accepts no value at all. The drawing
 * columns `annotation.points`, `calibration.point_a` and `calibration.point_b` have their schemas
 * since schema version 5 (ADR-0041, migration `0005_drawing_json_format`), the alignment columns
 * `photo_alignment.transform` and `photo_alignment.control_points` since schema version 6
 * (ADR-0043, migration `0006_photo_alignment_json_format`); `setting.value` (M4 or M5) has none
 * yet, so it still refuses every value. The PR that fixes a structure adds its schema here, with
 * a migration that raises the schema version (rule (b)); `JSON_COLUMNS` stays the single list of
 * JSON columns, and a test fails for a key here that is not in it.
 */
import type * as z from 'zod/mini';
import {
  alignmentControlPointsSchema,
  alignmentTransformSchema,
} from '../entities/alignment-format';
import { annotationPointsSchema, calibrationPointSchema } from '../entities/drawing-format';
import type { SchemaColumnRef } from './json-columns';

/** A registry key: `<table>.<column>`, by their stored SQLite names. */
export type JsonColumnKey = `${string}.${string}`;

/** The Zod schemas by column; a schema checks the parsed JSON, not the text. */
export type JsonColumnSchemas = Readonly<Partial<Record<JsonColumnKey, z.ZodMiniType>>>;

/**
 * The registered schemas (see the file comment). Frozen: it is a security list. A drawing schema
 * checks one column alone, not the point count per annotation kind; the repositories write those
 * columns only through `encodeAnnotationPoints` and `encodeCalibrationPoint` (ADR-0041 §2, §4),
 * which enforce it. The alignment schemas check the format of each column alone (ADR-0043 §2,
 * §3); the 1 % minimum distance of the control points needs the photo sizes and is the
 * repository's check on write, never R6's.
 */
export const JSON_COLUMN_SCHEMAS: JsonColumnSchemas = Object.freeze({
  'annotation.points': annotationPointsSchema,
  'calibration.point_a': calibrationPointSchema,
  'calibration.point_b': calibrationPointSchema,
  'photo_alignment.transform': alignmentTransformSchema,
  'photo_alignment.control_points': alignmentControlPointsSchema,
});

/** The registry key of `ref`. */
export function jsonColumnKey(ref: SchemaColumnRef): JsonColumnKey {
  return `${ref.table}.${ref.column}`;
}

/**
 * The schema registered for the JSON column `ref` in `schemas`, or undefined if there is none: then
 * the column accepts no value (default-reject). Only an own key counts, so no inherited property
 * of the registry object can act as a schema.
 */
export function registeredJsonSchema(
  ref: SchemaColumnRef,
  schemas: JsonColumnSchemas = JSON_COLUMN_SCHEMAS,
): z.ZodMiniType | undefined {
  const key = jsonColumnKey(ref);
  return Object.hasOwn(schemas, key) ? schemas[key] : undefined;
}

/**
 * Why a JSON value was refused: `unregistered` if its column has no schema (every value is
 * refused), `invalid` if the value is no JSON text or its schema rejects it.
 */
export type JsonValueRejection = 'unregistered' | 'invalid';

/**
 * Checks `value` for the JSON column `ref`: it must be a string that parses as JSON and passes
 * the column's schema. Returns null if it does, else why not. Never says anything about the
 * value itself, which is user data.
 */
export function checkJsonColumnValue(
  ref: SchemaColumnRef,
  value: unknown,
  schemas: JsonColumnSchemas = JSON_COLUMN_SCHEMAS,
): JsonValueRejection | null {
  const schema = registeredJsonSchema(ref, schemas);
  if (schema === undefined) return 'unregistered';
  if (typeof value !== 'string') return 'invalid';
  const parsed = parseJson(value);
  if (!parsed.ok) return 'invalid';
  return schema.safeParse(parsed.value).success ? null : 'invalid';
}

function parseJson(text: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    // Handled, not swallowed: text that is no JSON is a refusal. The parser's message can quote
    // the text, so it goes nowhere.
    return { ok: false };
  }
}
