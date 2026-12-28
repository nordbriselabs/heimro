import { describe, expect, it } from '@jest/globals';

import {
  FLOOR_NAME_SUGGESTIONS,
  unusedNameSuggestions,
} from '../../../features/floors/floor-name-suggestions';
import { i18n } from '../../../i18n';

const SUGGESTIONS = ['Keller', 'Erdgeschoss', 'Obergeschoss', 'Dachgeschoss'];

describe('FLOOR_NAME_SUGGESTIONS', () => {
  it('are the onboarding floor names from the basement up', () => {
    expect(FLOOR_NAME_SUGGESTIONS.map((key) => i18n.t(key))).toEqual(SUGGESTIONS);
  });
});

describe('unusedNameSuggestions', () => {
  it('offers every suggestion in its order to a property without floors', () => {
    expect(unusedNameSuggestions(SUGGESTIONS, [])).toEqual(SUGGESTIONS);
  });

  it('leaves out the names the property already has', () => {
    const floors = [{ name: 'Obergeschoss' }, { name: 'Erdgeschoss' }];

    expect(unusedNameSuggestions(SUGGESTIONS, floors)).toEqual(['Keller', 'Dachgeschoss']);
  });

  it('compares without case, spaces at the ends or the form of an umlaut', () => {
    const decomposed = 'Käller';
    const floors = [{ name: 'KELLER' }, { name: ' dachgeschoss ' }, { name: decomposed }];

    expect(unusedNameSuggestions([...SUGGESTIONS, 'Käller'], floors)).toEqual([
      'Erdgeschoss',
      'Obergeschoss',
    ]);
  });

  it('keeps a suggestion that only starts like a stored name', () => {
    expect(unusedNameSuggestions(SUGGESTIONS, [{ name: 'Keller 2' }])).toEqual(SUGGESTIONS);
  });

  it('offers nothing when the property has every suggested floor', () => {
    const floors = SUGGESTIONS.map((name) => ({ name }));

    expect(unusedNameSuggestions(SUGGESTIONS, floors)).toEqual([]);
  });
});
