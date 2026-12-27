/**
 * Rules for calendar days: a day without a time, stored as TEXT `YYYY-MM-DD` (spec → "Field types
 * and conventions"), e.g. `document.date`, `document.warranty_until`, `device.installed_at`.
 *
 * Everything here works on the digits alone: no `Date`, no time zone, no clock. A day the user
 * picked is the same day on every device, and a check gives the same answer whenever and wherever
 * it runs. Internal like the other field rules (`./validation.ts`): the factories use them, the
 * app only sees the issues.
 */

import type { FieldCheck } from './validation';

const YEAR_MIN = 1800;
const YEAR_MAX = 2200;
/**
 * The first and the last day a field accepts. The years 1800 to 2200 hold every date of a house
 * and its papers (an old building's year, a long warranty) and keep a typing slip such as
 * `0202-07-01` or `20270-…` out of the data.
 */
export const CALENDAR_DAY_MIN = `${YEAR_MIN}-01-01`;
export const CALENDAR_DAY_MAX = `${YEAR_MAX}-12-31`;

/**
 * Exactly four, two and two ASCII digits joined by `-`. `[0-9]` and not `\d`, so the pattern
 * never depends on a flag; no `m` flag, so `$` is the end of the text and a trailing line break
 * does not pass.
 */
const DAY_PATTERN = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/;

const FEBRUARY = 2;
/** Days of each month in a year that is no leap year; index 0 is January. */
const DAYS_IN_MONTH: readonly number[] = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

/** Gregorian rule: every fourth year, but of the full centuries only every fourth (2000, 2400). */
const isLeapYear = (year: number): boolean =>
  year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);

/** How many days `month` (1–12) has in `year`; 0 for a month that does not exist. */
function daysInMonth(year: number, month: number): number {
  if (month === FEBRUARY && isLeapYear(year)) return 29;
  return DAYS_IN_MONTH[month - 1] ?? 0;
}

/**
 * Rule for a required calendar day. Missing, `null` or `''` is `required`. The text must be
 * `YYYY-MM-DD` with leading zeros and name a day the calendar has (`invalidDay`: `2027-2-3`,
 * `2027-02-30`, 29 February outside a leap year). A real day outside the years 1800 to 2200 is
 * `dayOutOfRange` with both limits. The text is stored unchanged: nothing is trimmed or
 * converted, turning typed input such as "03.02.2027" into a day is the app's job.
 */
export function checkCalendarDay<F extends string>(
  field: F,
  value: string | null | undefined,
): FieldCheck<string, F> {
  if (value === undefined || value === null || value === '') {
    return { ok: false, error: { field, code: 'required' } };
  }
  if (typeof value !== 'string') {
    // Only an untyped caller gets here: a bug, not user input (see `ValidationError`).
    throw new TypeError('A calendar day must be a string');
  }
  const match = DAY_PATTERN.exec(value);
  if (match === null) return { ok: false, error: { field, code: 'invalidDay' } };
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (day < 1 || day > daysInMonth(year, month)) {
    return { ok: false, error: { field, code: 'invalidDay' } };
  }
  if (year < YEAR_MIN || year > YEAR_MAX) {
    return {
      ok: false,
      error: { field, code: 'dayOutOfRange', min: CALENDAR_DAY_MIN, max: CALENDAR_DAY_MAX },
    };
  }
  return { ok: true, value };
}

/** Rule for an optional calendar day: missing, `null` or `''` becomes `null`, else as above. */
export function checkOptionalCalendarDay<F extends string>(
  field: F,
  value: string | null | undefined,
): FieldCheck<string | null, F> {
  if (value === undefined || value === null || value === '') return { ok: true, value: null };
  return checkCalendarDay(field, value);
}

/** One day field of an order check: its name and its checked value. */
export interface DayField<F extends string> {
  readonly field: F;
  /** A day that passed `checkCalendarDay`, or `null` if the field is empty. */
  readonly day: string | null;
}

/**
 * Rule for two days in order, e.g. a warranty that does not end before the purchase: `later` must
 * not lie before `earlier`; the same day is fine. The issue (`beforeDay`) is on `later.field` and
 * names `earlier.field`, so the message can name both. With one of them empty there is nothing to
 * compare. Call it only with days that passed `checkCalendarDay`: in `YYYY-MM-DD` the order of
 * the texts is the order of the days, so no date arithmetic is needed.
 */
export function checkDayOrder<F extends string>(
  later: DayField<F>,
  earlier: DayField<F>,
): FieldCheck<string | null, F> {
  if (later.day !== null && earlier.day !== null && later.day < earlier.day) {
    return {
      ok: false,
      error: { field: later.field, code: 'beforeDay', otherField: earlier.field },
    };
  }
  return { ok: true, value: later.day };
}
