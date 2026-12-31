import { describe, expect, it, jest } from '@jest/globals';

import { createFormatters, format, isKnownMoment, resolveFormatLocale } from '../../i18n/format';

// Intl separates amount and currency sign with a no-break space, not a plain one.
const NBSP = '\u00A0';
// No offset means local time (ECMAScript), so this is midday on 22 November in whatever time
// zone the tests run, and the formatted day never shifts.
const sunday = new Date('2026-11-22T12:00:00');

describe('resolveFormatLocale (ADR-0009)', () => {
  it('maps the regions DE, AT and CH to German for that region', () => {
    expect(resolveFormatLocale([{ regionCode: 'DE' }])).toBe('de-DE');
    expect(resolveFormatLocale([{ regionCode: 'AT' }])).toBe('de-AT');
    expect(resolveFormatLocale([{ regionCode: 'CH' }])).toBe('de-CH');
  });

  it('accepts a lower-case region', () => {
    expect(resolveFormatLocale([{ regionCode: 'at' }])).toBe('de-AT');
  });

  it('uses plain German for any other region', () => {
    expect(resolveFormatLocale([{ regionCode: 'US' }])).toBe('de');
    expect(resolveFormatLocale([{ regionCode: 'ES' }])).toBe('de');
    expect(resolveFormatLocale([{ regionCode: 'LI' }])).toBe('de');
  });

  it('uses plain German when the device reports no region', () => {
    expect(resolveFormatLocale([{ regionCode: null }])).toBe('de');
    expect(resolveFormatLocale([{ regionCode: '' }])).toBe('de');
    expect(resolveFormatLocale([])).toBe('de');
  });

  it('reads only the first device locale', () => {
    expect(resolveFormatLocale([{ regionCode: 'US' }, { regionCode: 'DE' }])).toBe('de');
  });

  it('formats in German on an English device in Germany (issue #30)', () => {
    // A variable, not an inline literal: the device reports both fields, but only the region is read.
    const englishInGermany = { languageTag: 'en-DE', regionCode: 'DE' };
    const locale = resolveFormatLocale([englishInGermany]);
    const formatters = createFormatters(locale);

    expect(locale).toBe('de-DE');
    expect(formatters.dateLong(sunday)).toBe('Sonntag, 22. November 2026');
    expect(formatters.number(1234.5)).toBe('1.234,5');
    expect(formatters.money(123456)).toBe(`1.234,56${NBSP}\u20AC`);
  });

  // Exact regional output comes from the CLDR data of each ICU version, so these tests check only
  // the part the region decides.
  it('writes the Austrian month name in de-AT', () => {
    const at = createFormatters(resolveFormatLocale([{ regionCode: 'AT' }]));
    expect(at.dateLong(new Date('2026-01-04T12:00:00'))).toContain('J\u00E4nner');
  });

  it('uses the Swiss decimal point in de-CH', () => {
    const ch = createFormatters(resolveFormatLocale([{ regionCode: 'CH' }]));
    const formatted = ch.number(1234.5);
    expect(formatted).toContain('.5');
    expect(formatted).not.toContain(',5');
  });

  it('formats like Germany in plain de', () => {
    const de = createFormatters(resolveFormatLocale([{ regionCode: 'ES' }]));
    expect(de.dateLong(new Date('2026-01-04T12:00:00'))).toContain('Januar');
    expect(de.number(1234.5)).toBe('1.234,5');
  });
});

describe('createFormatters', () => {
  const de = createFormatters('de-DE');

  it('formats dates from a Date or a timestamp in ms (ADR-0007)', () => {
    expect(de.dateLong(sunday)).toBe('Sonntag, 22. November 2026');
    expect(de.dateLong(sunday.getTime())).toBe('Sonntag, 22. November 2026');
    expect(de.date(sunday)).toBe('22.11.2026');
    expect(de.date(sunday.getTime())).toBe('22.11.2026');
  });

  it('formats a stored calendar day', () => {
    expect(de.calendarDay('2026-11-22')).toBe('22.11.2026');
    expect(de.calendarDay('2028-02-29')).toBe('29.02.2028');
    expect(de.calendarDay('1800-01-01')).toBe('01.01.1800');
  });

  it.each(['Pacific/Pago_Pago', 'America/New_York', 'Europe/Berlin', 'Pacific/Kiritimati'])(
    'shows a calendar day as the same day on a device in %s',
    (zone) => {
      // Jest cannot change the zone of its process, so the device's zone is played as the default
      // of every formatter that names none.
      const RealFormat = Intl.DateTimeFormat;
      const spy = jest
        .spyOn(Intl, 'DateTimeFormat')
        .mockImplementation(
          (locale, options) => new RealFormat(locale, { timeZone: zone, ...options }),
        );
      try {
        const onDevice = createFormatters('de-DE');
        expect(onDevice.calendarDay('2026-11-22')).toBe('22.11.2026');
        expect(onDevice.calendarDay('2027-01-01')).toBe('01.01.2027');
        // The zone is in effect: read as a timestamp, a day would shift west of Greenwich.
        const timestamp = onDevice.date(Date.UTC(2026, 10, 22));
        const west = zone === 'Pacific/Pago_Pago' || zone === 'America/New_York';
        expect(timestamp).toBe(west ? '21.11.2026' : '22.11.2026');
      } finally {
        spy.mockRestore();
      }
    },
  );

  it.each(['2027-02-30', '2027-13-01', '2027-2-3', '0050-01-01', 'gestern', ''])(
    'gives back %j, which is no calendar day, instead of another day or a crash',
    (text) => {
      expect(de.calendarDay(text)).toBe(text);
    },
  );

  it('builds the UTC formatter on the first calendar day only, and once', () => {
    // An engine that refuses `timeZone: 'UTC'` must not break the other formatters, which the
    // backup screens use, nor the import of this module at app start.
    const RealFormat = Intl.DateTimeFormat;
    let utcFails = true;
    let utcBuilds = 0;
    const spy = jest.spyOn(Intl, 'DateTimeFormat').mockImplementation((locale, options) => {
      if (options?.timeZone === 'UTC') {
        utcBuilds += 1;
        if (utcFails) throw new RangeError('no such time zone');
      }
      return new RealFormat(locale, options);
    });
    try {
      const formatters = createFormatters('de-DE');
      expect(formatters.date(sunday)).toBe('22.11.2026');
      expect(utcBuilds).toBe(0);

      expect(() => formatters.calendarDay('2026-11-22')).toThrow(RangeError);
      expect(formatters.date(sunday)).toBe('22.11.2026');

      utcFails = false;
      utcBuilds = 0;
      expect(formatters.calendarDay('2026-11-22')).toBe('22.11.2026');
      expect(formatters.calendarDay('2027-01-01')).toBe('01.01.2027');
      expect(utcBuilds).toBe(1);
    } finally {
      spy.mockRestore();
    }
  });

  it('formats the time of day with 24 hours', () => {
    expect(de.time(new Date('2026-11-22T00:05:00'))).toBe('00:05');
    expect(de.time(new Date('2026-11-22T14:30:00').getTime())).toBe('14:30');
  });

  it('formats numbers', () => {
    expect(de.number(1234.5)).toBe('1.234,5');
  });

  it('formats integer cents as euros', () => {
    expect(de.money(123456)).toBe(`1.234,56${NBSP}€`);
    expect(de.money(-500)).toBe(`-5,00${NBSP}€`);
    expect(de.money(0)).toBe(`0,00${NBSP}€`);
  });

  it('follows the given locale', () => {
    const us = createFormatters('en-US');
    expect(us.dateLong(sunday)).toBe('Sunday, November 22, 2026');
    expect(us.date(sunday)).toBe('11/22/2026');
    expect(us.number(1234.5)).toBe('1,234.5');
    expect(us.money(123456)).toBe('€1,234.56');
  });
});

describe('isKnownMoment', () => {
  it.each([0, sunday.getTime(), 8.64e15])('is true for %d, which a date can show', (ms) => {
    expect(isKnownMoment(ms)).toBe(true);
    expect(() => format.dateLong(ms)).not.toThrow();
  });

  it.each([8.64e15 + 1, Number.MAX_SAFE_INTEGER])('is false for %d, which would throw', (ms) => {
    expect(isKnownMoment(ms)).toBe(false);
    expect(() => format.dateLong(ms)).toThrow(RangeError);
  });
});

describe('format', () => {
  it('formats for the device region (DE in tests, see jest.setup.ts)', () => {
    expect(format.date(sunday)).toBe('22.11.2026');
    expect(format.money(123456)).toBe(`1.234,56${NBSP}€`);
  });
});
