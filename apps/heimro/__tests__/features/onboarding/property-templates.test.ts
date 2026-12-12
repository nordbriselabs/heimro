import { describe, expect, it } from '@jest/globals';

import {
  DEFAULT_PROPERTY_TEMPLATE,
  PROPERTY_TEMPLATES,
  templateFloorNameKeys,
  templateLabelKey,
} from '../../../features/onboarding/property-templates';
import { i18n } from '../../../i18n';

describe('property templates', () => {
  it('offers the three templates of the spec, the detached house first and preselected', () => {
    expect(PROPERTY_TEMPLATES.map((template) => i18n.t(templateLabelKey(template)))).toEqual([
      'Einfamilienhaus',
      'Wohnung',
      'Leer',
    ]);
    expect(DEFAULT_PROPERTY_TEMPLATE).toBe('detached-house');
    expect(Object.isFrozen(PROPERTY_TEMPLATES)).toBe(true);
  });

  it('gives the detached house four floors, basement to attic (A-F1-1)', () => {
    expect(templateFloorNameKeys('detached-house').map((key) => i18n.t(key))).toEqual([
      'Keller',
      'Erdgeschoss',
      'Obergeschoss',
      'Dachgeschoss',
    ]);
  });

  it('gives the apartment one floor and the empty template none', () => {
    expect(templateFloorNameKeys('apartment').map((key) => i18n.t(key))).toEqual(['Wohnung']);
    expect(templateFloorNameKeys('empty')).toEqual([]);
  });
});
