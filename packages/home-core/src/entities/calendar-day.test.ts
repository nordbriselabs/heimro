import { describe, expect, it } from 'vitest';
import {
  CALENDAR_DAY_MAX,
  CALENDAR_DAY_MIN,
  checkCalendarDay,
  checkDayOrder,
  checkOptionalCalendarDay,
} from './calendar-day';

const invalid = { ok: false, error: { field: 'date', code: 'invalidDay' } };
const outOfRange = {
  ok: false,
  error: { field: 'date', code: 'dayOutOfRange', min: '1800-01-01', max: '2200-12-31' },
};

describe('checkCalendarDay', () => {
  it.each(['2027-02-03', '2027-01-31', '2027-04-30', '2027-12-31', '2027-02-28'])(
    'accepts the real day %s unchanged',
    (day) => {
      expect(checkCalendarDay('date', day)).toEqual({ ok: true, value: day });
    },
  );

  it.each([null, undefined, ''])('reports %j as required', (value) => {
    expect(checkCalendarDay('date', value)).toEqual({
      ok: false,
      error: { field: 'date', code: 'required' },
    });
  });

  it.each([
    '2027-02-30',
    '2027-02-29',
    '2027-04-31',
    '2027-06-31',
    '2027-09-31',
    '2027-11-31',
    '2027-01-32',
    '2027-00-10',
    '2027-13-01',
    '2027-05-00',
  ])('rejects %s, a day no calendar has', (day) => {
    expect(checkCalendarDay('date', day)).toEqual(invalid);
  });

  it.each([
    '2027-2-3',
    '2027-02-3',
    '2027-2-03',
    '27-02-03',
    '02027-02-03',
    '2027/02/03',
    '03.02.2027',
    '20270203',
    '2027-02-03T00:00:00Z',
    ' 2027-02-03',
    '2027-02-03 ',
    '2027-02-03\n',
    '+2027-02-03',
    '-2027-02-03',
    '2027-02-0x',
    'heute',
    '   ',
  ])('rejects %j, which is not YYYY-MM-DD with leading zeros', (day) => {
    expect(checkCalendarDay('date', day)).toEqual(invalid);
  });

  it('rejects digits that are not ASCII', () => {
    // Arabic-Indic and fullwidth digits, as escapes so none hides in the source.
    expect(checkCalendarDay('date', '\u0662\u0660\u0662\u0667-02-03')).toEqual(invalid);
    expect(checkCalendarDay('date', '\uff12\uff10\uff12\uff17-02-03')).toEqual(invalid);
  });

  describe('leap years', () => {
    it.each(['2024-02-29', '2028-02-29', '2000-02-29', '1804-02-29', '2196-02-29'])(
      'accepts %s',
      (day) => {
        expect(checkCalendarDay('date', day)).toEqual({ ok: true, value: day });
      },
    );

    it.each(['2027-02-29', '2025-02-29', '1900-02-29', '2100-02-29', '1800-02-29', '2200-02-29'])(
      'rejects %s: no leap year',
      (day) => {
        expect(checkCalendarDay('date', day)).toEqual(invalid);
      },
    );

    it('rejects 30 February in a leap year too', () => {
      expect(checkCalendarDay('date', '2024-02-30')).toEqual(invalid);
    });
  });

  describe('year limits', () => {
    it('accepts the first and the last allowed day', () => {
      expect(checkCalendarDay('date', '1800-01-01')).toEqual({ ok: true, value: '1800-01-01' });
      expect(checkCalendarDay('date', '2200-12-31')).toEqual({ ok: true, value: '2200-12-31' });
    });

    it.each(['1799-12-31', '2201-01-01', '0000-01-01', '0001-01-01', '9999-12-31'])(
      'reports the real day %s as out of range, with both limits',
      (day) => {
        expect(checkCalendarDay('date', day)).toEqual(outOfRange);
      },
    );

    it('reports an impossible day outside the years as invalid, not as out of range', () => {
      expect(checkCalendarDay('date', '1799-02-30')).toEqual(invalid);
    });

    it('exports the limits it reports', () => {
      expect(CALENDAR_DAY_MIN).toBe('1800-01-01');
      expect(CALENDAR_DAY_MAX).toBe('2200-12-31');
    });
  });

  it('gives the same answer whatever the time zone and the clock say', () => {
    const before = process.env['TZ'];
    try {
      for (const zone of ['Pacific/Kiritimati', 'Pacific/Pago_Pago', 'Europe/Berlin']) {
        process.env['TZ'] = zone;
        expect(checkCalendarDay('date', '2027-03-28')).toEqual({ ok: true, value: '2027-03-28' });
        expect(checkCalendarDay('date', '2027-02-29')).toEqual(invalid);
      }
    } finally {
      if (before === undefined) delete process.env['TZ'];
      else process.env['TZ'] = before;
    }
  });

  it('throws a TypeError for a non-string from an untyped caller', () => {
    expect(() => checkCalendarDay('date', 20270203 as unknown as string)).toThrow(TypeError);
    expect(() => checkOptionalCalendarDay('date', new Date(0) as unknown as string)).toThrow(
      TypeError,
    );
  });
});

describe('checkOptionalCalendarDay', () => {
  it.each([null, undefined, ''])('turns %j into null', (value) => {
    expect(checkOptionalCalendarDay('date', value)).toEqual({ ok: true, value: null });
  });

  it('follows checkCalendarDay for a given day', () => {
    expect(checkOptionalCalendarDay('date', '2024-02-29')).toEqual({
      ok: true,
      value: '2024-02-29',
    });
    expect(checkOptionalCalendarDay('date', '2027-02-30')).toEqual(invalid);
    expect(checkOptionalCalendarDay('date', '2027-2-3')).toEqual(invalid);
    expect(checkOptionalCalendarDay('date', '2201-01-01')).toEqual(outOfRange);
  });
});

describe('checkDayOrder', () => {
  const order = (later: string | null, earlier: string | null) =>
    checkDayOrder({ field: 'warrantyUntil', day: later }, { field: 'date', day: earlier });

  it('accepts a later day', () => {
    expect(order('2029-02-03', '2027-02-03')).toEqual({ ok: true, value: '2029-02-03' });
    expect(order('2027-02-04', '2027-02-03')).toEqual({ ok: true, value: '2027-02-04' });
  });

  it('accepts the same day', () => {
    expect(order('2027-02-03', '2027-02-03')).toEqual({ ok: true, value: '2027-02-03' });
  });

  it.each([
    ['2027-02-02', '2027-02-03'],
    ['2027-01-31', '2027-02-01'],
    ['2026-12-31', '2027-01-01'],
    ['1999-12-31', '2000-01-01'],
  ])('reports %s before %s on the later field and names both fields', (later, earlier) => {
    expect(order(later, earlier)).toEqual({
      ok: false,
      error: { field: 'warrantyUntil', code: 'beforeDay', otherField: 'date' },
    });
  });

  it('has nothing to compare while one of the days is missing', () => {
    expect(order(null, '2027-02-03')).toEqual({ ok: true, value: null });
    expect(order('2027-02-03', null)).toEqual({ ok: true, value: '2027-02-03' });
    expect(order(null, null)).toEqual({ ok: true, value: null });
  });
});
