import { describe, expect, it } from '@jest/globals';

import { chosenWarrantyYears, warrantyEnd } from '../../../features/documents/warranty-end';

describe('warrantyEnd', () => {
  it.each([
    ['1.5.2026', 2, '2028-05-01'],
    ['01.05.2026', 3, '2029-05-01'],
    ['31.12.2026', 5, '2031-12-31'],
    // 29 February: the 28th in a year without it, else the same day.
    ['29.2.2024', 2, '2026-02-28'],
    ['29.2.2024', 5, '2029-02-28'],
    ['28.2.2026', 2, '2028-02-28'],
    // 2100 is no leap year although 4 divides it, 2000 is one.
    ['29.2.2096', 5, '2101-02-28'],
    ['28.2.1998', 2, '2000-02-28'],
  ] as const)('is for %s after %i years %s', (date, years, end) => {
    expect(warrantyEnd(date, years)).toBe(end);
  });

  it.each(['', ' ', 'gestern', '1.5.26', '31.2.2026', '1.1.1500'])(
    'needs a day, not "%s"',
    (date) => {
      expect(warrantyEnd(date, 2)).toBeNull();
    },
  );
});

describe('chosenWarrantyYears', () => {
  it('finds the choice behind the typed end, however it is written', () => {
    expect(chosenWarrantyYears('1.5.2026', '01.05.2029')).toBe(3);
    expect(chosenWarrantyYears('29.2.2024', '28.2.2029')).toBe(5);
    expect(chosenWarrantyYears('1.5.2026', '2.5.2029')).toBeNull();
    expect(chosenWarrantyYears('1.5.2026', '')).toBeNull();
    expect(chosenWarrantyYears('1.5.2026', 'bald')).toBeNull();
    expect(chosenWarrantyYears('', '')).toBeNull();
  });
});
