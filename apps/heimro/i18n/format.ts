import { getLocales, type Locale } from 'expo-localization';

/** Locale the app formats dates, numbers and money with (ADR-0009). */
export type FormatLocale = 'de' | 'de-DE' | 'de-AT' | 'de-CH';

/** German without a region: the UI language (ADR-0005), used for every region not listed below. */
const UI_LANGUAGE_LOCALE: FormatLocale = 'de';

/** Device regions (upper case) that get their own German format locale (ADR-0009). */
const REGIONAL_FORMAT_LOCALES: ReadonlyMap<string, FormatLocale> = new Map([
  ['DE', 'de-DE'],
  ['AT', 'de-AT'],
  ['CH', 'de-CH'],
]);

/**
 * Locale for dates, numbers and money: German, the UI language, plus the region of the first
 * device locale (ADR-0009). Regions DE, AT and CH give `de-DE`, `de-AT` and `de-CH`; any other or
 * missing region gives plain `de`, so weekday and month names always match the German UI text.
 * Only the region is read, never the device language, which may not be German.
 */
export function resolveFormatLocale(locales: readonly Pick<Locale, 'regionCode'>[]): FormatLocale {
  const region = locales[0]?.regionCode?.toUpperCase();
  if (!region) return UI_LANGUAGE_LOCALE;
  return REGIONAL_FORMAT_LOCALES.get(region) ?? UI_LANGUAGE_LOCALE;
}

/**
 * Whether `ms` is a time a date can show. The folder name of a backup can be any number, and
 * `Intl.DateTimeFormat` throws for one a `Date` cannot hold.
 */
export function isKnownMoment(ms: number): boolean {
  return !Number.isNaN(new Date(ms).getTime());
}

/**
 * Formats values for display only. Never compare, store or parse the strings they return.
 */
export interface Formatters {
  /** Long date with weekday, e.g. "Sonntag, 22. November 2026" in `de-DE`. */
  dateLong(value: Date | number): string;
  /** Short date, e.g. "22.11.2026" in `de-DE`. */
  date(value: Date | number): string;
  /**
   * A calendar day stored as `YYYY-MM-DD`, short like `date`: the same day in every time zone,
   * since it is no point in time (`date` would shift it). A text that is no such day, which only a
   * changed backup can hold, comes back as it is.
   */
  calendarDay(day: string): string;
  /** Time of day on the device, e.g. "14:05" in `de-DE`. */
  time(value: Date | number): string;
  /** Number with grouping, e.g. "1.234,5" in `de-DE`. */
  number(value: number): string;
  /** Money stored as integer cents, always EUR in v1.0 (spec → "Field types"), e.g. "1.234,56 €". */
  money(cents: number): string;
}

/** A calendar day as the data model stores it; a timestamp text never matches. */
const CALENDAR_DAY = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/;

/**
 * Midnight UTC of `day`, to be formatted in UTC only; null if `day` names no day the calendar has.
 * `Date.UTC` turns 30 February into 2 March, so the result must read as the same day again.
 */
function utcMidnightOf(day: string): number | null {
  const match = CALENDAR_DAY.exec(day);
  if (match === null) return null;
  const time = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return new Date(time).toISOString().startsWith(day) ? time : null;
}

/**
 * Formatters for one locale. A `number` passed as a date is a timestamp in ms UTC (ADR-0007).
 */
export function createFormatters(locale: string | undefined): Formatters {
  // Building an Intl formatter is costly, formatting is cheap: build each one once.
  const dateLong = new Intl.DateTimeFormat(locale, {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
  const shortDate = { day: '2-digit', month: '2-digit', year: 'numeric' } as const;
  const date = new Intl.DateTimeFormat(locale, shortDate);
  // Built on the first calendar day: `format` is created at app start, and an engine that refuses
  // `timeZone: 'UTC'` must fail only the lists that show such a day.
  let utcDate: Intl.DateTimeFormat | undefined;
  const calendarDay = (midnight: number): string => {
    utcDate ??= new Intl.DateTimeFormat(locale, { ...shortDate, timeZone: 'UTC' });
    return utcDate.format(midnight);
  };
  const time = new Intl.DateTimeFormat(locale, {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  const number = new Intl.NumberFormat(locale);
  const money = new Intl.NumberFormat(locale, { style: 'currency', currency: 'EUR' });
  return {
    dateLong: (value) => dateLong.format(value),
    date: (value) => date.format(value),
    calendarDay: (day) => {
      const midnight = utcMidnightOf(day);
      return midnight === null ? day : calendarDay(midnight);
    },
    time: (value) => time.format(value),
    number: (value) => number.format(value),
    money: (cents) => money.format(cents / 100),
  };
}

/** Formatters for the format locale (German plus the device region, ADR-0009), read once at start. */
export const format = createFormatters(resolveFormatLocale(getLocales()));
