/**
 * Typed validation results and the field rules shared by the entity factories.
 *
 * `Result`, `ValidationIssue` and `ValidationError` are public API (re-exported by
 * `./index.ts`). The rule functions and limits below are internal: the factories use them, the
 * app only sees the issues they produce. Issues carry a code plus the data a message needs; the
 * app turns them into text (`apps/heimro/CLAUDE.md` → "Error messages").
 */

import { TIMESTAMP_LIMIT } from '../schema/timestamp-columns';
import type { EntityId, Timestamp } from '../sync';

/** Outcome of an operation that can fail without throwing. */
export type Result<T, E> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: E };

/**
 * One problem with one input field. `F` is the field name, e.g. `'name'`. A field gets at most
 * one issue: `required` first, then `invalidCharacters`, `notInteger`, `invalidDay` or
 * `unknownValue`, then `tooLong`, `outOfRange` or `dayOutOfRange`, and `beforeDay` last (it
 * compares two fields that each passed), so the issue always describes what the user has to fix
 * next.
 */
export type ValidationIssue<F extends string = string> =
  | { readonly field: F; readonly code: 'required' }
  | {
      readonly field: F;
      readonly code: 'tooLong';
      /**
       * Limit in Unicode code points of the cleaned text (for names, line breaks replaced; then
       * NFC, trimmed), not UTF-16 `.length`.
       */
      readonly max: number;
      /** Length of the cleaned text, counted the same way as `max`. */
      readonly actual: number;
    }
  | {
      readonly field: F;
      readonly code: 'invalidCharacters';
      /** The rejected characters as code points: distinct, in order of first appearance. */
      readonly codePoints: readonly number[];
    }
  | { readonly field: F; readonly code: 'notInteger' }
  | { readonly field: F; readonly code: 'outOfRange'; readonly min: number; readonly max: number }
  /** Not a real calendar day written as `YYYY-MM-DD` (`./calendar-day.ts`). */
  | { readonly field: F; readonly code: 'invalidDay' }
  | {
      readonly field: F;
      readonly code: 'dayOutOfRange';
      /** The first allowed day, as `YYYY-MM-DD`; the app formats it for the message. */
      readonly min: string;
      /** The last allowed day, as `YYYY-MM-DD`. */
      readonly max: string;
    }
  | {
      /** The field whose day is too early, e.g. `'warrantyUntil'`. */
      readonly field: F;
      readonly code: 'beforeDay';
      /** The field whose day `field` must not lie before, e.g. `'date'`. */
      readonly otherField: F;
    }
  | {
      readonly field: F;
      readonly code: 'unknownValue';
      /** The values the field accepts: fixed codes from `home-core`, never user input. */
      readonly allowed: readonly string[];
    };

/**
 * Why an entity could not be created: every invalid field at once, so a form can mark them all.
 * Only `null` and `undefined` count as missing; a non-string where text is expected (possible
 * only for untyped callers) throws a `TypeError` instead, because it is a bug, not user input.
 */
export interface ValidationError<F extends string = string> {
  readonly kind: 'validation';
  /** Never empty; at most one issue per field, in field order. */
  readonly issues: readonly ValidationIssue<F>[];
}

/** Result of checking one field: the cleaned value to store, or the single issue found. */
export type FieldCheck<T, F extends string> = Result<T, ValidationIssue<F>>;

/** Inclusive bounds for an integer field. */
interface IntegerRange {
  readonly min: number;
  readonly max: number;
}

/** Limits for a text field. */
interface TextRule {
  /** Maximum length in Unicode code points, the unit SQLite's `length()` counts. */
  readonly maxLength: number;
  /**
   * Code points the field rejects. U+0000 and lone surrogates are rejected in every field on top
   * (`isForbiddenInEveryField`).
   */
  readonly isForbidden: (codePoint: number) => boolean;
}

const NUL = 0x00;
const TAB = 0x09;
const LINE_FEED = 0x0a;
const CARRIAGE_RETURN = 0x0d;
const LAST_C0_CONTROL = 0x1f;
const DELETE = 0x7f;
const LAST_C1_CONTROL = 0x9f;
const FIRST_SURROGATE = 0xd800;
const LAST_SURROGATE = 0xdfff;
const LINE_SEPARATOR = 0x2028;
const PARAGRAPH_SEPARATOR = 0x2029;
/** LRE, RLE, PDF, LRO, RLO. */
const FIRST_BIDI_EMBEDDING_CONTROL = 0x202a;
const LAST_BIDI_EMBEDDING_CONTROL = 0x202e;
/** LRI, RLI, FSI, PDI. */
const FIRST_BIDI_ISOLATE_CONTROL = 0x2066;
const LAST_BIDI_ISOLATE_CONTROL = 0x2069;

/**
 * A run of spaces, tabs and line breaks (LF, CR, VT, FF, NEL) in a name. Only the plain space
 * U+0020 joins a run; NBSP and other spaces stay as typed. The `+` makes every match start at
 * the first character of its run, so matching stays linear even for very long pasted input.
 */
const NAME_WHITESPACE_RUN = /[ \t\n\v\f\r\u0085]+/g;
/** Tab and the line breaks that a name replaces with a space, see `NAME_WHITESPACE_RUN`. */
const NAME_LINE_BREAK = /[\t\n\v\f\r\u0085]/;
const SINGLE_SPACE = ' ';

const MULTILINE_CONTROL_CHARACTERS: ReadonlySet<number> = new Set([
  TAB,
  LINE_FEED,
  CARRIAGE_RETURN,
]);
const SORT_ORDER_RANGE: IntegerRange = { min: 0, max: Number.MAX_SAFE_INTEGER };
const WALL_DIMENSION_RANGE_CM: IntegerRange = { min: 1, max: 10_000 };
/** D4 (#40): "integers ≥ 1"; the upper bound keeps the safe integer of ADR-0012 R6. */
const PIXEL_DIMENSION_RANGE: IntegerRange = { min: 1, max: Number.MAX_SAFE_INTEGER };
/** The bound of every stored ms timestamp (ADR-0012 R6), in both directions: before 1970 too. */
const MOMENT_RANGE: IntegerRange = { min: -TIMESTAMP_LIMIT, max: TIMESTAMP_LIMIT };

const passed = <T>(value: T): { readonly ok: true; readonly value: T } => ({ ok: true, value });

const failed = <F extends string>(
  issue: ValidationIssue<F>,
): { readonly ok: false; readonly error: ValidationIssue<F> } => ({ ok: false, error: issue });

/**
 * NFC first, so the same visible text is always stored the same way (iOS keyboards and pasted
 * text may deliver decomposed umlauts). ES `trim` also removes NBSP and the ideographic space.
 */
const clean = (text: string): string => text.normalize('NFC').trim();

/** C0 controls, DEL and C1 controls (U+0000–U+001F, U+007F–U+009F). */
const isControlCharacter = (codePoint: number): boolean =>
  codePoint <= LAST_C0_CONTROL || (codePoint >= DELETE && codePoint <= LAST_C1_CONTROL);

/**
 * Embedding, override and isolate controls (U+202A–U+202E, U+2066–U+2069). They are invisible
 * and can make text display in a misleading order, so no text field accepts them (#31). The
 * marks LRM/RLM/ALM are not part of that decision and stay allowed.
 */
const isBidiControl = (codePoint: number): boolean =>
  (codePoint >= FIRST_BIDI_EMBEDDING_CONTROL && codePoint <= LAST_BIDI_EMBEDDING_CONTROL) ||
  (codePoint >= FIRST_BIDI_ISOLATE_CONTROL && codePoint <= LAST_BIDI_ISOLATE_CONTROL);

/** U+2028 and U+2029, which can render as a line break. */
const isUnicodeLineSeparator = (codePoint: number): boolean =>
  codePoint === LINE_SEPARATOR || codePoint === PARAGRAPH_SEPARATOR;

/** Names are a single line: every control character counts, plus U+2028/2029 and bidi controls. */
const isForbiddenInName = (codePoint: number): boolean =>
  isControlCharacter(codePoint) || isUnicodeLineSeparator(codePoint) || isBidiControl(codePoint);

/**
 * Multi-line text keeps tab, LF and CR, and also U+2028/2029, which are line breaks there. Other
 * control characters and bidi controls are rejected.
 */
const isForbiddenInMultilineText = (codePoint: number): boolean =>
  (isControlCharacter(codePoint) && !MULTILINE_CONTROL_CHARACTERS.has(codePoint)) ||
  isBidiControl(codePoint);

const NAME_RULE: TextRule = { maxLength: 120, isForbidden: isForbiddenInName };
const NOTES_RULE: TextRule = { maxLength: 5_000, isForbidden: isForbiddenInMultilineText };
const ADDRESS_RULE: TextRule = { maxLength: 200, isForbidden: isForbiddenInMultilineText };

/**
 * `Contact.phone`. A number itself is short (E.164: at most 15 digits), but the field is stored as
 * typed: with spaces, brackets, an extension or a remark such as "(ab 8 Uhr, nur WhatsApp)". 80
 * code points hold that and still fit one line of a list.
 */
export const PHONE_MAX_LENGTH = 80;
/**
 * `Contact.email`. 254 is the longest address that can receive mail at all (RFC 5321: a path of
 * 256 octets including its angle brackets), so no real address is ever refused.
 */
export const EMAIL_MAX_LENGTH = 254;
/**
 * `Contact.website`. Web addresses have no fixed limit; about 2,000 characters is what browsers
 * and servers handle reliably, so a usual long address with a query string and tracking
 * parameters still fits. At 4 bytes a code point that is 8 kB, far below `TEXT_VALUE_MAX_BYTES`.
 */
export const WEBSITE_MAX_LENGTH = 2_000;

const PHONE_RULE: TextRule = { maxLength: PHONE_MAX_LENGTH, isForbidden: isForbiddenInName };
const EMAIL_RULE: TextRule = { maxLength: EMAIL_MAX_LENGTH, isForbidden: isForbiddenInName };
const WEBSITE_RULE: TextRule = { maxLength: WEBSITE_MAX_LENGTH, isForbidden: isForbiddenInName };

/**
 * Turns each run of whitespace that contains a tab or line break into one space, so a pasted
 * "Haus\r\n am See" becomes "Haus am See". Runs of plain spaces stay as typed. The CRLF pair is
 * one run, so it becomes one space, not two.
 */
const replaceLineBreaksWithSpace = (text: string): string =>
  text.replace(NAME_WHITESPACE_RUN, (run) => (NAME_LINE_BREAK.test(run) ? SINGLE_SPACE : run));

/** `clean` for names: line breaks and tabs become a space before trimming and measuring. */
const cleanName = (text: string): string => clean(replaceLineBreaksWithSpace(text));

/**
 * Half of a surrogate pair without its other half, e.g. an emoji cut by a UTF-16 length limit
 * such as `TextInput`'s `maxLength`. UTF-8 cannot encode it, so storing it would silently turn it
 * into U+FFFD and the stored text would differ from the validated one.
 */
const isLoneSurrogate = (codePoint: number): boolean =>
  codePoint >= FIRST_SURROGATE && codePoint <= LAST_SURROGATE;

/**
 * Code points no text field accepts, whatever its own rule: U+0000, which the write helpers
 * refuse as `nulCharacter` (a programmer error, not a form message), and lone surrogates. So a
 * future field with a looser `isForbidden` still turns a pasted NUL into `invalidCharacters`.
 */
const isForbiddenInEveryField = (codePoint: number): boolean =>
  codePoint === NUL || isLoneSurrogate(codePoint);

/**
 * Counts code points and collects the forbidden ones in one pass: those of `isForbidden` and
 * those no field accepts (`isForbiddenInEveryField`). A loop instead of a regex, so no lint rule
 * against control characters in regexes ever needs silencing. Exported for its tests only; the
 * field rules below are its callers.
 */
export function measureText(
  text: string,
  isForbidden: (codePoint: number) => boolean,
): { readonly length: number; readonly forbiddenCodePoints: readonly number[] } {
  let length = 0;
  // A Set keeps each code point once, in order of first appearance.
  const forbidden = new Set<number>();
  // The string iterator yields whole code points: a valid surrogate pair (an emoji) arrives as
  // one character whose code point is at least U+10000, a lone surrogate as its own character
  // whose code point lies in U+D800–U+DFFF.
  for (const character of text) {
    length += 1;
    // Typed `number | undefined`, but an iterated character is never empty.
    const codePoint = character.codePointAt(0);
    if (codePoint !== undefined && (isForbiddenInEveryField(codePoint) || isForbidden(codePoint))) {
      forbidden.add(codePoint);
    }
  }
  return { length, forbiddenCodePoints: [...forbidden] };
}

/**
 * Checks a cleaned, non-empty text. `invalidCharacters` wins over `tooLong`: the user removes the
 * characters first, so a later `tooLong` describes the text they actually shorten.
 */
function checkTextContent<F extends string>(
  field: F,
  text: string,
  rule: TextRule,
): FieldCheck<string, F> {
  const { length, forbiddenCodePoints } = measureText(text, rule.isForbidden);
  if (forbiddenCodePoints.length > 0) {
    return failed({ field, code: 'invalidCharacters', codePoints: forbiddenCodePoints });
  }
  if (length > rule.maxLength) {
    return failed({ field, code: 'tooLong', max: rule.maxLength, actual: length });
  }
  return passed(text);
}

/**
 * Optional multi-line text: missing or blank becomes `null`; tab, LF, CR and U+2028/2029 are
 * kept unchanged, other control characters, bidi controls and lone surrogates are rejected.
 */
function checkOptionalText<F extends string>(
  field: F,
  value: string | null | undefined,
  rule: TextRule,
): FieldCheck<string | null, F> {
  const text = clean(value ?? '');
  if (text === '') return passed(null);
  return checkTextContent(field, text, rule);
}

function checkIntegerInRange<F extends string>(
  field: F,
  value: number,
  range: IntegerRange,
): FieldCheck<number, F> {
  if (!Number.isInteger(value)) return failed({ field, code: 'notInteger' });
  if (value < range.min || value > range.max) {
    return failed({ field, code: 'outOfRange', min: range.min, max: range.max });
  }
  // JSON and SQLite lose the sign of -0; storing 0 keeps the stored value equal to the checked one.
  return passed(value === 0 ? 0 : value);
}

/**
 * Optional single-line text: cleaned like a name (line breaks and tabs become a space, NFC,
 * trimmed); missing, blank or only line breaks becomes `null`. Then `rule`.
 */
function checkOptionalLine<F extends string>(
  field: F,
  value: string | null | undefined,
  rule: TextRule,
): FieldCheck<string | null, F> {
  const text = cleanName(value ?? '');
  if (text === '') return passed(null);
  return checkTextContent(field, text, rule);
}

/**
 * Rule for every required `name` and `title` field (Property, Floor, Room, Wall; Contact, Device
 * and Document), a single line. Cleaning comes first and its result is what gets
 * measured and stored: each run of whitespace containing a tab or line break (LF, CR, CRLF, VT,
 * FF, NEL) becomes one space, then NFC and trim. Then, in this order: empty is `required`
 * (also a name of only line breaks, and missing values from JavaScript callers); other control
 * characters, U+2028/2029, bidi controls and lone surrogates are `invalidCharacters`; more than
 * 120 code points is `tooLong`.
 */
export function checkName<F extends string>(
  field: F,
  value: string | null | undefined,
): FieldCheck<string, F> {
  const text = cleanName(value ?? '');
  if (text === '') return failed({ field, code: 'required' });
  return checkTextContent(field, text, NAME_RULE);
}

/**
 * Rule for `Annotation.label` and every optional short text of a Contact, Device or Document
 * (company, manufacturer, model, serial number, vendor): an optional name. Cleaned like
 * `checkName`; missing, blank or only line breaks becomes `null`. Otherwise the name rule: no
 * control characters, U+2028/2029, bidi controls or lone surrogates (`invalidCharacters`), at most
 * 120 code points (`tooLong`).
 */
export function checkLabel<F extends string>(
  field: F,
  value: string | null | undefined,
): FieldCheck<string | null, F> {
  return checkOptionalLine(field, value, NAME_RULE);
}

/**
 * Rule for `Contact.phone`: an optional single line of at most `PHONE_MAX_LENGTH` code points,
 * cleaned and limited in its characters like `checkLabel`. Whether it looks like a phone number is
 * not checked: an unusual spelling or a remark next to the number is stored as typed.
 */
export function checkPhone<F extends string>(
  field: F,
  value: string | null | undefined,
): FieldCheck<string | null, F> {
  return checkOptionalLine(field, value, PHONE_RULE);
}

/**
 * Rule for `Contact.email`: an optional single line of at most `EMAIL_MAX_LENGTH` code points,
 * cleaned and limited in its characters like `checkLabel`. Whether it looks like an address is not
 * checked (no `@` needed), and its case is kept.
 */
export function checkEmail<F extends string>(
  field: F,
  value: string | null | undefined,
): FieldCheck<string | null, F> {
  return checkOptionalLine(field, value, EMAIL_RULE);
}

/**
 * Rule for `Contact.website`: an optional single line of at most `WEBSITE_MAX_LENGTH` code points,
 * cleaned and limited in its characters like `checkLabel`. Whether it looks like a web address is
 * not checked: no scheme is needed, added or judged. So the app must not open the stored value
 * unseen; it decides what it opens when the user taps it.
 */
export function checkWebsite<F extends string>(
  field: F,
  value: string | null | undefined,
): FieldCheck<string | null, F> {
  return checkOptionalLine(field, value, WEBSITE_RULE);
}

/**
 * Rule for `Room.notes`, `Photo.note` and the note of a Contact, Device or Document: optional, up
 * to 5,000 code points, multi-line.
 */
export function checkNotes<F extends string>(
  field: F,
  value: string | null | undefined,
): FieldCheck<string | null, F> {
  return checkOptionalText(field, value, NOTES_RULE);
}

/** Rule for `Property.address`: optional free text, up to 200 code points, multi-line. */
export function checkAddress<F extends string>(
  field: F,
  value: string | null | undefined,
): FieldCheck<string | null, F> {
  return checkOptionalText(field, value, ADDRESS_RULE);
}

/**
 * Rule for the ID of the parent entity (`propertyId`, `floorId`, `roomId`): it must contain
 * something besides whitespace. The ID is stored unchanged – no trimming, no format check –
 * because it comes from the ID generator, not from typing.
 */
export function checkParentId<F extends string>(
  field: F,
  value: EntityId | null | undefined,
): FieldCheck<EntityId, F> {
  if (value === undefined || value === null || value.trim() === '') {
    return failed({ field, code: 'required' });
  }
  return passed(value);
}

/**
 * Rule for an optional parent ID (`Photo.roomId`, `Photo.wallId`): missing or `null` becomes
 * `null`; a given value follows `checkParentId`, so a blank one is `required`.
 */
export function checkOptionalParentId<F extends string>(
  field: F,
  value: EntityId | null | undefined,
): FieldCheck<EntityId | null, F> {
  if (value === undefined || value === null) return passed(null);
  return checkParentId(field, value);
}

/** Rule for `sortOrder`: required integer from 0 to `Number.MAX_SAFE_INTEGER`. */
export function checkSortOrder<F extends string>(
  field: F,
  value: number | null | undefined,
): FieldCheck<number, F> {
  if (value === undefined || value === null) return failed({ field, code: 'required' });
  return checkIntegerInRange(field, value, SORT_ORDER_RANGE);
}

/** Rule for `Wall.widthCm` and `Wall.heightCm`: optional whole centimetres from 1 to 10,000. */
export function checkWallDimension<F extends string>(
  field: F,
  value: number | null | undefined,
): FieldCheck<number | null, F> {
  if (value === undefined || value === null) return passed(null);
  return checkIntegerInRange(field, value, WALL_DIMENSION_RANGE_CM);
}

/**
 * Rule for `Photo.widthPx` and `Photo.heightPx`: required integer from 1 to
 * `Number.MAX_SAFE_INTEGER`.
 */
export function checkPixelDimension<F extends string>(
  field: F,
  value: number | null | undefined,
): FieldCheck<number, F> {
  if (value === undefined || value === null) return failed({ field, code: 'required' });
  return checkIntegerInRange(field, value, PIXEL_DIMENSION_RANGE);
}

/**
 * Rule for a moment the user sets (`Photo.takenAt`), ms UTC (ADR-0007): a required integer within
 * ±`TIMESTAMP_LIMIT`, the range of a `Date`. Dates before 1970 pass, e.g. an old scan of the house.
 */
export function checkMoment<F extends string>(
  field: F,
  value: Timestamp | null | undefined,
): FieldCheck<Timestamp, F> {
  if (value === undefined || value === null) return failed({ field, code: 'required' });
  return checkIntegerInRange(field, value, MOMENT_RANGE);
}

/**
 * Runs `check` on a field of a patch only if the patch gives it. `undefined` means "keep the
 * stored value" and passes as `undefined`, so the write helpers leave the column out; `null` is a
 * given value and goes to `check`, which decides whether the field may be cleared.
 */
export function checkIfGiven<V, T, F extends string>(
  value: V | undefined,
  check: (given: V) => FieldCheck<T, F>,
): FieldCheck<T | undefined, F> {
  if (value === undefined) return passed(undefined);
  return check(value);
}

/**
 * Builds the failed `Result` of a factory from its field checks, keeping their order. Call it
 * only when at least one check failed, so the issue list is never empty.
 */
export function validationFailure<F extends string>(
  checks: readonly FieldCheck<unknown, F>[],
): { readonly ok: false; readonly error: ValidationError<F> } {
  const issues = checks.flatMap((check) => (check.ok ? [] : [check.error]));
  return { ok: false, error: { kind: 'validation', issues } };
}
