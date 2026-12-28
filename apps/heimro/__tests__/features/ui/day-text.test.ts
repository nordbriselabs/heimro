import { describe, expect, it } from '@jest/globals';

import { parseDayText, textOfDay } from '../../../features/ui/day-text';

describe('parseDayText', () => {
  it.each([
    ['03.02.2027', '2027-02-03'],
    ['3.2.2027', '2027-02-03'],
    [' 3. 2. 2027 ', '2027-02-03'],
    ['3,2,2027', '2027-02-03'],
    ['03022027', '2027-02-03'],
    // No day of the calendar: home-core refuses it, so the reason is its own.
    ['31.02.2027', '2027-02-31'],
  ])('reads "%s" as %s', (text, day) => {
    expect(parseDayText(text)).toEqual({ ok: true, day });
  });

  it.each(['', '  '])('reads the blank text "%s" as no day', (text) => {
    expect(parseDayText(text)).toEqual({ ok: true, day: null });
  });

  it('asks for the century of a short year instead of guessing it', () => {
    expect(parseDayText('3.2.27')).toEqual({ ok: false, problem: 'shortYear' });
  });

  it.each(['gestern', '3.2.', '2027', '2027-02-03', '3.2.20277', '322027', '3/2/2027', '3.2.027'])(
    'does not guess at "%s"',
    (text) => {
      expect(parseDayText(text)).toEqual({ ok: false, problem: 'unreadable' });
    },
  );
});

describe('textOfDay', () => {
  it('writes a day so that it reads as the same one again', () => {
    expect(textOfDay('2027-02-03')).toBe('03.02.2027');
    expect(parseDayText(textOfDay('2027-02-03'))).toEqual({ ok: true, day: '2027-02-03' });
  });

  it('shows no day as nothing and a broken one as it is', () => {
    expect(textOfDay(null)).toBe('');
    expect(textOfDay('Februar')).toBe('Februar');
  });
});
