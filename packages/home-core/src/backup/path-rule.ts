/**
 * The path rule for stored file paths and the naming rule for the columns that hold them
 * (ADR-0012, section 1; amendment 5 to ADR-0011 point 8).
 *
 * A stored file path is relative to `files/`. One rule for every place a path comes from or goes
 * to – a file path column on write, a manifest path, a ZIP entry name, a staged row – so a path
 * that is valid on one device is valid on every device and file system, and a crafted backup
 * cannot name a file outside `files/`.
 */

import {
  STORED_FILE_PATH_MAX_BYTES,
  STORED_FILE_PATH_MAX_SEGMENT_BYTES,
  STORED_FILE_PATH_MAX_SEGMENTS,
} from './format';

/** The naming rule: a file path column is named `file_path`, or its name ends in `_file_path`. */
const FILE_PATH_COLUMN_NAME = 'file_path';
const FILE_PATH_COLUMN_SUFFIX = `_${FILE_PATH_COLUMN_NAME}`;

const SEGMENT_SEPARATOR = '/';

/**
 * One segment: starts with a lower-case ASCII letter or digit, then lower-case letters, digits,
 * `.`, `_` or `-`. Starting with a letter or digit rules out `.`, `..` and hidden files. ASCII
 * only, so no two paths differ only in case or Unicode normalisation, and the length in UTF-16
 * code units equals the length in bytes.
 */
const SEGMENT_PATTERN = new RegExp(
  `^[a-z0-9][a-z0-9._-]{0,${STORED_FILE_PATH_MAX_SEGMENT_BYTES - 1}}$`,
);

/**
 * Whether `value` is a valid stored file path: 1–8 segments joined by `/`, each 1–100 bytes of
 * `a-z`, `0-9`, `.`, `_`, `-` starting with a letter or digit, at most 200 bytes in total.
 * Anything that is not a string is not a path.
 *
 * Windows reserved names (`con`, `nul.jpg`) and trailing dots are allowed on purpose: the reader
 * never writes outside the app sandbox, no OS unzip runs, and the writer (the M2 file service)
 * generates only `<kind>/<uuidv7>.<ext>` names. Tightening the rule later would be a backup format
 * change.
 *
 * @example isStoredFilePath('photo/0194f3a2-7c1e-7abc-8def-0123456789ab.jpg') // true
 * @example isStoredFilePath('photo/../home.db') // false
 */
export function isStoredFilePath(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  // Checked before splitting, so an over-long input is rejected without further work.
  if (value.length > STORED_FILE_PATH_MAX_BYTES) return false;

  const segments = value.split(SEGMENT_SEPARATOR);
  if (segments.length > STORED_FILE_PATH_MAX_SEGMENTS) return false;
  return segments.every((segment) => SEGMENT_PATTERN.test(segment));
}

/**
 * Whether the column `name` (its SQLite name) holds a stored file path, by the naming rule of
 * ADR-0012 §1: it is `file_path` or ends in `_file_path`. No other column holds one, so whoever
 * needs the file path columns – the write helpers, the backup snapshot, the orphan cleanup and the
 * purge – finds them with this function in the schema it reads, never in a list of columns.
 *
 * ASCII case-insensitive, as SQLite compares identifiers (`asciiLowerCase`): `File_Path` names
 * the same column as `file_path`, so a schema that spells it so still has its files found. Our
 * own stored names are snake_case anyway (`src/schema/schema.test.ts`).
 *
 * @example isFilePathColumnName('file_path') // true
 * @example isFilePathColumnName('Thumbnail_File_Path') // true
 * @example isFilePathColumnName('file_path_note') // false
 */
export function isFilePathColumnName(name: string): boolean {
  const folded = asciiLowerCase(name);
  return folded === FILE_PATH_COLUMN_NAME || folded.endsWith(FILE_PATH_COLUMN_SUFFIX);
}

/** The ASCII capital letters, the only characters SQLite folds when it compares names. */
const ASCII_CAPITAL = /[A-Z]/g;

/** How far a lower-case ASCII letter lies above its capital (`a` minus `A`). */
const ASCII_CASE_DISTANCE = 0x20;

/**
 * `text` with `A`–`Z` turned into `a`–`z` and every other character kept, as SQLite folds names
 * and keywords when it compares them (`sqlite3UpperToLower`). Unlike `toLowerCase`, it never folds
 * a non-ASCII character (the Kelvin sign U+212A stays), so it matches exactly what SQLite matches.
 *
 * @example asciiLowerCase('CREATE vIRTUAL Table') // 'create virtual table'
 */
export function asciiLowerCase(text: string): string {
  return text.replace(ASCII_CAPITAL, (capital) =>
    String.fromCharCode(capital.charCodeAt(0) + ASCII_CASE_DISTANCE),
  );
}
