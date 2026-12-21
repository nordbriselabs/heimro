// One fixed colour per utility and the legend's counts (#219).
import { describe, expect, it } from '@jest/globals';

import {
  countByUtility,
  UTILITY_COLORS,
  UTILITY_ORDER,
} from '../../../features/photo-editor/utility-colors';
import { de } from '../../../i18n/de';

describe('UTILITY_COLORS', () => {
  it('gives every utility its own colour', () => {
    const colors = Object.values(UTILITY_COLORS);

    expect(new Set(colors).size).toBe(colors.length);
  });

  it('has a label for every utility it colours, so colour is never the only difference', () => {
    expect(Object.keys(de.utilityType).sort()).toEqual(Object.keys(UTILITY_COLORS).sort());
  });
});

describe('UTILITY_ORDER', () => {
  it('offers all eight utilities in the order of their colours (#220)', () => {
    expect(UTILITY_ORDER).toEqual([
      'power',
      'water_cold',
      'water_hot',
      'heating',
      'sewage',
      'network',
      'gas',
      'other',
    ]);
  });
});

describe('countByUtility', () => {
  it('counts the markings per utility in the fixed order, not in drawing order', () => {
    expect(
      countByUtility([
        { utilityType: 'gas' },
        { utilityType: 'power' },
        { utilityType: 'gas' },
        { utilityType: 'water_cold' },
      ]),
    ).toEqual([
      { utility: 'power', count: 1 },
      { utility: 'water_cold', count: 1 },
      { utility: 'gas', count: 2 },
    ]);
  });

  it('lists nothing for no markings', () => {
    expect(countByUtility([])).toEqual([]);
  });
});
