import { describe, expect, it, jest } from '@jest/globals';

import { compareNames } from '../../i18n/compare-names';

describe('compareNames', () => {
  it('sorts as a German reader expects: umlauts and case alike, numbers by value', () => {
    const names = ['Zimmerei', 'Bad 10', 'ärmel', 'Bad 2', 'Arbeit', 'Öfen', 'Ofen'];

    expect(names.sort(compareNames)).toEqual([
      'Arbeit',
      'ärmel',
      'Bad 2',
      'Bad 10',
      'Öfen',
      'Ofen',
      'Zimmerei',
    ]);
  });

  it('builds its collator on first use, not on import, and only once', () => {
    const collator = jest.spyOn(Intl, 'Collator');
    try {
      jest.isolateModules(() => {
        const fresh = jest.requireActual<typeof import('../../i18n/compare-names')>(
          '../../i18n/compare-names',
        );
        expect(collator).not.toHaveBeenCalled();

        expect(fresh.compareNames('Bad 2', 'Bad 10')).toBeLessThan(0);
        expect(fresh.compareNames('Ofen', 'Bad')).toBeGreaterThan(0);
        expect(collator).toHaveBeenCalledTimes(1);
      });
    } finally {
      collator.mockRestore();
    }
  });
});
