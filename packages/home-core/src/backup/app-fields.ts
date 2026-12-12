/**
 * The form of the manifest's `app.id` and `app.version` that this app writes, and that a message
 * may show. Plain ASCII, starting with a letter or digit: no space, control, bidi, invisible or
 * other non-ASCII character can reach a manifest or the UI.
 *
 * Not part of the stored format: the v1 reader accepts any text up to `APP_ID_MAX_LENGTH` and
 * `APP_VERSION_MAX_LENGTH` characters (ADR-0012, section 1), so a backup from another writer still
 * reads, and these patterns can change without a new `format_version`.
 */

import { APP_ID_MAX_LENGTH, APP_VERSION_MAX_LENGTH } from './format';

/**
 * `app.version`: a letter or digit, then letters, digits, `.`, `+` or `-`, at most
 * `APP_VERSION_MAX_LENGTH` (64) characters, such as `1.2.0` or `1.2.0-beta.1+42`. The reader shows
 * only a version of this form in `backup-newer`; the writer writes no other. Loosening it also
 * widens what `backup-newer` shows to the user, so it must still let no space, control, bidi or
 * invisible character through. `app-fields.test.ts` pins it.
 */
export const APP_VERSION_PATTERN = new RegExp(
  `^[0-9A-Za-z][0-9A-Za-z.+-]{0,${APP_VERSION_MAX_LENGTH - 1}}$`,
);

/**
 * `app.id`: a letter or digit, then letters, digits, `.`, `_` or `-`, at most `APP_ID_MAX_LENGTH`
 * (255) characters, such as the bundle identifier `de.nordbriselabs.wallory`. The writer writes no
 * other; no decision reads it (ADR-0012, section 1). `app-fields.test.ts` pins it.
 */
export const APP_ID_PATTERN = new RegExp(`^[0-9A-Za-z][0-9A-Za-z._-]{0,${APP_ID_MAX_LENGTH - 1}}$`);
