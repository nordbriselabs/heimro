/**
 * `photo.taken_at` of a new photo (ADR-0027 §4, #129 rule 8: "EXIF-Ortszeit wird in ms UTC
 * umgerechnet"): a moment in ms UTC (ADR-0007). The device's clock and time zone are injected, so
 * this stays pure.
 */
import type { AllowedExifTags } from './exif-tags';
import type { PhotoSource } from './orientation';

/** A local date and time as written in EXIF, month 1–12. */
export interface LocalDateTime {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
  readonly second: number;
}

/** The device's clock and time zone. */
export interface PhotoClock {
  /** The current moment, ms UTC. */
  now(): number;
  /**
   * `local` in the device's time zone as ms UTC; the only place that knows the zone. Live:
   * `new Date(year, month − 1, day, hour, minute, second).getTime()`, which resolves a DST gap or
   * overlap as JavaScript does.
   */
  localToUtcMs(local: LocalDateTime): number;
}

/** `DateTimeOriginal`: `YYYY:MM:DD HH:MM:SS`. */
const EXIF_DATE_TIME = /^(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})$/;
/** `OffsetTimeOriginal`: `±HH:MM`. */
const EXIF_OFFSET = /^([+-])(\d{2}):(\d{2})$/;
/** Trailing NUL bytes and spaces, which EXIF ASCII values may carry. */
const TRAILING_PADDING = /[\0 ]+$/;
const MIN_YEAR = 1900;
const MAX_YEAR = 9999;
const MAX_OFFSET_HOURS = 14;
const MONTHS_PER_YEAR = 12;
const LAST_HOUR = 23;
const LAST_MINUTE_OR_SECOND = 59;
const MS_PER_MINUTE = 60_000;
const MINUTES_PER_HOUR = 60;

/**
 * When the photo was taken, ms UTC:
 * - camera: the clock's time (the camera's EXIF date is not read);
 * - gallery with a valid `DateTimeOriginal` and `OffsetTimeOriginal`: that local time at that
 *   offset, without the device's time zone;
 * - gallery with a valid `DateTimeOriginal` only: that local time in the device's time zone;
 * - gallery without a valid `DateTimeOriginal`: the clock's time, the moment of import.
 *
 * Call it when the camera or picker returns, so the clock's time is that moment.
 */
export function photoTakenAt(
  source: PhotoSource,
  exif: AllowedExifTags,
  clock: PhotoClock,
): number {
  if (source === 'camera') return clock.now();
  const local = parseExifDateTime(exif.dateTimeOriginal);
  if (local === null) return clock.now();
  const offsetMinutes = parseExifOffsetMinutes(exif.offsetTimeOriginal);
  if (offsetMinutes === null) return clock.localToUtcMs(local);
  const asIfUtc = Date.UTC(
    local.year,
    local.month - 1,
    local.day,
    local.hour,
    local.minute,
    local.second,
  );
  return asIfUtc - offsetMinutes * MS_PER_MINUTE;
}

/**
 * A valid `DateTimeOriginal` (seconds precision, year 1900–9999, a real calendar date, time
 * 00:00:00–23:59:59), or null. `0000:00:00 00:00:00`, blanks and other forms give null.
 */
export function parseExifDateTime(value: string | undefined): LocalDateTime | null {
  const match = EXIF_DATE_TIME.exec(trimPadding(value));
  if (match === null) return null;
  // A group that did not take part reads as NaN, which fails every range check below.
  const field = (group: number): number => Number(match[group]);
  const year = field(1);
  const month = field(2);
  const day = field(3);
  const hour = field(4);
  const minute = field(5);
  const second = field(6);
  const valid =
    year >= MIN_YEAR &&
    year <= MAX_YEAR &&
    month >= 1 &&
    month <= MONTHS_PER_YEAR &&
    day >= 1 &&
    day <= daysInMonth(year, month) &&
    hour <= LAST_HOUR &&
    minute <= LAST_MINUTE_OR_SECOND &&
    second <= LAST_MINUTE_OR_SECOND;
  return valid ? { year, month, day, hour, minute, second } : null;
}

/** A valid `OffsetTimeOriginal` (hours 0–14, minutes 0–59) in minutes east of UTC, or null. */
export function parseExifOffsetMinutes(value: string | undefined): number | null {
  const match = EXIF_OFFSET.exec(trimPadding(value));
  if (match === null) return null;
  const hours = Number(match[2]);
  const minutes = Number(match[3]);
  if (hours > MAX_OFFSET_HOURS || minutes > LAST_MINUTE_OR_SECOND) return null;
  const total = hours * MINUTES_PER_HOUR + minutes;
  // `0 - total`, not `-total`: "-00:00" gives 0, never -0.
  return match[1] === '-' ? 0 - total : total;
}

/** `value` without trailing NUL bytes and spaces; empty for undefined. */
function trimPadding(value: string | undefined): string {
  return (value ?? '').replace(TRAILING_PADDING, '');
}

/** Days in `month` (1–12) of `year`, leap years included. */
function daysInMonth(year: number, month: number): number {
  // Day 0 of the next month is the last day of this one; UTC avoids any time zone.
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}
