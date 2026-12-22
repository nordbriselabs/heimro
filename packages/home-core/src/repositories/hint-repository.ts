/**
 * Which one-time hints the user has closed on this device, stored in `device_local` (ADR-0011,
 * point 9). A state of the device, not a preference: a backup copies the rows, but a restore keeps
 * the device's own (ADR-0012 R7), so on a new device a hint appears once more.
 *
 * Format of each key, permanent like the keys: exactly the text `1` for "seen". No row means "not
 * seen", and so does every other stored value, without an error; the next `markSeen` replaces it.
 */
import { eq } from 'drizzle-orm';
import { deviceLocal } from '../schema/device-local';
import { writeFailed } from '../store/write-error';
import type { RepositoryContext } from './context';
import { readRows } from './reads';

/**
 * The `device_local` keys of the hints. Permanent: never renamed, never given another meaning, and
 * never holding an ID, a path or other user data.
 * - `hint_seen.overlay_photo_tip`: the tip to take shell photos head-on (#258)
 * - `hint_seen.first_drawing`: the notice before the first drawing (#226)
 */
export const HINT_KEYS = Object.freeze([
  'hint_seen.overlay_photo_tip',
  'hint_seen.first_drawing',
] as const);

/** The key of a hint. */
export type HintKey = (typeof HINT_KEYS)[number];

/** The stored value for "seen". */
const SEEN = '1';

/**
 * A key that is not in `HINT_KEYS`, such as `device_id`, which a mark would overwrite. A programmer
 * error: thrown before any SQL and kept out of the public API. `message` does not hold the key.
 */
export class UnknownHintKeyError extends Error {
  override readonly name = 'UnknownHintKeyError';
  readonly code = 'unknownHintKey';

  constructor() {
    super('the key is not in HINT_KEYS');
  }
}

/** Remembers on this device which one-time hints the user has closed. */
export interface HintRepository {
  /**
   * True if the hint `key` was marked as seen on this device.
   *
   * @throws {UnknownHintKeyError} before any SQL, for a key that is not in `HINT_KEYS`.
   * @throws {DatabaseError} `read-failed` with `entity` null if the driver throws.
   */
  isSeen(key: HintKey): boolean;

  /**
   * Marks the hint `key` as seen; doing it again changes nothing. One upsert, which SQLite commits
   * on its own; nothing goes into `change_log`, since `device_local` is never logged or synced.
   *
   * @throws {UnknownHintKeyError} before any SQL, for a key that is not in `HINT_KEYS`.
   * @throws {DatabaseError} `write-failed` with step `statement` and `entity` null if the driver
   *   throws; what was stored is unchanged.
   */
  markSeen(key: HintKey): void;
}

/** The hint repository over the `device_local` table of `context.db`. */
export function createHintRepository({ db }: RepositoryContext): HintRepository {
  return {
    isSeen(key) {
      requireHintKey(key);
      const [row] = readRows(null, () =>
        db
          .select({ value: deviceLocal.value })
          .from(deviceLocal)
          .where(eq(deviceLocal.key, key))
          .all(),
      );
      return row?.value === SEEN;
    },

    markSeen(key) {
      requireHintKey(key);
      try {
        db.insert(deviceLocal)
          .values({ key, value: SEEN })
          .onConflictDoUpdate({ target: deviceLocal.key, set: { value: SEEN } })
          .run();
      } catch (error) {
        throw writeFailed({ step: 'statement', entity: null, error });
      }
    },
  };
}

/** Refuses at runtime what the type refuses, since an untyped caller could reach other keys. */
function requireHintKey(key: HintKey): void {
  if (!HINT_KEYS.includes(key)) throw new UnknownHintKeyError();
}
