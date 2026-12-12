import { describe, expect, expectTypeOf, it } from 'vitest';
import type { Clock } from './sync';
import {
  createUuidV7Generator,
  InvalidTimestampError,
  isLowercaseUuidV7,
  RandomValuesNotInPlaceError,
  type RandomValues,
} from './uuid';

const UUID_V7_FORMAT = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const RANDOM_BYTE_LENGTH = 10;
const LARGEST_48_BIT_VALUE = 2 ** 48 - 1;
/** 2026-11-22T12:34:56.789Z, 0x01A20340A095 in hex. */
const TIME_IN_2026 = Date.parse('2026-11-22T12:34:56.789Z');
const PRNG_SEED = 20261122;

/**
 * RFC 9562, Appendix A.6: unix_ts_ms 0x017F22E279B0 (1645557742000 ms, 2022-02-22T19:22:22Z),
 * rand_a 0xCC3 and rand_b 0x18C4DC0C0C07398F give 017f22e2-79b0-7cc3-98c4-dc0c0c07398f.
 *
 * The 10 random bytes become bytes 6-15 of the UUID:
 * - byte 6 = 0x8C = 1000 1100: the high nibble 1000 is replaced by the version 0111; the low
 *   nibble 1100 (C) is the top 4 bits of rand_a. Result 0x7C.
 * - byte 7 = 0xC3: the other 8 bits of rand_a.
 * - byte 8 = 0x58 = 01 011000: the top two bits 01 are replaced by the variant 10; the low six
 *   bits 011000 are the top 6 bits of the 62-bit rand_b (0x18C4... = 00 011000 1100 ...).
 *   Result 0x98 = 10 011000.
 * - bytes 9-15 = C4 DC 0C 0C 07 39 8F: the other 56 bits of rand_b.
 *
 * Every replaced bit is the opposite of the version or variant bit that replaces it, so the test
 * fails if a mask is missing.
 */
const RFC_EXAMPLE = {
  timestamp: 0x017f22e279b0,
  randomBytes: [0x8c, 0xc3, 0x58, 0xc4, 0xdc, 0x0c, 0x0c, 0x07, 0x39, 0x8f],
  uuid: '017f22e2-79b0-7cc3-98c4-dc0c0c07398f',
} as const;

const clockAt = (timestamp: number): Clock => ({ now: () => new Date(timestamp) });

/** Fake source that always hands out the same bytes. */
function fixedRandomValues(values: readonly number[]): RandomValues {
  return (bytes) => {
    bytes.set(values);
    return bytes;
  };
}

/**
 * Seeded xorshift32: reproducible "random" bytes for the many-input test. Test-only; the app
 * supplies cryptographically secure bytes.
 */
function seededRandomValues(seed: number): RandomValues {
  let state = seed;
  return (bytes) => {
    for (let index = 0; index < bytes.length; index += 1) {
      state ^= state << 13;
      state ^= state >>> 17;
      state ^= state << 5;
      bytes[index] = state & 0xff;
    }
    return bytes;
  };
}

/** Reads unix_ts_ms back from the first 48 bits, the first 12 hex digits of the text form. */
const decodeTimestamp = (id: string): number =>
  Number.parseInt(id.slice(0, 8) + id.slice(9, 13), 16);

/** A `Date` whose `getTime` returns any number, also one that a real `Date` cannot hold. */
class DateWithTime extends Date {
  readonly fakeTime: number;

  constructor(fakeTime: number) {
    super(0);
    this.fakeTime = fakeTime;
  }

  override getTime(): number {
    return this.fakeTime;
  }
}

/**
 * Runs `generate` and returns the error of type `errorType` it throws. Fails if it throws anything
 * else or produces an ID.
 */
function errorThrownBy<E extends Error>(
  generate: () => string,
  errorType: new (...args: never[]) => E,
): E {
  try {
    generate();
  } catch (error) {
    if (error instanceof errorType) return error;
    throw error;
  }
  throw new Error(`expected a ${errorType.name}, but an ID was generated`);
}

describe('createUuidV7Generator: layout (RFC 9562, section 5.7)', () => {
  it('produces the example value of RFC 9562, Appendix A.6', () => {
    const generate = createUuidV7Generator({
      clock: clockAt(RFC_EXAMPLE.timestamp),
      randomValues: fixedRandomValues(RFC_EXAMPLE.randomBytes),
    });

    expect(generate()).toBe(RFC_EXAMPLE.uuid);
  });

  it('ignores exactly the random bits that version and variant replace', () => {
    // All 16 values of the high nibble of byte 6 and all 4 values of the top two bits of byte 8,
    // around the rand_a and rand_b bits of the RFC example (low nibble 0xC, low six bits 0x18).
    for (let versionNibble = 0; versionNibble < 16; versionNibble += 1) {
      for (let variantBits = 0; variantBits < 4; variantBits += 1) {
        const randomBytes: number[] = [...RFC_EXAMPLE.randomBytes];
        randomBytes[0] = (versionNibble << 4) | 0x0c;
        randomBytes[2] = (variantBits << 6) | 0x18;
        const generate = createUuidV7Generator({
          clock: clockAt(RFC_EXAMPLE.timestamp),
          randomValues: fixedRandomValues(randomBytes),
        });

        expect(generate()).toBe(RFC_EXAMPLE.uuid);
      }
    }
  });

  it('always has version 7 and variant 10 in lowercase 8-4-4-4-12 form, whatever the bytes', () => {
    const generate = createUuidV7Generator({
      clock: clockAt(TIME_IN_2026),
      randomValues: seededRandomValues(PRNG_SEED),
    });

    const ids = Array.from({ length: 1_000 }, () => generate());

    for (const id of ids) expect(id).toMatch(UUID_V7_FORMAT);
    // The random bits reach the ID: no two of the 1,000 IDs from the same millisecond are equal.
    expect(new Set(ids).size).toBe(ids.length);
  });

  it.each([
    { what: '0, the Unix epoch', timestamp: 0, hex: '00000000-0000' },
    {
      what: '2^48 - 1, the largest 48-bit value',
      timestamp: LARGEST_48_BIT_VALUE,
      hex: 'ffffffff-ffff',
    },
    { what: 'a time in 2026', timestamp: TIME_IN_2026, hex: '01a20340-a095' },
  ])('encodes $what in the first 48 bits', ({ timestamp, hex }) => {
    const generate = createUuidV7Generator({
      clock: clockAt(timestamp),
      randomValues: seededRandomValues(PRNG_SEED),
    });

    const id = generate();

    expect(id.slice(0, 13)).toBe(hex);
    expect(decodeTimestamp(id)).toBe(timestamp);
  });
});

/**
 * Pairs of consecutive milliseconds. In the first five the later one carries into the next byte
 * of the timestamp (0xff -> 0x100, 0xffff -> 0x10000, ... up to 2^40); the last needs no carry.
 */
const CONSECUTIVE_MILLISECONDS = [
  ...[1, 2, 3, 4, 5].map((byteCount) => {
    const earlier = 2 ** (8 * byteCount) - 1;
    return { earlier, later: earlier + 1 };
  }),
  { earlier: TIME_IN_2026, later: TIME_IN_2026 + 1 },
];

describe('createUuidV7Generator: order', () => {
  // The earlier ID gets the largest random bytes and the later one the smallest, so only the
  // timestamp can put them in order.
  it.each(CONSECUTIVE_MILLISECONDS)(
    'sorts an ID from ms $later after one from ms $earlier as a plain string',
    ({ earlier, later }) => {
      const earlierId = createUuidV7Generator({
        clock: clockAt(earlier),
        randomValues: fixedRandomValues(new Array<number>(RANDOM_BYTE_LENGTH).fill(0xff)),
      })();
      const laterId = createUuidV7Generator({
        clock: clockAt(later),
        randomValues: fixedRandomValues(new Array<number>(RANDOM_BYTE_LENGTH).fill(0x00)),
      })();

      expect(earlierId < laterId).toBe(true);
      expect([laterId, earlierId].sort()).toEqual([earlierId, laterId]);
    },
  );

  it('reads the clock for every ID, so IDs from an advancing clock come out sorted', () => {
    const timestamps = [
      0,
      1,
      255,
      256,
      2 ** 32,
      TIME_IN_2026,
      TIME_IN_2026 + 1,
      LARGEST_48_BIT_VALUE,
    ];
    let call = 0;
    // One timestamp per call; an extra call would get NaN and throw.
    const advancingClock: Clock = {
      now: () => {
        const time = timestamps[call] ?? Number.NaN;
        call += 1;
        return new Date(time);
      },
    };
    const generate = createUuidV7Generator({
      clock: advancingClock,
      randomValues: seededRandomValues(PRNG_SEED),
    });

    const ids = timestamps.map(() => generate());

    expect(ids.map(decodeTimestamp)).toEqual(timestamps);
    expect([...ids].sort()).toEqual(ids);
  });
});

describe('createUuidV7Generator: random bytes', () => {
  it('gives the same ID for the same clock and bytes, asking for 10 bytes per ID', () => {
    const requestedLengths: number[] = [];
    const randomValues: RandomValues = (bytes) => {
      requestedLengths.push(bytes.length);
      bytes.fill(0xab);
      return bytes;
    };

    const first = createUuidV7Generator({ clock: clockAt(TIME_IN_2026), randomValues })();
    const second = createUuidV7Generator({ clock: clockAt(TIME_IN_2026), randomValues })();

    expect(first).toBe(second);
    expect(requestedLengths).toEqual([RANDOM_BYTE_LENGTH, RANDOM_BYTE_LENGTH]);
  });

  it('throws RandomValuesNotInPlaceError if the source returns a different array', () => {
    // Like wrapping expo-crypto's getRandomBytes: fresh bytes come back, the given array stays
    // zero. The type rejects such a source (see "RandomValues type"), so the cast stands in for a
    // caller that gets past the compiler.
    const returnsNewArray = ((bytes: Uint8Array) =>
      new Uint8Array(bytes.length).fill(0xff)) as unknown as RandomValues;
    const generate = createUuidV7Generator({
      clock: clockAt(TIME_IN_2026),
      randomValues: returnsNewArray,
    });

    const error = errorThrownBy(generate, RandomValuesNotInPlaceError);

    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('RandomValuesNotInPlaceError');
    expect(error.code).toBe('randomValuesNotInPlace');
  });
});

// Signatures copied from expo-crypto@58.0.8 (build/Crypto.d.ts) and expo-modules-core
// (build/TypedArrays.types.d.ts); home-core must not import them.
type IntBasedTypedArray = Int8Array | Int16Array | Int32Array;
type UintBasedTypedArray = Uint8Array | Uint8ClampedArray | Uint16Array | Uint32Array;
type ExpoGetRandomValues = <T extends IntBasedTypedArray | UintBasedTypedArray>(typedArray: T) => T;
type ExpoGetRandomBytes = (byteCount: number) => Uint8Array;
/** The mis-wiring `(bytes) => getRandomBytes(bytes.length)`: right length, wrong array. */
type WrappedGetRandomBytes = (bytes: Uint8Array) => ReturnType<ExpoGetRandomBytes>;

// Checked by `pnpm typecheck` (tsconfig.test.json), not at runtime: Vitest's expectTypeOf does
// nothing when the test runs.
describe('RandomValues type', () => {
  it('accepts a source that fills the given array and returns it', () => {
    expectTypeOf<ExpoGetRandomValues>().toExtend<RandomValues>();
  });

  it('rejects a source that returns a different array or another element type', () => {
    expectTypeOf<WrappedGetRandomBytes>().not.toExtend<RandomValues>();
    expectTypeOf<(bytes: Uint16Array) => Uint16Array>().not.toExtend<RandomValues>();
  });
});

describe('createUuidV7Generator: invalid clock time', () => {
  it.each([
    { what: 'an invalid Date', date: new Date(Number.NaN), timestamp: Number.NaN },
    { what: 'a time before 1970', date: new Date(-1), timestamp: -1 },
    {
      what: '2^48, one past the largest 48-bit value',
      date: new Date(2 ** 48),
      timestamp: 2 ** 48,
    },
    { what: 'a fraction of a millisecond', date: new DateWithTime(1.5), timestamp: 1.5 },
    {
      what: 'infinity',
      date: new DateWithTime(Number.POSITIVE_INFINITY),
      timestamp: Number.POSITIVE_INFINITY,
    },
  ])(
    'throws InvalidTimestampError for $what before asking for random bytes',
    ({ date, timestamp }) => {
      let randomCalls = 0;
      const generate = createUuidV7Generator({
        clock: { now: () => date },
        randomValues: (bytes) => {
          randomCalls += 1;
          return bytes;
        },
      });

      const error = errorThrownBy(generate, InvalidTimestampError);

      expect(error).toBeInstanceOf(Error);
      expect(error.name).toBe('InvalidTimestampError');
      expect(error.code).toBe('invalidTimestamp');
      expect(error.timestamp).toBe(timestamp);
      expect(randomCalls).toBe(0);
    },
  );
});

describe('isLowercaseUuidV7', () => {
  it('accepts what the generator returns and the RFC 9562 example', () => {
    const generate = createUuidV7Generator({
      clock: { now: () => new Date(TIME_IN_2026) },
      randomValues: (bytes) => bytes.fill(0xff),
    });

    expect(isLowercaseUuidV7(generate())).toBe(true);
    expect(isLowercaseUuidV7('017f22e2-79b0-7cc3-98c4-dc0c0c07398f')).toBe(true);
  });

  it.each([
    ['empty text', ''],
    ['uppercase text', '017F22E2-79B0-7CC3-98C4-DC0C0C07398F'],
    ['a UUID v4', '0b7f2c1e-4d3a-4f6b-9c2d-8e1f0a3b5c7d'],
    ['a wrong variant', '017f22e2-79b0-7cc3-c8c4-dc0c0c07398f'],
    ['no hyphens', '017f22e279b07cc398c4dc0c0c07398f'],
    ['a trailing line break', '017f22e2-79b0-7cc3-98c4-dc0c0c07398f\n'],
    ['a number', 42],
    ['null', null],
  ])('refuses %s', (_case, value) => {
    expect(isLowercaseUuidV7(value)).toBe(false);
  });
});
