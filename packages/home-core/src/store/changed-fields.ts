/**
 * The format of `change_log.changed_fields` (spec → "`change_log` format"). Permanent from the
 * first entry a device writes: devices keep their log, and the sync of v1.1 reads it as written.
 *
 * - A JSON array of SQLite column names (snake_case as in the DDL), e.g. `["address","name"]`.
 * - Only for `op = 'update'`, where it lists at least one column; `NULL` for every other `op`.
 * - Names only, never values.
 * - `id`, `created_at` and `updated_at` are never listed.
 * - Bounded: at most 4096 characters of text, 64 names, 63 characters per name.
 *
 * The writer is canonical (distinct, sorted, no spaces), so the same change always gives the same
 * text. The reader accepts any order: it checks what reading relies on, nothing more.
 */

import type { Result } from '../entities/validation';
import type { ChangeOperation } from '../sync';

/**
 * A SQLite column name as home-core writes it (`packages/home-core/CLAUDE.md` → "Database"), at
 * most 63 characters long, which is far above any column home-core has.
 */
const COLUMN_NAME = /^[a-z][a-z0-9_]{0,62}$/;

/**
 * The most UTF-16 code units a stored text may have. Checked before `JSON.parse`, so a corrupted
 * or hostile row cannot make the reader parse megabytes.
 */
export const MAX_CHANGED_FIELDS_TEXT_LENGTH = 4096;

/** The most names one entry may list; far above the column count of any home-core table. */
export const MAX_CHANGED_FIELDS_NAMES = 64;

/** Every update sets `updated_at`, and `id` and `created_at` never change: listing them says nothing. */
const NEVER_LISTED: ReadonlySet<string> = new Set(['id', 'created_at', 'updated_at']);

/**
 * Encodes the changed columns of one `update` in the canonical form: distinct, sorted by UTF-16
 * code unit, `JSON.stringify` without spaces. Throws on an empty list, more than
 * `MAX_CHANGED_FIELDS_NAMES` names, a name that is not a column name, `id`, `created_at` or
 * `updated_at`, or a text longer than `MAX_CHANGED_FIELDS_TEXT_LENGTH`: these are programmer
 * errors, since the names come from the Drizzle schema, never from input.
 */
export function encodeChangedFields(names: readonly string[]): string {
  // `sort()` without a comparator orders strings by UTF-16 code unit, independent of the locale.
  const distinct = [...new Set(names)].sort();
  if (distinct.length === 0) {
    throw new RangeError('changed_fields needs at least one column name');
  }
  if (distinct.length > MAX_CHANGED_FIELDS_NAMES) {
    throw new RangeError(`changed_fields lists at most ${MAX_CHANGED_FIELDS_NAMES} column names`);
  }
  for (const name of distinct) {
    // The rejected text is left out of the message: it might be a value passed by mistake.
    if (!COLUMN_NAME.test(name)) throw new RangeError('changed_fields takes column names only');
    if (NEVER_LISTED.has(name)) throw new RangeError(`changed_fields never lists ${name}`);
  }
  const text = JSON.stringify(distinct);
  if (text.length > MAX_CHANGED_FIELDS_TEXT_LENGTH) {
    throw new RangeError(
      `changed_fields takes at most ${MAX_CHANGED_FIELDS_TEXT_LENGTH} characters of text`,
    );
  }
  return text;
}

/** Why a stored `changed_fields` text breaks the format. */
export type ChangedFieldsFormatError =
  /** `NULL`, but the `op` is `update`. */
  | 'missing'
  /** A text, but the `op` is not `update`. */
  | 'unexpected'
  /** A text longer than `MAX_CHANGED_FIELDS_TEXT_LENGTH`; not parsed. */
  | 'too-long'
  /** Not valid JSON. */
  | 'not-json'
  /** Valid JSON, but not an array. */
  | 'not-an-array'
  /** An empty array. */
  | 'empty'
  /** An array of more than `MAX_CHANGED_FIELDS_NAMES` elements. */
  | 'too-many-names'
  /** An element that is not a string matching the column name pattern (so also a name too long). */
  | 'not-a-column-name'
  /** A column name listed twice. */
  | 'duplicate';

/**
 * Reads a stored `changed_fields` for its `op`: the column names (frozen, in stored order) for
 * `update`, `null` for every other `op`, or why the text breaks the format.
 */
export function parseChangedFields(
  op: ChangeOperation,
  text: string | null,
): Result<readonly string[] | null, ChangedFieldsFormatError> {
  if (op !== 'update') return text === null ? success(null) : failure('unexpected');
  if (text === null) return failure('missing');
  if (text.length > MAX_CHANGED_FIELDS_TEXT_LENGTH) return failure('too-long');

  const parsed = parseJson(text);
  if (!parsed.ok) return parsed;
  return checkColumnNames(parsed.value);
}

function parseJson(text: string): Result<unknown, ChangedFieldsFormatError> {
  try {
    return success(JSON.parse(text));
  } catch (error) {
    // JSON.parse only throws a SyntaxError on malformed text; anything else is not ours to hide.
    if (error instanceof SyntaxError) return failure('not-json');
    throw error;
  }
}

function checkColumnNames(value: unknown): Result<readonly string[], ChangedFieldsFormatError> {
  if (!Array.isArray(value)) return failure('not-an-array');
  if (value.length === 0) return failure('empty');
  if (value.length > MAX_CHANGED_FIELDS_NAMES) return failure('too-many-names');

  // Deliberately no NEVER_LISTED check: the reader accepts `id` or `updated_at`, which this writer
  // never produces, so a later writer that lists them stays readable (forward compatibility).
  const names: string[] = [];
  const seen = new Set<string>();
  for (const element of value) {
    if (typeof element !== 'string' || !COLUMN_NAME.test(element)) {
      return failure('not-a-column-name');
    }
    if (seen.has(element)) return failure('duplicate');
    seen.add(element);
    names.push(element);
  }
  return success(Object.freeze(names));
}

function success<T>(value: T): Result<T, never> {
  return { ok: true, value };
}

function failure(error: ChangedFieldsFormatError): Result<never, ChangedFieldsFormatError> {
  return { ok: false, error };
}
