/**
 * The stored JSON format of `annotation.points`, `calibration.point_a` and `calibration.point_b`
 * (ADR-0041): one Zod schema per column, the writers that build the stored text and the readers
 * that check it. The schemas are registered in `JSON_COLUMN_SCHEMAS`
 * (`src/schema/json-column-schemas.ts`), so the write helpers, the repository reads and the
 * backup check (ADR-0012 R6) share them.
 *
 * Version 1 keeps its meaning forever (ADR-0041 §5): its schemas are never tightened, and no key
 * is ever added. A change is a new version `2`, a union of both readers here, and a migration that
 * raises the schema version.
 *
 * Errors are fixed reason codes (`DrawingValueFormatError`), never a value or a Zod message.
 */
import * as z from 'zod/mini';
import { exceedsTextValueLimit } from '../schema/text-value-limit';
import type { AnnotationKind } from './annotation';
import type { Result } from './validation';

/**
 * A point on a photo, normalised to its stored file (ADR-0041 §1): `x = pixelX / widthPx`,
 * `y = pixelY / heightPx`, origin at the top left, `y` downwards; both finite and in 0–1.
 */
export interface NormalizedPoint {
  readonly x: number;
  readonly y: number;
}

/** The format version every value written today carries as `v` (ADR-0041 §5). */
export const DRAWING_FORMAT_VERSION = 1;

/** Most points `annotation.points` holds, for every kind (ADR-0041 §2). */
export const ANNOTATION_POINTS_MAX = 200;

/** The decimal places a writer rounds every coordinate to (ADR-0041 §1). */
const COORDINATE_SCALE = 1e6;

/**
 * How many points each `annotation.kind` has (ADR-0041 §2): a rule across columns, checked by
 * the writer and the reader of `annotation.points`, not by the column schema or R6. Frozen.
 */
export const ANNOTATION_POINT_COUNTS: Readonly<
  Record<AnnotationKind, { readonly min: number; readonly max: number }>
> = Object.freeze({
  point: Object.freeze({ min: 1, max: 1 }),
  line: Object.freeze({ min: 2, max: 2 }),
  polyline: Object.freeze({ min: 2, max: ANNOTATION_POINTS_MAX }),
});

/**
 * Why a value of a drawing JSON column breaks its format (ADR-0041 §6), for developers: a code,
 * never the value. The `reason` of `invalid-stored-value` for these columns.
 */
export type DrawingValueFormatError =
  /** A text larger than `TEXT_VALUE_MAX_BYTES` in UTF-8; not parsed. */
  | 'too-large'
  /** Not valid JSON, or nested too deeply to parse. */
  | 'not-json'
  /** A JSON object whose `v` is missing or not a version this app knows. */
  | 'unknown-version'
  /** Valid JSON with a known `v` that fails the column schema (keys, numbers, array size). */
  | 'invalid-format'
  /** `annotation.points` passes its column schema, but its count does not fit the `kind`. */
  | 'wrong-point-count';

/** Why a writer refused points: the ones of `DrawingValueFormatError` a typed value can break. */
export type DrawingPointsInputError = Extract<
  DrawingValueFormatError,
  'invalid-format' | 'wrong-point-count'
>;

/** A coordinate: a finite number in 0–1 (`z.number` refuses `NaN` and `Infinity`). */
const coordinate = z.number().check(z.gte(0), z.lte(1));

const versionOne = z.literal(DRAWING_FORMAT_VERSION);

const point = z.object({ x: coordinate, y: coordinate });

/**
 * The column schema of `annotation.points`, version 1 (ADR-0041 §2): `{"v":1,"points":[…]}` with
 * 1–200 points. `z.object` strips unknown keys from the parsed value (never from stored text).
 */
export const annotationPointsSchema = z.object({
  v: versionOne,
  points: z.array(point).check(z.minLength(1), z.maxLength(ANNOTATION_POINTS_MAX)),
});

/** The column schema of `calibration.point_a` and `point_b`, version 1 (ADR-0041 §3). */
export const calibrationPointSchema = z.object({ v: versionOne, x: coordinate, y: coordinate });

/**
 * The stored text of `annotation.points` for `points` of an annotation of `kind`: every
 * coordinate rounded to 6 decimal places, then checked by the column schema and the count rule.
 * The text holds exactly the keys of the format, `v` first (ADR-0041 §4); extra properties of
 * the given points never reach it.
 */
export function encodeAnnotationPoints(
  kind: AnnotationKind,
  points: readonly NormalizedPoint[],
): Result<string, DrawingPointsInputError> {
  if (!Array.isArray(points)) return failure('invalid-format');
  // Refused before the copy below, so an oversized array is never walked or rounded.
  if (points.length > ANNOTATION_POINTS_MAX) return failure('invalid-format');
  const value = { v: DRAWING_FORMAT_VERSION, points: points.map(roundedPoint) };
  const checked = checkAnnotationPoints(kind, value);
  if (!checked.ok) return checked;
  return success(JSON.stringify(value));
}

/** The stored text of `calibration.point_a` or `point_b` for `point`, rounded like annotations. */
export function encodeCalibrationPoint(
  point: NormalizedPoint,
): Result<string, DrawingPointsInputError> {
  const { x, y } = roundedPoint(point);
  const value = { v: DRAWING_FORMAT_VERSION, x, y };
  if (!calibrationPointSchema.safeParse(value).success) return failure('invalid-format');
  return success(JSON.stringify(value));
}

/**
 * Reads a stored `annotation.points` of an annotation of `kind`: the points (frozen, in stored
 * order, without unknown keys), or why the text breaks the format. Never rounds or corrects.
 */
export function parseAnnotationPoints(
  kind: AnnotationKind,
  text: string,
): Result<readonly NormalizedPoint[], DrawingValueFormatError> {
  const parsed = parseVersioned(text);
  if (!parsed.ok) return parsed;
  const checked = checkAnnotationPoints(kind, parsed.value);
  if (!checked.ok) return checked;
  return success(Object.freeze(checked.value.map(frozenPoint)));
}

/** Reads a stored `calibration.point_a` or `point_b`: the point (frozen), or why it is broken. */
export function parseCalibrationPoint(
  text: string,
): Result<NormalizedPoint, DrawingValueFormatError> {
  const parsed = parseVersioned(text);
  if (!parsed.ok) return parsed;
  const checked = calibrationPointSchema.safeParse(parsed.value);
  if (!checked.success) return failure('invalid-format');
  return success(frozenPoint(checked.data));
}

/** The column schema, then the count rule of `kind`; returns the checked points. */
function checkAnnotationPoints(
  kind: AnnotationKind,
  value: unknown,
): Result<readonly NormalizedPoint[], DrawingPointsInputError> {
  const checked = annotationPointsSchema.safeParse(value);
  if (!checked.success) return failure('invalid-format');
  const { points } = checked.data;
  const counts = Object.hasOwn(ANNOTATION_POINT_COUNTS, kind)
    ? ANNOTATION_POINT_COUNTS[kind]
    : undefined;
  if (counts === undefined || points.length < counts.min || points.length > counts.max) {
    return failure('wrong-point-count');
  }
  return success(points);
}

function parseVersioned(text: string): Result<unknown, DrawingValueFormatError> {
  return parseVersionedJson(text, DRAWING_FORMAT_VERSION);
}

/**
 * Parses the stored text of a versioned JSON column and checks its `v` against `version`: too
 * large, no JSON (a `SyntaxError`, or the `RangeError` of deeply nested input) and an object
 * without that `v` each get their reason; anything else goes on to the column schema. For
 * home-core only (also used by `alignment-format.ts`), not exported from `src/index.ts`.
 */
export function parseVersionedJson(
  text: string,
  version: number,
): Result<unknown, Exclude<DrawingValueFormatError, 'wrong-point-count'>> {
  if (typeof text !== 'string') return failure('invalid-format');
  if (exceedsTextValueLimit(text)) return failure('too-large');
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    // The parser's message can quote the text, so it goes nowhere.
    if (error instanceof SyntaxError || error instanceof RangeError) return failure('not-json');
    throw error;
  }
  if (isPlainObject(value) && !(Object.hasOwn(value, 'v') && value.v === version)) {
    return failure('unknown-version');
  }
  return success(value);
}

/** True for a JSON object: not `null`, not an array. */
export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * `{x, y}` of an untyped element, each number rounded to 6 decimal places; anything else is
 * passed on as it is, so the schema refuses it.
 */
function roundedPoint(element: unknown): { x: unknown; y: unknown } {
  if (!isPlainObject(element)) return { x: undefined, y: undefined };
  return { x: rounded(element.x), y: rounded(element.y) };
}

function rounded(value: unknown): unknown {
  if (typeof value !== 'number') return value;
  // `+ 0` turns `-0` into `0`, so the stored text is the same as `JSON.stringify` writes it.
  return Math.round(value * COORDINATE_SCALE) / COORDINATE_SCALE + 0;
}

function frozenPoint({ x, y }: NormalizedPoint): NormalizedPoint {
  return Object.freeze({ x, y });
}

function success<T>(value: T): Result<T, never> {
  return { ok: true, value };
}

function failure<E>(error: E): Result<never, E> {
  return { ok: false, error };
}
