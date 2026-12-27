import type { FieldCheck } from './validation';

/**
 * The stored values of every `currency` column, next to an amount in cents (spec → "Field types
 * and conventions"; D4 on #40): `document.currency` and `event.currency`. v1.0 knows EUR only,
 * which is also the column default.
 *
 * ISO 4217 codes in upper case: the one documented exception to lower-case enum values, because
 * #40 fixed the stored default as `'EUR'`. An enum rather than free text, so an older app meets a
 * new currency as an unknown value (ADR-0011, point 10) instead of showing a CHF amount as EUR. A
 * new code is only ever added, never renamed or removed, and comes with a migration. Frozen, so no
 * caller can change the list the enum checks rely on.
 */
export const CURRENCIES = Object.freeze(['EUR'] as const);

/** One of `CURRENCIES`. */
export type Currency = (typeof CURRENCIES)[number];

/**
 * The largest amount a field accepts, in cents and in both directions: 100,000,000,000 cents, one
 * billion euros. Far above any invoice of a house and far below `Number.MAX_SAFE_INTEGER`, so a
 * sum of many amounts stays an exact integer.
 */
export const AMOUNT_CENTS_LIMIT = 100_000_000_000;

/**
 * Rule for a required amount in cents (`amount_cents`, `cost_cents`): a whole number within
 * ±`AMOUNT_CENTS_LIMIT`. A negative amount is a credit note or refund. Missing or `null` is
 * `required`; a fraction or `NaN` is `notInteger`; anything beyond the limit, also ±`Infinity`, is
 * `outOfRange`. `-0` becomes `0`, because JSON and SQLite lose its sign. Turning typed input such
 * as "12,50" into cents is the app's job.
 */
export function checkAmountCents<F extends string>(
  field: F,
  value: number | null | undefined,
): FieldCheck<number, F> {
  if (value === undefined || value === null) {
    return { ok: false, error: { field, code: 'required' } };
  }
  if (typeof value !== 'number') {
    // Only an untyped caller gets here: a bug, not user input (see `ValidationError`).
    throw new TypeError('An amount in cents must be a number');
  }
  // ±Infinity is no integer either, but "too large" is what the user can act on.
  const isInfinite = value === Number.POSITIVE_INFINITY || value === Number.NEGATIVE_INFINITY;
  if (!isInfinite && !Number.isInteger(value)) {
    return { ok: false, error: { field, code: 'notInteger' } };
  }
  if (value < -AMOUNT_CENTS_LIMIT || value > AMOUNT_CENTS_LIMIT) {
    return {
      ok: false,
      error: { field, code: 'outOfRange', min: -AMOUNT_CENTS_LIMIT, max: AMOUNT_CENTS_LIMIT },
    };
  }
  return { ok: true, value: value === 0 ? 0 : value };
}

/** Rule for an optional amount in cents: missing or `null` becomes `null`, else as above. */
export function checkOptionalAmountCents<F extends string>(
  field: F,
  value: number | null | undefined,
): FieldCheck<number | null, F> {
  if (value === undefined || value === null) return { ok: true, value: null };
  return checkAmountCents(field, value);
}

/**
 * Rule for `currency`: exactly one of `CURRENCIES`, in its stored spelling (`'eur'` is not
 * `'EUR'`). Missing or `null` is `required`; any other text is `unknownValue` with the allowed
 * codes. The typed API only lets a `Currency` in, so the issue is for input that arrives untyped
 * (a form value, a later import).
 */
export function checkCurrency<F extends string>(
  field: F,
  value: Currency | null | undefined,
): FieldCheck<Currency, F> {
  if (value === undefined || value === null) {
    return { ok: false, error: { field, code: 'required' } };
  }
  if (typeof value !== 'string') {
    // Only an untyped caller gets here: a bug, not user input (see `ValidationError`).
    throw new TypeError('A currency must be a string');
  }
  if (!CURRENCIES.includes(value)) {
    return { ok: false, error: { field, code: 'unknownValue', allowed: [...CURRENCIES] } };
  }
  return { ok: true, value };
}
