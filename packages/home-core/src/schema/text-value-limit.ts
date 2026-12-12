/**
 * The rules for every TEXT value the write helpers store, and the checks of a string against
 * them: at most `TEXT_VALUE_MAX_BYTES` in UTF-8 (ADR-0012 R6), no U+0000 and no lone surrogate
 * (founder decisions on #98; R6 does not list these two). For home-core only, like
 * `json-columns.ts`; not exported from `src/index.ts`. The write helpers
 * (`src/store/entity-writes.ts`) refuse a string that breaks one of them before SQL, and the R6
 * storage type check (`src/backup/checks/storage-types.ts`, shared by a backup's B3 (#124) and a
 * restore's R6 (#57)) rejects a larger stored value with the same constant.
 *
 * That check measures the stored bytes in SQL (`length(CAST(column AS BLOB))`) against the constant,
 * never `utf8ByteLength` on strings read back: the bytes in the file are what R6 limits.
 *
 * A string without lone surrogates is valid UTF-16. If it holds no U+0000 either, every driver
 * stores it as the same UTF-8 bytes, and `utf8ByteLength` counts exactly those bytes on
 * better-sqlite3, iOS and Android. Otherwise iOS would cut the text at its first U+0000, and a
 * lone surrogate would be stored as U+FFFD on iOS and better-sqlite3 but in its own three-byte
 * form on Android.
 */

/**
 * Most bytes a TEXT value may take in UTF-8: 1 MiB (ADR-0012 R6).
 *
 * Part of the stored format, so it is never lowered: values up to this size may already be stored
 * on devices and in their backups, and every one of them must stay restorable. Raising it needs a
 * new schema version, like a new enum value (R6), so an older app rejects a backup with larger
 * values as newer. `text-value-limit.test.ts` pins the value so a change is visible in review.
 */
export const TEXT_VALUE_MAX_BYTES = 1024 * 1024;

/**
 * Most UTF-8 bytes one UTF-16 code unit can take. A code unit below U+0800 takes one or two, any
 * other three, and a surrogate pair takes four for its two units. So every code unit takes at
 * least one byte and at most three.
 */
const MAX_UTF8_BYTES_PER_CODE_UNIT = 3;

const LAST_ONE_BYTE_UNIT = 0x7f;
const LAST_TWO_BYTE_UNIT = 0x7ff;
const FIRST_HIGH_SURROGATE = 0xd800;
const LAST_HIGH_SURROGATE = 0xdbff;
const FIRST_LOW_SURROGATE = 0xdc00;
const LAST_LOW_SURROGATE = 0xdfff;
const SURROGATE_PAIR_BYTES = 4;
/** U+0000, as an escape: the source holds no NUL byte. */
const NUL_CHARACTER = '\u0000';

/**
 * True if `text` takes more than `TEXT_VALUE_MAX_BYTES` in UTF-8. Counts without encoding, so it
 * allocates nothing, and reads the string only when its length leaves the answer open: a string
 * longer than the limit is too large, and one of at most a third of it fits, whatever it holds.
 */
export function exceedsTextValueLimit(text: string): boolean {
  if (text.length > TEXT_VALUE_MAX_BYTES) return true;
  if (text.length * MAX_UTF8_BYTES_PER_CODE_UNIT <= TEXT_VALUE_MAX_BYTES) return false;
  return utf8ByteLength(text) > TEXT_VALUE_MAX_BYTES;
}

/**
 * How many bytes `text` takes in UTF-8, counted code unit by code unit. A lone surrogate (no valid
 * UTF-16) counts three bytes, as every driver stores it in three: better-sqlite3 and iOS as
 * U+FFFD, Android as the surrogate's own three-byte form (e.g. `ED A0 80`, #98). The write helpers
 * refuse such a string anyway, but they check its size first.
 *
 * Not to be confused with `strictUtf8ByteLength` in `src/backup/utf8.ts`, which sizes what the
 * backup's `encodeUtf8` writes and refuses a lone surrogate instead of counting it.
 */
export function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let index = 0; index < text.length; index += 1) {
    const unit = text.charCodeAt(index);
    if (unit <= LAST_ONE_BYTE_UNIT) {
      bytes += 1;
    } else if (unit <= LAST_TWO_BYTE_UNIT) {
      bytes += 2;
    } else if (isHighSurrogate(unit) && isLowSurrogate(text.charCodeAt(index + 1))) {
      bytes += SURROGATE_PAIR_BYTES;
      index += 1;
    } else {
      bytes += MAX_UTF8_BYTES_PER_CODE_UNIT;
    }
  }
  return bytes;
}

/**
 * True if `text` holds U+0000 anywhere. expo-sqlite on iOS binds text with length -1
 * (`ios/SQLiteBindValue.swift`), so SQLite would store it cut at its first U+0000, while Android
 * and better-sqlite3 store all of it (#98).
 */
export function containsNulCharacter(text: string): boolean {
  return text.includes(NUL_CHARACTER);
}

/**
 * True if `text` holds a lone surrogate: a high surrogate without a low one right after it, or a
 * low one without a high one right before it. Such a string is no valid UTF-16, and the drivers
 * store it as different bytes: better-sqlite3 and iOS as U+FFFD, Android in the surrogate's own
 * three-byte form, which is no valid UTF-8 (e.g. `ED A0 80`, #98). A valid pair, such as an emoji,
 * is no lone surrogate.
 */
export function containsLoneSurrogate(text: string): boolean {
  for (let index = 0; index < text.length; index += 1) {
    const unit = text.charCodeAt(index);
    if (isHighSurrogate(unit) && isLowSurrogate(text.charCodeAt(index + 1))) {
      index += 1;
    } else if (isSurrogate(unit)) {
      return true;
    }
  }
  return false;
}

function isSurrogate(unit: number): boolean {
  return unit >= FIRST_HIGH_SURROGATE && unit <= LAST_LOW_SURROGATE;
}

function isHighSurrogate(unit: number): boolean {
  return unit >= FIRST_HIGH_SURROGATE && unit <= LAST_HIGH_SURROGATE;
}

/** False for `NaN`, which `charCodeAt` returns past the end of the string. */
function isLowSurrogate(unit: number): boolean {
  return unit >= FIRST_LOW_SURROGATE && unit <= LAST_LOW_SURROGATE;
}
