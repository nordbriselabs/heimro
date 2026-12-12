import { describe, expect, it } from '@jest/globals';

import { isPixelCount, photoTargetSize } from '../../../domain/photos/target-size';

describe('photoTargetSize', () => {
  it.each([
    // A-F2-2: 4032 × 3024 → long edge 3000.
    [4032, 3024, 3000, 2250],
    [3024, 4032, 2250, 3000],
    [4000, 4000, 3000, 3000],
    [3001, 1000, 3000, 1000],
    [100_000, 10, 3000, 1],
    [6000, 1, 3000, 1],
  ])('scales %i × %i down to %i × %i', (width, height, targetWidth, targetHeight) => {
    expect(photoTargetSize({ widthPx: width, heightPx: height })).toEqual({
      widthPx: targetWidth,
      heightPx: targetHeight,
    });
  });

  it.each([
    [3000, 2000],
    [1200, 1600],
    [1, 1],
  ])('never enlarges a smaller image (%i × %i stays)', (width, height) => {
    expect(photoTargetSize({ widthPx: width, heightPx: height })).toEqual({
      widthPx: width,
      heightPx: height,
    });
  });
});

describe('isPixelCount', () => {
  it.each([
    [1, true],
    [4032, true],
    [0, false],
    [-1, false],
    [1.5, false],
    [Number.NaN, false],
  ])('%p → %p', (value, expected) => {
    expect(isPixelCount(value)).toBe(expected);
  });
});
