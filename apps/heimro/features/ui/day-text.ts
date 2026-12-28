/**
 * A calendar day typed as a German date (#474), for the forms of a device and a document. The text
 * is the user's input, never a formatted string of the app (ADR-0009 forbids parsing those):
 * `textOfDay` writes the digits itself, so what a form starts with always reads as the same day.
 * Whether the calendar has the day is `home-core`'s check, which the caller runs on the result.
 */

/** What `parseDayText` read: the day as `YYYY-MM-DD` (null for a blank text), or why it cannot. */
export type DayParse =
  | { readonly ok: true; readonly day: string | null }
  /** `shortYear`: the year has two digits, so the century is open. */
  | { readonly ok: false; readonly problem: 'unreadable' | 'shortYear' };

/** Day, month and year; a comma as well, which some number keyboards offer instead of a point. */
const GERMAN_DAY = /^([0-9]{1,2}) *[.,] *([0-9]{1,2}) *[.,] *([0-9]{4}|[0-9]{2})$/;

/** Without any separator only with every digit, so there is one way to read it: 03022027. */
const EIGHT_DIGITS = /^([0-9]{2})([0-9]{2})([0-9]{4})$/;

/** A day as the data model stores it. */
const STORED_DAY = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/;

const FULL_YEAR_LENGTH = 4;

/** Reads "3.2.2027", "03.02.2027" or "03022027". Spaces around the parts are ignored. */
export function parseDayText(text: string): DayParse {
  const trimmed = text.trim();
  if (trimmed === '') return { ok: true, day: null };
  const match = GERMAN_DAY.exec(trimmed) ?? EIGHT_DIGITS.exec(trimmed);
  if (match === null) return { ok: false, problem: 'unreadable' };
  const [, day = '', month = '', year = ''] = match;
  if (year.length < FULL_YEAR_LENGTH) return { ok: false, problem: 'shortYear' };
  return { ok: true, day: `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}` };
}

/**
 * The stored `day` as the user would type it, "" for none. A text that is no such day, which only a
 * changed backup can hold, comes back as it is.
 */
export function textOfDay(day: string | null): string {
  if (day === null) return '';
  const match = STORED_DAY.exec(day);
  return match === null ? day : `${match[3]}.${match[2]}.${match[1]}`;
}
