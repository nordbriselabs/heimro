/**
 * Which warranties end soon, still run or have expired (#480). Pure: today is passed in, as a
 * calendar day (`YYYY-MM-DD`) like the stored end, which is the last day of the warranty. In this
 * form the order of the texts is the order of the days, so no day ever becomes a point in time that
 * a time zone could shift.
 */
import { compareNames } from '../../i18n/compare-names';

/** A warranty ends "soon" from today up to and including this many days later. */
export const SOON_DAYS = 30;

/** What the grouping needs of an entry. */
export interface WarrantyEnd {
  readonly title: string;
  /** The last day of the warranty, `YYYY-MM-DD`. */
  readonly until: string;
}

/** The three groups, each in the order to show. */
export interface WarrantyGroups<Entry> {
  /** Ends today or within `SOON_DAYS`; the next end first. */
  readonly soon: readonly Entry[];
  /** Ends later; the next end first. */
  readonly running: readonly Entry[];
  /** Ended before today; the latest end first. */
  readonly expired: readonly Entry[];
}

/** The calendar day a clock on the device shows at `now`. */
export function localDay(now: Pick<Date, 'getFullYear' | 'getMonth' | 'getDate'>): string {
  const year = String(now.getFullYear()).padStart(4, '0');
  const month = String(now.getMonth() + 1).padStart(2, '0');
  return `${year}-${month}-${String(now.getDate()).padStart(2, '0')}`;
}

/**
 * The calendar day `days` after `day`. `Date` only counts here: written and read in UTC, which has
 * no summer time, so every day has 24 hours and the device's time zone plays no part.
 */
export function dayAfter(day: string, days: number): string {
  const [year, month, date] = day.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(year, month - 1, date + days)).toISOString().slice(0, day.length);
}

/** `entries` in their groups on the day `today`; the same end by title. */
export function groupWarranties<Entry extends WarrantyEnd>(
  entries: readonly Entry[],
  today: string,
): WarrantyGroups<Entry> {
  const lastSoon = dayAfter(today, SOON_DAYS);
  const nextFirst = [...entries].sort(
    (a, b) => compareDays(a.until, b.until) || compareNames(a.title, b.title),
  );
  return {
    soon: nextFirst.filter(({ until }) => until >= today && until <= lastSoon),
    running: nextFirst.filter(({ until }) => until > lastSoon),
    expired: nextFirst
      .filter(({ until }) => until < today)
      .sort((a, b) => compareDays(b.until, a.until)),
  };
}

/** How many of the ends `days` (null for no warranty) are "soon" on the day `today`. */
export function countEndingSoon(days: readonly (string | null)[], today: string): number {
  const lastSoon = dayAfter(today, SOON_DAYS);
  return days.filter((day) => day !== null && day >= today && day <= lastSoon).length;
}

function compareDays(first: string, second: string): number {
  if (first === second) return 0;
  return first < second ? -1 : 1;
}
