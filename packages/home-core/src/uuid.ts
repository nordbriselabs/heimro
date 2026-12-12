/**
 * UUID version 7 (RFC 9562, section 5.7), the ID format of every entity (ADR-0007).
 *
 * The 16 bytes, most significant first:
 *
 * - bytes 0-5: `unix_ts_ms`, Unix epoch milliseconds as 48 bits, big-endian;
 * - byte 6: version `0111` in the high nibble, then the top 4 bits of `rand_a`;
 * - byte 7: the other 8 bits of `rand_a` (12 bits in total);
 * - byte 8: variant `10` in the top two bits, then the top 6 bits of `rand_b`;
 * - bytes 9-15: the other 56 bits of `rand_b` (62 bits in total).
 *
 * That leaves 12 + 62 = 74 random bits. The text form is lowercase hex in groups of 8-4-4-4-12.
 */

import type { Clock, IdGenerator } from './sync';

/**
 * Source of cryptographically secure random bytes, supplied by the app (ADR-0007). It must fill
 * the given array in place and return that same array: the Web Crypto `getRandomValues` contract,
 * which `expo-crypto`'s `getRandomValues` follows, so that function can be passed as it is.
 *
 * Do not wrap `expo-crypto`'s `getRandomBytes(n)`: it returns a new array, so the given one would
 * stay zero and IDs from the same millisecond would collide. The generic signature makes the
 * compiler reject such a function, and the generator throws `RandomValuesNotInPlaceError` if one
 * gets through anyway (a cast, an untyped caller).
 *
 * The generator calls it without a `this`, so Web Crypto's method needs binding first. Uniqueness
 * across devices rests on these bytes: never back it with `Math.random`.
 */
export type RandomValues = <T extends Uint8Array>(bytes: T) => T;

/** What `createUuidV7Generator` needs; both are platform things the app injects. */
export interface UuidV7Deps {
  readonly clock: Clock;
  readonly randomValues: RandomValues;
}

/**
 * The clock returned a time that a UUID v7 cannot hold: not a whole number of milliseconds from 0
 * to 2^48 - 1 (1970 to the year 10889), e.g. an invalid `Date`. This is a programmer or platform
 * error, not user input, so it is thrown and stays out of the public API until a caller has to
 * handle it. `message` is for logs only; `code` and `timestamp` carry the data.
 */
export class InvalidTimestampError extends Error {
  override readonly name = 'InvalidTimestampError';
  readonly code = 'invalidTimestamp';
  /** The rejected value of `clock.now().getTime()`. */
  readonly timestamp: number;

  constructor(timestamp: number) {
    super(`UUID v7 needs whole milliseconds from 0 to 2^48 - 1, the clock returned ${timestamp}`);
    this.timestamp = timestamp;
  }
}

/**
 * The injected `randomValues` returned a different array than the one it was given, so the given
 * one was probably never filled and the ID would carry no randomness. A wiring error, not user
 * input; like `InvalidTimestampError` it is thrown and stays out of the public API. `message` is
 * for logs only.
 */
export class RandomValuesNotInPlaceError extends Error {
  override readonly name = 'RandomValuesNotInPlaceError';
  readonly code = 'randomValuesNotInPlace';

  constructor() {
    super('randomValues must fill the given array in place and return that same array');
  }
}

const UUID_BYTE_LENGTH = 16;
const TIMESTAMP_BYTE_LENGTH = 6;
/** Bytes 6-15. Version and variant then replace 6 of these 80 bits, leaving 74 random ones. */
const RANDOM_BYTE_LENGTH = UUID_BYTE_LENGTH - TIMESTAMP_BYTE_LENGTH;
/** The first value that no longer fits into the 48-bit `unix_ts_ms` field. */
const UUID_V7_TIMESTAMP_LIMIT = 2 ** 48;
const TWO_TO_THE_32 = 2 ** 32;

const VERSION_BYTE_INDEX = 6;
/** Version 7 as the high nibble: `0111 xxxx`. */
const VERSION_7_BITS = 0x70;
/** The low nibble of byte 6, the top 4 bits of `rand_a`. */
const RAND_A_TOP_BITS = 0x0f;

const VARIANT_BYTE_INDEX = 8;
/** The RFC 9562 variant as the top two bits: `10xx xxxx`. */
const VARIANT_BITS = 0x80;
/** The low six bits of byte 8, the top 6 bits of `rand_b`. */
const RAND_B_TOP_BITS = 0x3f;

const HEX_RADIX = 16;

/** Lowercase UUID v7 text: version nibble `7`, variant `10` (RFC 9562, sections 4 and 5.7). */
const LOWERCASE_UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/**
 * True if `value` is a UUID v7 in the lowercase text form `createUuidV7Generator` returns: the
 * form of every entity ID and of the device ID (ADR-0007). Internal; `src/index.ts` does not
 * export it.
 */
export function isLowercaseUuidV7(value: unknown): value is string {
  return typeof value === 'string' && LOWERCASE_UUID_V7.test(value);
}

/** Rejects every time that does not fit into `unix_ts_ms` instead of writing a wrong ID. */
function readTimestamp(clock: Clock): number {
  const timestamp = clock.now().getTime();
  // `Number.isInteger` also rejects `NaN`, the time of an invalid `Date`, and infinities.
  if (!Number.isInteger(timestamp) || timestamp < 0 || timestamp >= UUID_V7_TIMESTAMP_LIMIT) {
    throw new InvalidTimestampError(timestamp);
  }
  return timestamp;
}

/** Puts timestamp, random bytes, version and variant into the 16 bytes of the layout above. */
function layoutUuidV7(timestamp: number, randomBytes: Uint8Array): Uint8Array {
  const bytes = new Uint8Array(UUID_BYTE_LENGTH);
  bytes.set(randomBytes, TIMESTAMP_BYTE_LENGTH);
  // DataView writes big-endian unless told otherwise, the byte order RFC 9562 uses. The 48 bits
  // go in as the high 16 and the low 32 because JS bitwise operators only work on 32 bits;
  // division and remainder are exact for integers of this size.
  const view = new DataView(bytes.buffer);
  view.setUint16(0, Math.floor(timestamp / TWO_TO_THE_32));
  view.setUint32(2, timestamp % TWO_TO_THE_32);
  view.setUint8(
    VERSION_BYTE_INDEX,
    (view.getUint8(VERSION_BYTE_INDEX) & RAND_A_TOP_BITS) | VERSION_7_BITS,
  );
  view.setUint8(
    VARIANT_BYTE_INDEX,
    (view.getUint8(VARIANT_BYTE_INDEX) & RAND_B_TOP_BITS) | VARIANT_BITS,
  );
  return bytes;
}

const toHex = (byte: number): string => byte.toString(HEX_RADIX).padStart(2, '0');

/** The text form of RFC 9562, section 4: lowercase hex digits in groups of 8-4-4-4-12. */
function formatUuid(bytes: Uint8Array): string {
  const hex = Array.from(bytes, toHex).join('');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join('-');
}

/**
 * Creates the `IdGenerator` for `SyncDeps.newId`. Every call reads the clock, asks `randomValues`
 * for 10 fresh bytes and returns a new UUID v7, e.g. `017f22e2-79b0-7cc3-98c4-dc0c0c07398f`.
 *
 * IDs from different milliseconds sort by creation time as plain strings. IDs from the same
 * millisecond are unique through their 74 random bits, but their order is random: there is no
 * counter within a millisecond, which RFC 9562 (section 6.2) makes optional and ADR-0007 does not
 * need. The order is also only as good as the device clock, which can jump back (ADR-0007).
 *
 * @throws InvalidTimestampError if the clock's time does not fit; `randomValues` is not called
 * then, because the clock is checked first.
 * @throws RandomValuesNotInPlaceError if `randomValues` returns a different array than it was
 * given.
 */
export function createUuidV7Generator(deps: UuidV7Deps): IdGenerator {
  const { clock, randomValues } = deps;
  return () => {
    const timestamp = readTimestamp(clock);
    const randomBytes = new Uint8Array(RANDOM_BYTE_LENGTH);
    // The type already demands the same array back; this also catches casts and untyped callers.
    // A correct source (expo-crypto, Web Crypto) always returns the array it was given.
    if (randomValues(randomBytes) !== randomBytes) throw new RandomValuesNotInPlaceError();
    return formatUuid(layoutUuidV7(timestamp, randomBytes));
  };
}
