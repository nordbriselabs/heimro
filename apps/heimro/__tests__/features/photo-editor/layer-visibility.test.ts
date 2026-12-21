// The layers of the photo editor (#225) as plain functions: which markings are shown, and how a
// switch changes the hidden set. Synthetic data only.
import { describe, expect, it } from '@jest/globals';

import {
  ALL_LAYERS_SHOWN,
  visibleMarkings,
  withLayer,
} from '../../../features/photo-editor/layer-visibility';

const POWER = { id: 'a', utilityType: 'power' } as const;
const GAS = { id: 'b', utilityType: 'gas' } as const;
const POWER_2 = { id: 'c', utilityType: 'power' } as const;

describe('withLayer', () => {
  it('hides and shows a layer without changing the set it was given', () => {
    const hidden = withLayer(ALL_LAYERS_SHOWN, 'power', false);
    expect([...hidden]).toEqual(['power']);
    expect(ALL_LAYERS_SHOWN.size).toBe(0);

    const both = withLayer(hidden, 'gas', false);
    expect([...both].sort()).toEqual(['gas', 'power']);
    expect([...withLayer(both, 'power', true)]).toEqual(['gas']);
    expect([...hidden]).toEqual(['power']);
  });

  it('returns the same set when the layer already is as asked', () => {
    expect(withLayer(ALL_LAYERS_SHOWN, 'power', true)).toBe(ALL_LAYERS_SHOWN);
    const hidden = withLayer(ALL_LAYERS_SHOWN, 'power', false);
    expect(withLayer(hidden, 'power', false)).toBe(hidden);
  });
});

describe('visibleMarkings', () => {
  it('keeps every marking, as the same list, while no layer is hidden', () => {
    const markings = [POWER, GAS];
    expect(visibleMarkings(markings, ALL_LAYERS_SHOWN)).toBe(markings);
  });

  it('leaves out the markings of hidden layers and keeps the order of the rest', () => {
    const markings = [POWER, GAS, POWER_2];
    expect(visibleMarkings(markings, new Set(['gas']))).toEqual([POWER, POWER_2]);
    expect(visibleMarkings(markings, new Set(['power']))).toEqual([GAS]);
    expect(visibleMarkings(markings, new Set(['power', 'gas']))).toEqual([]);
  });
});
