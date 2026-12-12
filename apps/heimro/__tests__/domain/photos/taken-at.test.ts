import { describe, expect, it } from '@jest/globals';

import type { AllowedExifTags } from '../../../domain/photos/exif-tags';
import {
  parseExifDateTime,
  parseExifOffsetMinutes,
  photoTakenAt,
  type LocalDateTime,
  type PhotoClock,
} from '../../../domain/photos/taken-at';

const NOW = Date.UTC(2026, 11, 11, 9, 0, 0);

/** A clock whose zone is UTC+01:00 throughout; it records what it was asked to convert. */
function fakeClock(): PhotoClock & { readonly converted: LocalDateTime[] } {
  const converted: LocalDateTime[] = [];
  return {
    converted,
    now: () => NOW,
    localToUtcMs: (local) => {
      converted.push(local);
      const { year, month, day, hour, minute, second } = local;
      return Date.UTC(year, month - 1, day, hour, minute, second) - 60 * 60_000;
    },
  };
}

/** Tags with only the given values. */
function tags(dateTimeOriginal?: string, offsetTimeOriginal?: string): AllowedExifTags {
  return { dateTimeOriginal, offsetTimeOriginal, orientation: undefined };
}

describe('photoTakenAt', () => {
  it('camera: the clock, even with an EXIF date', () => {
    const clock = fakeClock();

    expect(photoTakenAt('camera', tags('2020:01:01 00:00:00', '+00:00'), clock)).toBe(NOW);
    expect(clock.converted).toEqual([]);
  });

  it('gallery with date and offset: converted exactly, without the device zone', () => {
    const clock = fakeClock();

    expect(photoTakenAt('gallery', tags('2026:05:01 14:30:15', '+02:00'), clock)).toBe(
      Date.UTC(2026, 4, 1, 12, 30, 15),
    );
    expect(photoTakenAt('gallery', tags('2026:05:01 14:30:15', '-09:30'), clock)).toBe(
      Date.UTC(2026, 4, 2, 0, 0, 15),
    );
    expect(clock.converted).toEqual([]);
  });

  it('gallery with date only: the local time in the device zone', () => {
    const clock = fakeClock();

    expect(photoTakenAt('gallery', tags('2026:05:01 14:30:15'), clock)).toBe(
      Date.UTC(2026, 4, 1, 13, 30, 15),
    );
    expect(clock.converted).toEqual([
      { year: 2026, month: 5, day: 1, hour: 14, minute: 30, second: 15 },
    ]);
  });

  it('gallery with an invalid offset: the device zone', () => {
    expect(photoTakenAt('gallery', tags('2026:05:01 14:30:15', '+15:00'), fakeClock())).toBe(
      Date.UTC(2026, 4, 1, 13, 30, 15),
    );
  });

  it.each([undefined, '', '   ', '0000:00:00 00:00:00', '2026-05-01 14:30:15'])(
    'gallery without a valid date (%p): the clock at import',
    (date) => {
      expect(photoTakenAt('gallery', tags(date, '+02:00'), fakeClock())).toBe(NOW);
    },
  );

  it('keeps dates before 1970 (an old scan of the house)', () => {
    expect(photoTakenAt('gallery', tags('1950:06:15 12:00:00', '+00:00'), fakeClock())).toBe(
      Date.UTC(1950, 5, 15, 12, 0, 0),
    );
  });
});

describe('photoTakenAt in a zone with a DST gap and overlap', () => {
  const HOUR = 60 * 60_000;
  /**
   * Europe/Berlin in 2026, resolved as JavaScript's `Date` does: +01:00, and +02:00 from
   * 29 March 02:00 until 25 October 03:00. A time in the gap (29 March 02:00–03:00) moves forward
   * by an hour; a time in the overlap (25 October 02:00–03:00) takes the earlier, summer moment.
   */
  const berlin2026: PhotoClock = {
    now: () => NOW,
    localToUtcMs: ({ year, month, day, hour, minute, second }) => {
      const asUtc = Date.UTC(year, month - 1, day, hour, minute, second);
      const summerStart = Date.UTC(2026, 2, 29, 2);
      const summerEnd = Date.UTC(2026, 9, 25, 3);
      if (asUtc < summerStart + HOUR) return asUtc - HOUR;
      return asUtc < summerEnd ? asUtc - 2 * HOUR : asUtc - HOUR;
    },
  };

  it.each([
    ['winter time', '2026:01:15 12:00:00', Date.UTC(2026, 0, 15, 11)],
    ['summer time', '2026:07:15 12:00:00', Date.UTC(2026, 6, 15, 10)],
    ['the gap', '2026:03:29 02:30:00', Date.UTC(2026, 2, 29, 1, 30)],
    ['the overlap', '2026:10:25 02:30:00', Date.UTC(2026, 9, 25, 0, 30)],
  ])('without an offset, in %s', (_name, date, expected) => {
    expect(photoTakenAt('gallery', tags(date), berlin2026)).toBe(expected);
  });

  it('with an offset, the zone plays no part, even in the gap', () => {
    expect(photoTakenAt('gallery', tags('2026:03:29 02:30:00', '+01:00'), berlin2026)).toBe(
      Date.UTC(2026, 2, 29, 1, 30),
    );
  });
});

describe('parseExifDateTime', () => {
  it('reads a date with trailing NUL and spaces', () => {
    expect(parseExifDateTime('2024:02:29 23:59:59\0 ')).toEqual({
      year: 2024,
      month: 2,
      day: 29,
      hour: 23,
      minute: 59,
      second: 59,
    });
  });

  it.each([
    '1899:12:31 23:59:59',
    '10000:01:01 00:00:00',
    '2025:02:29 12:00:00',
    '2026:04:31 12:00:00',
    '2026:13:01 12:00:00',
    '2026:00:10 12:00:00',
    '2026:01:00 12:00:00',
    '2026:01:01 24:00:00',
    '2026:01:01 12:60:00',
    '2026:01:01 12:00:60',
    '2026:01:01 12:00:00.123',
    ' 2026:01:01 12:00:00',
    '    :  :     :  :  ',
  ])('refuses %p', (value) => {
    expect(parseExifDateTime(value)).toBeNull();
  });

  it('accepts the bounds of the year range', () => {
    expect(parseExifDateTime('1900:01:01 00:00:00')?.year).toBe(1900);
    expect(parseExifDateTime('9999:12:31 23:59:59')?.year).toBe(9999);
  });
});

describe('parseExifOffsetMinutes', () => {
  it.each([
    ['+02:00', 120],
    ['-09:30', -570],
    ['+14:00', 840],
    ['-00:00', 0],
    ['+05:45\0', 345],
  ])('%p → %p minutes', (value, minutes) => {
    expect(parseExifOffsetMinutes(value)).toBe(minutes);
  });

  it.each([undefined, '', '+15:00', '+02:60', '02:00', '+2:00', '+02:00:00'])(
    'refuses %p',
    (value) => {
      expect(parseExifOffsetMinutes(value)).toBeNull();
    },
  );
});
