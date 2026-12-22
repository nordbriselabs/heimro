// The thresholds of ADR-0043 §5 just at and just beyond each bound, the size check of §1 (also NaN,
// which no stored size can be), and that adjusting warns exactly as the stored result would.
// Synthetic numbers only.
import { describe, expect, it } from 'vitest';
import type { AlignmentTransform, ControlPointPair } from './alignment-geometry';
import { adjustedAlignmentWarnings, alignmentWarnings } from './alignment-warnings';
import type { PhotoSize } from './length-estimate';

/** 2 % of the width are 60 px; the long edge is the height, so the two never mix up unnoticed. */
const BASE: PhotoSize = { widthPx: 3000, heightPx: 4000 };
/** Half as large, long edge sideways: a relative scale of `r` is a `scale` of `2 * r`. */
const OVERLAY: PhotoSize = { widthPx: 2000, heightPx: 1500 };

const FITTING: AlignmentTransform = { tx: 0, ty: 0, scale: 2, rotation: 0 };

function warningsOf(change: Partial<AlignmentTransform>, errorPx = 0) {
  return alignmentWarnings({ transform: { ...FITTING, ...change }, errorPx }, BASE, OVERLAY);
}

describe('alignmentWarnings', () => {
  it.each([
    [0, []],
    [59.99, []],
    [60, []],
    [60.01, ['error']],
  ])('checks an error of %d px against 2 %% of the base width', (errorPx, value) => {
    expect(warningsOf({}, errorPx)).toEqual({ ok: true, value });
  });

  it.each([
    [0.999999, ['scale']],
    [1, []],
    [1.000001, []],
    [3.999999, []],
    [4, []],
    [4.000001, ['scale']],
  ])('checks a scale of %d relative to the long edges', (scale, value) => {
    expect(warningsOf({ scale })).toEqual({ ok: true, value });
  });

  it.each([
    [15, []],
    [-15, []],
    [15.0001, ['rotation']],
    [-15.0001, ['rotation']],
    [180, ['rotation']],
    [-180, ['rotation']],
  ])('checks a rotation of %d degrees', (rotation, value) => {
    expect(warningsOf({ rotation })).toEqual({ ok: true, value });
  });

  it('names everything that lies beyond its threshold, in a fixed order', () => {
    expect(warningsOf({ scale: 5, rotation: 20 }, 100)).toEqual({
      ok: true,
      value: ['error', 'scale', 'rotation'],
    });
  });

  it.each([0, -1, Number.POSITIVE_INFINITY, Number.NaN])(
    'gives no result for a photo size of %d',
    (size) => {
      const alignment = { transform: { ...FITTING, rotation: 90 }, errorPx: 1000 };
      const failure = { ok: false, error: 'invalid-photo-size' };
      for (const broken of [
        { widthPx: size, heightPx: 1500 },
        { widthPx: 2000, heightPx: size },
      ]) {
        expect(alignmentWarnings(alignment, broken, OVERLAY)).toEqual(failure);
        expect(alignmentWarnings(alignment, BASE, broken)).toEqual(failure);
      }
    },
  );

  it.each([-1, Number.POSITIVE_INFINITY, Number.NaN])(
    'gives no result for an error of %d px',
    (errorPx) => {
      expect(warningsOf({}, errorPx)).toEqual({ ok: false, error: 'invalid-error-px' });
    },
  );

  it('gives no result for a transform that is none', () => {
    expect(warningsOf({ rotation: Number.NaN })).toEqual({ ok: false, error: 'invalid-transform' });
  });
});

describe('adjustedAlignmentWarnings', () => {
  const SQUARE: PhotoSize = { widthPx: 1000, heightPx: 1000 };
  const SAME: AlignmentTransform = { tx: 0, ty: 0, scale: 1, rotation: 0 };
  const point = { x: 0.5, y: 0.5 };
  const pairs: readonly [ControlPointPair, ControlPointPair] = [
    { base: { x: 0, y: 0 }, overlay: { x: 0, y: 0 } },
    { base: point, overlay: point },
  ];
  const adjusted = (change: Partial<AlignmentTransform>, size = SQUARE) =>
    adjustedAlignmentWarnings({ ...SAME, ...change }, pairs, size, SQUARE);

  it('computes the error from the control points', () => {
    expect(adjusted({ tx: 0.02 })).toEqual({ ok: true, value: [] });
    expect(adjusted({ tx: 0.0201 })).toEqual({ ok: true, value: ['error'] });
  });

  it('rounds as the repository does, so saving never changes the warnings', () => {
    // 20.004 px is stored as 20 px, 20.006 px as 20.01 px.
    expect(adjusted({ tx: 0.020004 })).toEqual({ ok: true, value: [] });
    expect(adjusted({ tx: 0.020006 })).toEqual({ ok: true, value: ['error'] });
    // The turn is stored as 15 and 15.0001 degrees.
    const turned = (rotation: number) => {
      const result = adjusted({ rotation });
      return result.ok && result.value.includes('rotation');
    };
    expect(turned(15.00004)).toBe(false);
    expect(turned(15.00006)).toBe(true);
  });

  it('gives no result where the repository would refuse the transform', () => {
    expect(adjusted({ tx: 101 })).toEqual({ ok: false, error: 'invalid-transform' });
    expect(adjusted({ scale: Number.NaN })).toEqual({ ok: false, error: 'invalid-transform' });
  });

  it('gives no result for an invalid photo size, or an error too large for a number', () => {
    expect(adjusted({}, { widthPx: 0, heightPx: 1000 })).toEqual({
      ok: false,
      error: 'invalid-photo-size',
    });
    expect(adjusted({ tx: 100 }, { widthPx: Number.MAX_VALUE, heightPx: 1000 })).toEqual({
      ok: false,
      error: 'invalid-error-px',
    });
  });
});
