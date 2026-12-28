/**
 * An amount of money typed the German way (#475): "12,50" or "1.234,56", in euros. The text is the
 * user's input, never a formatted string of the app (ADR-0009 forbids parsing those):
 * `textOfAmount` writes the digits itself, so what a form starts with always reads as the same
 * amount. A text that means another amount in another notation, such as "1.234" or "12.50", is
 * refused and never guessed. Whether the amount is in range is `home-core`'s check, which the
 * caller runs on the result.
 */

/** What `parseAmountText` read: the amount in cents (null for a blank text), or why it cannot. */
export type AmountParse =
  | { readonly ok: true; readonly cents: number | null }
  /** `ambiguous`: a point or comma could separate the cents as well as the thousands. */
  | { readonly ok: false; readonly problem: 'unreadable' | 'ambiguous' };

/** A minus (hyphen or minus sign) and the currency around the digits; both may be left out. */
const SIGNED = /^([-\u2212]?)\s*([0-9.,]+)\s*(?:€|EUR)?$/;

/** Euros without points, or in groups of three; then up to two digits of cents after a comma. */
const GERMAN_AMOUNT = /^([0-9]+|[1-9][0-9]{0,2}(?:\.[0-9]{3})+)(?:,([0-9]{1,2}))?$/;

/** Every other notation that does read as an amount, just not as one alone. */
const AMBIGUOUS: readonly RegExp[] = [
  /^[1-9][0-9]{0,2}[.,][0-9]{3}$/,
  /^[0-9]+\.[0-9]{1,2}$/,
  /^[1-9][0-9]{0,2}(?:,[0-9]{3})+\.[0-9]{1,2}$/,
];

const CENTS_DIGITS = 2;

/** Reads the amount the user typed. Spaces around it and a "€" or "EUR" after it are ignored. */
export function parseAmountText(text: string): AmountParse {
  const trimmed = text.trim();
  if (trimmed === '') return { ok: true, cents: null };
  const signed = SIGNED.exec(trimmed);
  if (signed === null) return { ok: false, problem: 'unreadable' };
  const [, minus = '', digits = ''] = signed;
  if (AMBIGUOUS.some((notation) => notation.test(digits))) {
    return { ok: false, problem: 'ambiguous' };
  }
  const match = GERMAN_AMOUNT.exec(digits);
  if (match === null) return { ok: false, problem: 'unreadable' };
  const [, euros = '', decimals = ''] = match;
  // Joined as digits, never multiplied: 0.29 * 100 is no whole number.
  const cents = Number(euros.replaceAll('.', '') + decimals.padEnd(CENTS_DIGITS, '0'));
  return { ok: true, cents: minus === '' || cents === 0 ? cents : -cents };
}

/** The stored amount as the user would type it, "" for none. */
export function textOfAmount(cents: number | null): string {
  if (cents === null) return '';
  const digits = String(Math.abs(cents)).padStart(CENTS_DIGITS + 1, '0');
  const split = digits.length - CENTS_DIGITS;
  return `${cents < 0 ? '-' : ''}${digits.slice(0, split)},${digits.slice(split)}`;
}
