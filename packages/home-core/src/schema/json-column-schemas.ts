/**
 * The Zod schema of each JSON column (`JSON_COLUMNS`), and the one check every write of such a
 * column goes through. For home-core only, like `json-columns.ts`.
 *
 * Default-reject (`packages/home-core/CLAUDE.md` → "Database", rule (a)): a column of
 * `JSON_COLUMNS` without an entry in `JSON_COLUMN_SCHEMAS` accepts no value at all. Until M3 the
 * registry is empty, so no JSON value can be written. The M3 PR that fixes a structure adds its
 * schema here; `JSON_COLUMNS` stays the single list of JSON columns, and a test fails for a key
 * here that is not in it.
 */
import type * as z from 'zod/mini';
import type { SchemaColumnRef } from './json-columns';

/** A registry key: `<table>.<column>`, by their stored SQLite names. */
export type JsonColumnKey = `${string}.${string}`;

/** The Zod schemas by column; a schema checks the parsed JSON, not the text. */
export type JsonColumnSchemas = Readonly<Partial<Record<JsonColumnKey, z.ZodMiniType>>>;

/** The registered schemas. Empty until M3 (see the file comment). Frozen: it is a security list. */
export const JSON_COLUMN_SCHEMAS: JsonColumnSchemas = Object.freeze({});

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
