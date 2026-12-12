/**
 * Permanent constants of backup format v1 (ADR-0012, section 1).
 *
 * Every value here is part of the stored format: backups written with it must stay readable by
 * every later app version, and the file service writes paths that follow it. Changing a value
 * means a new `format_version` (and, for the path limits, a migration of stored paths) – never an
 * edit in place. `format.test.ts` pins each value so such a change is visible in review.
 */

/** Most `/`-separated segments a stored file path (relative to `files/`) may have. */
export const STORED_FILE_PATH_MAX_SEGMENTS = 8;

/**
 * Most bytes one segment of a stored file path may have. The path rule allows ASCII only, so
 * bytes and characters are the same count.
 */
export const STORED_FILE_PATH_MAX_SEGMENT_BYTES = 100;

/** Most bytes a whole stored file path (relative to `files/`, separators included) may have. */
export const STORED_FILE_PATH_MAX_BYTES = 200;

/**
 * Value of the manifest's `format` field that marks a home backup (ADR-0012, section 2). In every
 * format version, present and future, `format` stays a string with this value and
 * `format_version` a positive safe integer: stage 1 of `readManifest` reads them before it knows
 * the version.
 */
export const BACKUP_FORMAT = 'nordbrise-home-backup';

/** The newest manifest `format_version` this reader knows. Older versions stay readable. */
export const BACKUP_FORMAT_VERSION = 1;

/** Name of the manifest entry; it is always the first entry of the archive (ADR-0012, section 2). */
export const MANIFEST_ENTRY = 'manifest.json';

/** Name of the database entry; it is always the first entry after the manifest. */
export const DATABASE_ENTRY = 'database.sqlite';

/** Prefix of every file entry; the rest of the name is a stored file path. */
export const FILES_PREFIX = 'files/';

/** Most bytes `manifest.json` may have, checked before it is decoded (16 MiB). */
export const MANIFEST_MAX_BYTES = 16 * 1024 * 1024;

/** Most entries (the database plus files, without the manifest) a backup may have. */
export const MAX_ENTRIES = 100_000;

/** Most paths `missing_files` may list. Set by #49: as many as there can be entries. */
export const MAX_MISSING_FILES = 100_000;

/** Most characters of `app.id` (a bundle identifier). */
export const APP_ID_MAX_LENGTH = 255;

/** Most characters of `app.version`. */
export const APP_VERSION_MAX_LENGTH = 64;

/**
 * Bound of `created_at` in both directions, in ms UTC: the range of a JavaScript `Date`, the same
 * constant that bounds every stored ms timestamp (`src/schema/timestamp-columns.ts`, ADR-0012 R6).
 * Lenient on purpose, so a backup from a device with a wrong clock still restores; no decision
 * uses the value.
 */
export { TIMESTAMP_LIMIT } from '../schema/timestamp-columns';

/** Most characters of an entry path: the prefix `files/` plus a stored file path (6 + 200). */
export const ENTRY_PATH_MAX_LENGTH = FILES_PREFIX.length + STORED_FILE_PATH_MAX_BYTES;

/** Length of a SHA-256 digest as lower-case hex. */
export const SHA256_HEX_LENGTH = 64;

/**
 * A SHA-256 digest as the manifest stores it: exactly `SHA256_HEX_LENGTH` lower-case hex
 * characters, no flags. The v1 reader checks every entry's `sha256` with it, and the writer checks
 * every digest with it before it builds any text.
 */
export const SHA256_PATTERN = new RegExp(`^[0-9a-f]{${SHA256_HEX_LENGTH}}$`);
