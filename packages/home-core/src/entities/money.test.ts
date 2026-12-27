import { describe, expect, it } from 'vitest';
import {
  AMOUNT_CENTS_LIMIT,
  checkAmountCents,
  checkCurrency,
  checkOptionalAmountCents,
  CURRENCIES,
  type Currency,
} from './money';

const outOfRange = {
  ok: false,
  error: {
    field: 'amountCents',
    code: 'outOfRange',
    min: -100_000_000_000,
    max: 100_000_000_000,
  },
};
const notInteger = { ok: false, error: { field: 'amountCents', code: 'notInteger' } };

describe('checkAmountCents', () => {
  it('has a limit of one billion euros in cents', () => {
    expect(AMOUNT_CENTS_LIMIT).toBe(100_000_000_000);
    expect(Number.isSafeInteger(AMOUNT_CENTS_LIMIT)).toBe(true);
  });

  it.each([0, 1, -1, 1250, -1250, 100_000_000_000, -100_000_000_000])(
    'accepts %d whole cents',
    (cents) => {
      expect(checkAmountCents('amountCents', cents)).toEqual({ ok: true, value: cents });
    },
  );

  it('accepts a negative amount: a credit note', () => {
    expect(checkAmountCents('amountCents', -4999)).toEqual({ ok: true, value: -4999 });
  });

  it.each([100_000_000_001, -100_000_000_001, Number.MAX_SAFE_INTEGER, -Number.MAX_VALUE])(
    'reports %d as out of range, with both limits',
    (cents) => {
      expect(checkAmountCents('amountCents', cents)).toEqual(outOfRange);
    },
  );

  it('reports an infinite amount as out of range', () => {
    expect(checkAmountCents('amountCents', Number.POSITIVE_INFINITY)).toEqual(outOfRange);
    expect(checkAmountCents('amountCents', Number.NEGATIVE_INFINITY)).toEqual(outOfRange);
  });

  it.each([12.5, -0.01, 0.1 + 0.2, 99_999_999_999.5, 100_000_000_000.5, Number.NaN])(
    'reports %d as not a whole number of cents',
    (cents) => {
      expect(checkAmountCents('amountCents', cents)).toEqual(notInteger);
    },
  );

  it('turns -0 into 0', () => {
    const check = checkAmountCents('amountCents', -0);
    expect(check.ok && Object.is(check.value, 0)).toBe(true);
  });

  it.each([null, undefined])('reports %j as required', (value) => {
    expect(checkAmountCents('amountCents', value)).toEqual({
      ok: false,
      error: { field: 'amountCents', code: 'required' },
    });
  });

  it('throws a TypeError for a non-number from an untyped caller', () => {
    expect(() => checkAmountCents('amountCents', '1250' as unknown as number)).toThrow(TypeError);
    expect(() => checkOptionalAmountCents('amountCents', 12n as unknown as number)).toThrow(
      TypeError,
    );
  });
});

describe('checkOptionalAmountCents', () => {
  it.each([null, undefined])('turns %j into null', (value) => {
    expect(checkOptionalAmountCents('amountCents', value)).toEqual({ ok: true, value: null });
  });

  it('follows checkAmountCents for a given amount', () => {
    expect(checkOptionalAmountCents('amountCents', -1250)).toEqual({ ok: true, value: -1250 });
    expect(checkOptionalAmountCents('amountCents', 12.5)).toEqual(notInteger);
    expect(checkOptionalAmountCents('amountCents', 100_000_000_001)).toEqual(outOfRange);
    const zero = checkOptionalAmountCents('amountCents', -0);
    expect(zero.ok && Object.is(zero.value, 0)).toBe(true);
  });
});

describe('checkCurrency', () => {
  it.each([...CURRENCIES])('accepts %s', (currency) => {
    expect(checkCurrency('currency', currency)).toEqual({ ok: true, value: currency });
  });

  it.each(['CHF', 'USD', 'eur', 'Eur', ' EUR', 'EUR ', 'EURO', '', '\u20ac'])(
    'reports %j as an unknown value, with the allowed ones',
    (value) => {
      expect(checkCurrency('currency', value as Currency)).toEqual({
        ok: false,
        error: { field: 'currency', code: 'unknownValue', allowed: ['EUR'] },
      });
    },
  );

  it.each([null, undefined])('reports %j as required', (value) => {
    expect(checkCurrency('currency', value)).toEqual({
      ok: false,
      error: { field: 'currency', code: 'required' },
    });
  });

  it('never accepts a name every object has', () => {
    for (const name of ['constructor', 'toString', 'length', '0']) {
      expect(checkCurrency('currency', name as Currency).ok).toBe(false);
    }
  });

  it('throws a TypeError for a non-string from an untyped caller', () => {
    expect(() => checkCurrency('currency', 978 as unknown as Currency)).toThrow(TypeError);
  });
});
