// Reading a typed distance and picking the shown distance per reference (#224). Synthetic data.
import { describe, expect, it } from '@jest/globals';
import type { Measurement } from '@nordbrise/home-core';

import { latestByReference, parseDistance } from '../../../features/photo-editor/distance-input';

describe('parseDistance', () => {
  it.each([
    ['30', 30],
    ['0', 0],
    ['30,5', 30.5],
    ['30.5', 30.5],
    [' 12 ', 12],
    ['007', 7],
    ['10000', 10_000],
    ['10000,0', 10_000],
  ])('reads %j as %d cm', (text, distanceCm) => {
    expect(parseDistance(text)).toEqual({ ok: true, distanceCm });
  });

  it.each([
    ['', 'empty'],
    ['   ', 'empty'],
    ['abc', 'notANumber'],
    ['30 cm', 'notANumber'],
    ['1e3', 'notANumber'],
    ['30,', 'notANumber'],
    [',5', 'notANumber'],
    ['1,2,3', 'notANumber'],
    ["1'234", 'notANumber'],
    ['+5', 'notANumber'],
    ['-5', 'negative'],
    ['-0', 'negative'],
    ['-2,5', 'negative'],
    ['10000,1', 'tooLarge'],
    ['12000', 'tooLarge'],
    ['30,25', 'tooPrecise'],
    // A thousands separator is refused, never read as 1.234 cm.
    ['1.234', 'tooPrecise'],
    ['1,234', 'tooPrecise'],
  ])('refuses %j as %s', (text, problem) => {
    expect(parseDistance(text)).toEqual({ ok: false, problem });
  });
});

function measurement(
  id: string,
  reference: Measurement['reference'],
  distanceCm: number,
): Measurement {
  return {
    id,
    annotationId: '01900000-0000-7000-8000-0000000000b1',
    reference,
    distanceCm,
    isEstimated: false,
    createdAt: 1_764_000_000_000,
    updatedAt: 1_764_000_000_000,
    deletedAt: null,
  };
}

describe('latestByReference', () => {
  it('is empty without measurements', () => {
    expect(latestByReference([])).toEqual([]);
  });

  it('keeps the newest per reference, in the order floor, ceiling, left, right', () => {
    const right = measurement('m1', 'right', 40);
    const oldFloor = measurement('m2', 'floor', 10);
    const newFloor = measurement('m3', 'floor', 12);
    const ceiling = measurement('m4', 'ceiling', 120);

    expect(latestByReference([right, oldFloor, newFloor, ceiling])).toEqual([
      newFloor,
      ceiling,
      right,
    ]);
  });
});
