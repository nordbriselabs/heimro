/**
 * The stored format of a photo alignment (spec F7, ADR-0043 §2–§4): the Zod schemas of
 * `photo_alignment.transform`, `photo_alignment.control_points` and `photo_alignment.error_px`,
 * the writers that build the stored values and the readers that check them. Coordinates follow
 * ADR-0041 §1 (finite, 0–1, 6 decimal places when written).
 *
 * Version 1 keeps its meaning forever (ADR-0043 §6): its schemas are never tightened or widened,
 * and no key is ever added. A change is a new version `2`, a union of both readers here, and a
 * migration that raises the schema version.
 *
 * The two JSON schemas are not registered in `JSON_COLUMN_SCHEMAS` yet: registering them changes
 * what the write helpers and the backup check (ADR-0012 R6) accept, so it comes with the
 * migration that raises the schema version and the golden backup (ADR-0043 §8, rule (b) in
 * `packages/home-core/CLAUDE.md`). Until then every `photo_alignment` value stays refused.
 *
 * Nothing here corrects a value: invalid input is a fixed error code, never a value or a Zod
 * message. The only change a writer makes is the rounding of ADR-0043 §2–§4 and turning a
 * rotation of `-180` into `180` after rounding (same meaning).
 */
import * as z from 'zod/mini';
import type { AlignmentTransform, ControlPointPair } from './alignment-geometry';
import { isPlainObject, parseVersionedJson, type NormalizedPoint } from './drawing-format';
import type { Result } from './validation';

/** The format version every alignment value written today carries as `v` (ADR-0043 §6). */
export const ALIGNMENT_FORMAT_VERSION = 1;

/** Bounds of the stored transform (ADR-0043 §2), all inclusive. */
export const ALIGNMENT_TRANSLATION_LIMIT = 100;
export const ALIGNMENT_SCALE_MIN = 0.01;
export const ALIGNMENT_SCALE_MAX = 100;
export const ALIGNMENT_ROTATION_LIMIT = 180;

/** The decimal places a writer rounds to (ADR-0043 §2–§4), as powers of ten. */
const TRANSLATION_AND_SCALE_SCALE = 1e6;
const ROTATION_SCALE = 1e4;
const COORDINATE_SCALE = 1e6;
const ERROR_PX_SCALE = 1e2;

/**
 * Why a stored `transform` or `control_points` breaks its format, for developers: a code, never
 * the value. The `reason` of `invalid-stored-value` for these columns (ADR-0043 §6).
 */
export type AlignmentValueFormatError =
  /** A text larger than `TEXT_VALUE_MAX_BYTES` in UTF-8; not parsed. */
  | 'too-large'
  /** Not valid JSON, or nested too deeply to parse. */
  | 'not-json'
  /** A JSON object whose `v` is missing or not a version this app knows. */
  | 'unknown-version'
  /** Valid JSON with a known `v` that fails the column schema (keys, numbers, pair count). */
  | 'invalid-format';

/** Why a writer refused a transform or control points: the value breaks the column schema. */
export type AlignmentInputError = Extract<AlignmentValueFormatError, 'invalid-format'>;

/** Why a stored `error_px` is broken: negative, not finite or no number (ADR-0043 §4). */
export type StoredErrorPxError = 'invalid-error-px';

/** Why a computed `error_px` is not written: negative, not finite or no number (ADR-0043 §4). */
export type ComputedErrorPxError = 'invalid-computed-error-px';

const versionOne = z.literal(ALIGNMENT_FORMAT_VERSION);

/** A finite number from `min` to `max` (`z.number` refuses `NaN` and `Infinity`). */
function bounded(min: number, max: number) {
  return z.number().check(z.gte(min), z.lte(max));
}

const coordinate = bounded(0, 1);

const point = z.object({ x: coordinate, y: coordinate });

const pair = z.object({ base: point, overlay: point });

/**
 * The column schema of `photo_alignment.transform`, version 1 (ADR-0043 §2):
 * `{"v":1,"tx":…,"ty":…,"scale":…,"rotation":…}`. `tx`, `ty` in −100–100, `scale` in 0.01–100,
 * `rotation` in degrees, −180–180. `z.object` strips unknown keys from the parsed value.
 */
export const alignmentTransformSchema = z.object({
  v: versionOne,
  tx: bounded(-ALIGNMENT_TRANSLATION_LIMIT, ALIGNMENT_TRANSLATION_LIMIT),
  ty: bounded(-ALIGNMENT_TRANSLATION_LIMIT, ALIGNMENT_TRANSLATION_LIMIT),
  scale: bounded(ALIGNMENT_SCALE_MIN, ALIGNMENT_SCALE_MAX),
  rotation: bounded(-ALIGNMENT_ROTATION_LIMIT, ALIGNMENT_ROTATION_LIMIT),
});

/**
 * The column schema of `photo_alignment.control_points`, version 1 (ADR-0043 §3):
 * `{"v":1,"pairs":[{"base":{x,y},"overlay":{x,y}}, …]}` with exactly 2 pairs, each point
 * normalised to its own photo. The 1 % minimum distance needs the photo sizes, so it is the
 * repository's check on write, never this schema's.
 */
export const alignmentControlPointsSchema = z.object({
  v: versionOne,
  pairs: z.tuple([pair, pair]),
});

/** The schema of `photo_alignment.error_px` (ADR-0043 §4): a finite number of at least 0. */
export const alignmentErrorPxSchema = z.number().check(z.gte(0));

/**
 * The stored text of `photo_alignment.transform`: `tx`, `ty`, `scale` rounded to 6 and
 * `rotation` to 4 decimal places, a rotation of `-180` then written as `180`, then checked by
 * the column schema. A value outside the bounds is refused, never clamped. The text holds exactly
 * the keys of the format, `v` first.
 */
export function encodeAlignmentTransform(
  transform: AlignmentTransform,
): Result<string, AlignmentInputError> {
  if (!isPlainObject(transform)) return failure('invalid-format');
  const value = {
    v: ALIGNMENT_FORMAT_VERSION,
    tx: rounded(transform.tx, TRANSLATION_AND_SCALE_SCALE),
    ty: rounded(transform.ty, TRANSLATION_AND_SCALE_SCALE),
    scale: rounded(transform.scale, TRANSLATION_AND_SCALE_SCALE),
    rotation: halfOpenRotation(rounded(transform.rotation, ROTATION_SCALE)),
  };
  if (!alignmentTransformSchema.safeParse(value).success) return failure('invalid-format');
  return success(JSON.stringify(value));
}

/**
 * The stored text of `photo_alignment.control_points` for `pairs`, in the given order: every
 * coordinate rounded to 6 decimal places, then checked by the column schema. Extra properties of
 * the given pairs and points never reach the text.
 */
export function encodeAlignmentControlPoints(
  pairs: readonly [ControlPointPair, ControlPointPair],
): Result<string, AlignmentInputError> {
  // Refused before the copy below, so an oversized array is never walked.
  if (!Array.isArray(pairs) || pairs.length !== 2) return failure('invalid-format');
  const value = { v: ALIGNMENT_FORMAT_VERSION, pairs: pairs.map(roundedPair) };
  if (!alignmentControlPointsSchema.safeParse(value).success) return failure('invalid-format');
  return success(JSON.stringify(value));
}

/**
 * Reads a stored `photo_alignment.transform`: the transform (frozen, without `v` and unknown
 * keys), or why the text breaks the format. Never rounds or corrects.
 */
export function parseAlignmentTransform(
  text: string,
): Result<AlignmentTransform, AlignmentValueFormatError> {
  const parsed = parseVersionedJson(text, ALIGNMENT_FORMAT_VERSION);
  if (!parsed.ok) return parsed;
  const checked = alignmentTransformSchema.safeParse(parsed.value);
  if (!checked.success) return failure('invalid-format');
  const { tx, ty, scale, rotation } = checked.data;
  return success(Object.freeze({ tx, ty, scale, rotation }));
}

/**
 * Reads a stored `photo_alignment.control_points`: the two pairs (frozen, in stored order,
 * without unknown keys), or why the text breaks the format. Never rounds or corrects.
 */
export function parseAlignmentControlPoints(
  text: string,
): Result<readonly [ControlPointPair, ControlPointPair], AlignmentValueFormatError> {
  const parsed = parseVersionedJson(text, ALIGNMENT_FORMAT_VERSION);
  if (!parsed.ok) return parsed;
  const checked = alignmentControlPointsSchema.safeParse(parsed.value);
  if (!checked.success) return failure('invalid-format');
  const [first, second] = checked.data.pairs;
  return success(Object.freeze([frozenPair(first), frozenPair(second)] as const));
}

/**
 * The `error_px` a writer stores for a computed `value` (ADR-0043 §4): rounded to 2 decimal
 * places, then checked NaN-safe as finite and at least 0. A value that fails is never written.
 */
export function checkAlignmentErrorPx(value: number): Result<number, ComputedErrorPxError> {
  const roundedValue = rounded(value, ERROR_PX_SCALE);
  if (!alignmentErrorPxSchema.safeParse(roundedValue).success) {
    return failure('invalid-computed-error-px');
  }
  return success(roundedValue as number);
}

/**
 * Reads a stored `error_px` (ADR-0043 §4, §6): the value as it is, or `invalid-error-px` if it is
 * negative, not finite or no number (a broken row). Never rounds or corrects.
 */
export function readAlignmentErrorPx(value: unknown): Result<number, StoredErrorPxError> {
  const checked = alignmentErrorPxSchema.safeParse(value);
  if (!checked.success) return failure('invalid-error-px');
  return success(checked.data);
}

/** `value` rounded to `1 / scale` if it is a number, else as it is, so the schema refuses it. */
function rounded(value: unknown, scale: number): unknown {
  if (typeof value !== 'number') return value;
  // `+ 0` turns `-0` into `0`, so the stored text is the same as `JSON.stringify` writes it.
  return Math.round(value * scale) / scale + 0;
}

/** A rounded rotation in `(-180, 180]`: `-180` has the same meaning as `180` (ADR-0043 §2). */
function halfOpenRotation(rotation: unknown): unknown {
  return rotation === -ALIGNMENT_ROTATION_LIMIT ? ALIGNMENT_ROTATION_LIMIT : rotation;
}

/** `{base, overlay}` of an untyped element, each point rounded; anything else fails the schema. */
function roundedPair(element: unknown): { base: unknown; overlay: unknown } {
  if (!isPlainObject(element)) return { base: undefined, overlay: undefined };
  return { base: roundedPoint(element.base), overlay: roundedPoint(element.overlay) };
}

function roundedPoint(element: unknown): { x: unknown; y: unknown } | undefined {
  if (!isPlainObject(element)) return undefined;
  return { x: rounded(element.x, COORDINATE_SCALE), y: rounded(element.y, COORDINATE_SCALE) };
}

function frozenPair({ base, overlay }: ControlPointPair): ControlPointPair {
  return Object.freeze({ base: frozenPoint(base), overlay: frozenPoint(overlay) });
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
