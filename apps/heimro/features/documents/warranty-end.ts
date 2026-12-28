/**
 * The quick choices for "Garantie bis" (#475): the same day 2, 3 or 5 years after the date of the
 * document. Counts on the digits of the day alone, no `Date` and no time zone. It only fills in the
 * field; the app says nothing about what the law grants.
 */
import { checkDocumentPatch } from '@nordbrise/home-core';

import { parseDayText } from '../ui/day-text';

/** The years offered. */
export const WARRANTY_YEARS = Object.freeze([2, 3, 5] as const);

/** One of `WARRANTY_YEARS`. */
export type WarrantyYears = (typeof WARRANTY_YEARS)[number];

/** The digits of the year in a day; "-MM-DD" follows. */
const YEAR_LENGTH = 4;
const LEAP_DAY = '-02-29';

/**
 * The day (`YYYY-MM-DD`) `years` after the typed `dateText`; 29 February becomes the 28th in a year
 * without it. Null if no day is typed there, or none the calendar has.
 */
export function warrantyEnd(dateText: string, years: number): string | null {
  const parsed = parseDayText(dateText);
  if (!parsed.ok || parsed.day === null || !isDay(parsed.day)) return null;
  const year = Number(parsed.day.slice(0, YEAR_LENGTH)) + years;
  const rest = parsed.day.slice(YEAR_LENGTH);
  return `${year}${rest === LEAP_DAY && !isLeapYear(year) ? '-02-28' : rest}`;
}

/** The choice that leads to the typed end of the warranty, or null. */
export function chosenWarrantyYears(dateText: string, endText: string): WarrantyYears | null {
  const end = parseDayText(endText);
  if (!end.ok || end.day === null) return null;
  return WARRANTY_YEARS.find((years) => warrantyEnd(dateText, years) === end.day) ?? null;
}

/** Whether `home-core` takes `day` as the date of a document. */
function isDay(day: string): boolean {
  return checkDocumentPatch({ date: day }).ok;
}

/** Gregorian rule: every fourth year, but of the full centuries only every fourth. */
function isLeapYear(year: number): boolean {
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
}
