import { describe, expect, it } from '@jest/globals';

import {
  countEndingSoon,
  dayAfter,
  groupWarranties,
  localDay,
} from '../../../features/documents/warranty-groups';

/** What the clock of a device in `timeZone` shows at `instant`, as `Date` answers there. */
function deviceDate(instant: string, timeZone: string): Parameters<typeof localDay>[0] {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
  }).formatToParts(new Date(instant));
  const read = (type: string) => Number(parts.find((part) => part.type === type)?.value);
  return {
    getFullYear: () => read('year'),
    getMonth: () => read('month') - 1,
    getDate: () => read('day'),
  };
}

const warranty = (until: string, title = until) => ({ title, until });

/** The name of the group a warranty until `until` is in on `today`. */
function groupOn(today: string, until: string): string | undefined {
  const groups = groupWarranties([warranty(until)], today);
  return Object.entries(groups).find(([, entries]) => entries.length > 0)?.[0];
}

describe('localDay', () => {
  it.each([
    // The same instant is another day depending on where the device is.
    ['2026-12-31T23:30:00Z', 'UTC', '2026-12-31'],
    ['2026-12-31T23:30:00Z', 'Europe/Berlin', '2027-01-01'],
    ['2026-12-31T23:30:00Z', 'America/Los_Angeles', '2026-12-31'],
    ['2026-06-01T10:30:00Z', 'Pacific/Kiritimati', '2026-06-02'],
    ['2026-06-01T10:30:00Z', 'Pacific/Pago_Pago', '2026-05-31'],
    // Just before and at midnight in Berlin, in winter (UTC+1) and in summer (UTC+2).
    ['2026-03-28T22:59:59Z', 'Europe/Berlin', '2026-03-28'],
    ['2026-03-28T23:00:00Z', 'Europe/Berlin', '2026-03-29'],
    ['2026-03-29T21:59:59Z', 'Europe/Berlin', '2026-03-29'],
    ['2026-03-29T22:00:00Z', 'Europe/Berlin', '2026-03-30'],
    ['2026-10-25T22:59:59Z', 'Europe/Berlin', '2026-10-25'],
    ['2026-10-25T23:00:00Z', 'Europe/Berlin', '2026-10-26'],
    ['2028-02-28T23:00:00Z', 'Europe/Berlin', '2028-02-29'],
  ])('is at %s in %s the day %s', (instant, timeZone, day) => {
    expect(localDay(deviceDate(instant, timeZone))).toBe(day);
  });

  it('is the same day from the first to the last minute, wherever the tests run', () => {
    for (const [year, month, day, text] of [
      [2026, 2, 29, '2026-03-29'],
      [2026, 9, 25, '2026-10-25'],
      [2027, 0, 1, '2027-01-01'],
      [2028, 1, 29, '2028-02-29'],
    ] as const) {
      expect(localDay(new Date(year, month, day, 0, 0, 0))).toBe(text);
      expect(localDay(new Date(year, month, day, 23, 59, 59))).toBe(text);
    }
  });
});

describe('dayAfter', () => {
  it.each([
    ['2026-06-01', 30, '2026-07-01'],
    // Over both changes of the clock in Germany.
    ['2026-03-15', 30, '2026-04-14'],
    ['2026-10-10', 30, '2026-11-09'],
    // Over 29 February, without one, and over the turn of the year.
    ['2028-01-31', 30, '2028-03-01'],
    ['2027-01-31', 30, '2027-03-02'],
    ['2026-12-15', 30, '2027-01-14'],
    ['2028-02-28', 1, '2028-02-29'],
    ['2026-12-31', 1, '2027-01-01'],
  ])('counts from %s over %i days to %s', (day, days, later) => {
    expect(dayAfter(day, days)).toBe(later);
  });
});

describe('groupWarranties', () => {
  it.each([
    ['today', '2026-06-01', 'soon'],
    ['in exactly 30 days', '2026-07-01', 'soon'],
    ['in 31 days', '2026-07-02', 'running'],
    ['yesterday', '2026-05-31', 'expired'],
    ['in another century', '2100-01-01', 'running'],
  ])('puts a warranty that ends %s (%s) under "%s"', (_when, until, group) => {
    expect(groupOn('2026-06-01', until)).toBe(group);
  });

  it.each([
    ['summer time begins', '2026-03-15', '2026-04-14', '2026-04-15'],
    ['summer time ends', '2026-10-10', '2026-11-09', '2026-11-10'],
    ['a leap day lies between', '2028-02-15', '2028-03-16', '2028-03-17'],
    ['the year turns', '2026-12-15', '2027-01-14', '2027-01-15'],
  ])('keeps the limit of 30 days when %s', (_what, today, last, next) => {
    expect(groupOn(today, last)).toBe('soon');
    expect(groupOn(today, next)).toBe('running');
  });

  it('expires the warranty with the turn of the day, not before', () => {
    expect(groupOn('2026-12-31', '2026-12-31')).toBe('soon');
    expect(groupOn('2027-01-01', '2026-12-31')).toBe('expired');
    expect(groupOn('2028-02-29', '2028-02-29')).toBe('soon');
    expect(groupOn('2028-03-01', '2028-02-29')).toBe('expired');
  });

  it('puts the next end first, among the expired the latest, and the same day by title', () => {
    const { soon, running, expired } = groupWarranties(
      [
        warranty('2028-01-01'),
        warranty('2026-06-20', 'Zange'),
        warranty('2025-01-01'),
        warranty('2026-06-20', 'Ärmel'),
        warranty('2026-05-31'),
        warranty('2027-01-01'),
        warranty('2026-06-02'),
      ],
      '2026-06-01',
    );

    expect(soon.map(({ title }) => title)).toEqual(['2026-06-02', 'Ärmel', 'Zange']);
    expect(running.map(({ title }) => title)).toEqual(['2027-01-01', '2028-01-01']);
    expect(expired.map(({ title }) => title)).toEqual(['2026-05-31', '2025-01-01']);
  });
});

describe('countEndingSoon', () => {
  it('counts today up to day 30, and no document without a warranty', () => {
    const days = [null, '2026-05-31', '2026-06-01', '2026-07-01', '2026-07-02', null];

    expect(countEndingSoon(days, '2026-06-01')).toBe(2);
    expect(countEndingSoon([null], '2026-06-01')).toBe(0);
  });
});
