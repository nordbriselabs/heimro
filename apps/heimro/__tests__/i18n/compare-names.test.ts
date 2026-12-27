import { describe, expect, it } from '@jest/globals';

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
});
