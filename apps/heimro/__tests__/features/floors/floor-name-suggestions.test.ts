import { describe, expect, it } from '@jest/globals';

import {
  FLOOR_NAME_SUGGESTIONS,
  missingFloorNames,
} from '../../../features/floors/floor-name-suggestions';
import { i18n } from '../../../i18n';

const SUGGESTIONS = ['Keller', 'Erdgeschoss', 'Obergeschoss', 'Dachgeschoss'];

describe('FLOOR_NAME_SUGGESTIONS', () => {
  it('are the onboarding floor names from the basement up', () => {
    expect(FLOOR_NAME_SUGGESTIONS.map((key) => i18n.t(key))).toEqual(SUGGESTIONS);
  });
});

describe('missingFloorNames', () => {
  it('offers every suggestion in its order to a property without floors', () => {
    expect(missingFloorNames(SUGGESTIONS, [])).toEqual(SUGGESTIONS);
  });

  it('leaves out the names the property already has', () => {
    const floors = [{ name: 'Obergeschoss' }, { name: 'Erdgeschoss' }];

    expect(missingFloorNames(SUGGESTIONS, floors)).toEqual(['Keller', 'Dachgeschoss']);
  });

  it('compares without case, spaces at the ends or the form of an umlaut', () => {
    const decomposed = 'Käller';
    const floors = [{ name: 'KELLER' }, { name: ' dachgeschoss ' }, { name: decomposed }];

    expect(missingFloorNames([...SUGGESTIONS, 'Käller'], floors)).toEqual([
      'Erdgeschoss',
      'Obergeschoss',
    ]);
  });

  it('keeps a suggestion that only starts like a stored name', () => {
    expect(missingFloorNames(SUGGESTIONS, [{ name: 'Keller 2' }])).toEqual(SUGGESTIONS);
  });

  it('offers nothing when the property has every suggested floor', () => {
    const floors = SUGGESTIONS.map((name) => ({ name }));

    expect(missingFloorNames(SUGGESTIONS, floors)).toEqual([]);
  });
});
