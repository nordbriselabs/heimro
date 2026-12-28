import { describe, expect, it } from '@jest/globals';

import { parseAmountText, textOfAmount } from '../../../features/documents/amount-text';

const NBSP = '\u00A0';
const MINUS = '\u2212';

describe('parseAmountText', () => {
  it.each([
    ['12', 1200],
    ['0', 0],
    ['0,05', 5],
    ['12,5', 1250],
    ['12,50', 1250],
    [' 12,50 ', 1250],
    ['1234,56', 123456],
    ['1.234,56', 123456],
    ['1.234.567', 123456700],
    ['12.345.678,90', 1234567890],
    ['12,50 €', 1250],
    [`12,50${NBSP}€`, 1250],
    ['12,50 EUR', 1250],
    ['-12,50', -1250],
    [`${MINUS}1.234,56`, -123456],
    // The largest cent amounts stay exact.
    ['999.999.999,99', 99999999999],
  ])('reads "%s"', (text, cents) => {
    expect(parseAmountText(text)).toEqual({ ok: true, cents });
  });

  it('reads a blank text as no amount', () => {
    expect(parseAmountText('  ')).toEqual({ ok: true, cents: null });
  });

  // Each means another amount in another country's notation, or to a user without a comma key.
  it.each(['1.234', '1,234', '-1.234', '12.50', '12.5', '0.50', '1,234.56', '1,234,567.8'])(
    'refuses "%s" as ambiguous instead of guessing',
    (text) => {
      expect(parseAmountText(text)).toEqual({ ok: false, problem: 'ambiguous' });
    },
  );

  it.each([
    'zwölf',
    '€',
    '-',
    '12,',
    ',50',
    '12,345,6',
    '1234,567',
    '0,125',
    '12.34.56',
    '1.23,45',
    '1 234,56',
    '12,50 $',
    '1e3',
    '--5',
  ])('refuses "%s" as unreadable', (text) => {
    expect(parseAmountText(text)).toEqual({ ok: false, problem: 'unreadable' });
  });
});

describe('textOfAmount', () => {
  it.each([
    [null, ''],
    [0, '0,00'],
    [5, '0,05'],
    [1250, '12,50'],
    [123456, '1234,56'],
    [-5, '-0,05'],
    [-123456, '-1234,56'],
    [100_000_000_000, '1000000000,00'],
  ])('writes %p as the user would type it, and reads it back', (cents, text) => {
    expect(textOfAmount(cents)).toBe(text);
    expect(parseAmountText(text)).toEqual({ ok: true, cents });
  });
});
