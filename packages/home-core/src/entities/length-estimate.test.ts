import { describe, expect, it } from 'vitest';
import type { NormalizedPoint } from './drawing-format';
import {
  estimateLengthCm,
  pixelDistance,
  type CalibrationReference,
  type PhotoSize,
} from './length-estimate';

/** A landscape photo, not square, so a wrong axis scaling shows up. */
const PHOTO: PhotoSize = { widthPx: 4032, heightPx: 3024 };

/** 100 cm between x 0.1 and x 0.9 on the middle row of PHOTO. */
const CALIBRATION: CalibrationReference = {
  pointA: { x: 0.1, y: 0.5 },
  pointB: { x: 0.9, y: 0.5 },
  realLengthCm: 100,
};

const p = (x: number, y: number): NormalizedPoint => ({ x, y });

describe('pixelDistance', () => {
  it('scales x by the width and y by the height (ADR-0041 §3)', () => {
    expect(pixelDistance(p(0, 0), p(1, 0), PHOTO)).toBe(4032);
    expect(pixelDistance(p(0, 0), p(0, 1), PHOTO)).toBe(3024);
    expect(pixelDistance(p(0, 0), p(1, 1), PHOTO)).toBe(5040);
  });
});

describe('estimateLengthCm', () => {
  it('A-F4-1: a line over 50 cm of a 100 cm reference gives 50 cm ± 1 cm', () => {
    const estimate = estimateLengthCm([p(0.2, 0.1), p(0.6, 0.1)], PHOTO, CALIBRATION);

    expect(estimate.ok).toBe(true);
    if (!estimate.ok) return;
    expect(estimate.value.isEstimated).toBe(true);
    expect(estimate.value.lengthCm).toBeGreaterThanOrEqual(49);
    expect(estimate.value.lengthCm).toBeLessThanOrEqual(51);
    expect(estimate.value.lengthCm).toBeCloseTo(50, 9);
  });

  it('measures across both axes in pixels on a photo that is not square', () => {
    // 100 cm over 3225.6 px (0.8 of the width); a vertical line of 0.5 is 1512 px = 46.875 cm.
    const vertical = estimateLengthCm([p(0.3, 0.25), p(0.3, 0.75)], PHOTO, CALIBRATION);
    // A vertical reference over 3024 px = 100 cm; the full width is then 4032 / 30.24 cm.
    const upright = estimateLengthCm([p(0, 0.5), p(1, 0.5)], PHOTO, {
      pointA: p(0.5, 0),
      pointB: p(0.5, 1),
      realLengthCm: 100,
    });

    expect(vertical).toStrictEqual({
      ok: true,
      value: { lengthCm: expect.closeTo(46.875, 9), isEstimated: true },
    });
    expect(upright).toStrictEqual({
      ok: true,
      value: { lengthCm: expect.closeTo(4032 / 30.24, 9), isEstimated: true },
    });
  });

  it('sums the segments of a polyline', () => {
    // 0.4 across (50 cm), then 0.5 down (46.875 cm), then back 0.2 (25 cm).
    const estimate = estimateLengthCm(
      [p(0.1, 0.25), p(0.5, 0.25), p(0.5, 0.75), p(0.3, 0.75)],
      PHOTO,
      CALIBRATION,
    );

    expect(estimate).toStrictEqual({
      ok: true,
      value: { lengthCm: expect.closeTo(121.875, 9), isEstimated: true },
    });
  });

  it('gives 0 for a line whose points are equal (a double tap)', () => {
    expect(estimateLengthCm([p(0.4, 0.4), p(0.4, 0.4)], PHOTO, CALIBRATION)).toStrictEqual({
      ok: true,
      value: { lengthCm: 0, isEstimated: true },
    });
  });

  it('gives no estimate without a calibration', () => {
    expect(estimateLengthCm([p(0.2, 0.1), p(0.6, 0.1)], PHOTO, null)).toStrictEqual({
      ok: false,
      error: 'no-calibration',
    });
  });

  it.each([
    ['a real length of 0', { ...CALIBRATION, realLengthCm: 0 }],
    ['a negative real length', { ...CALIBRATION, realLengthCm: -10 }],
    ['a real length of NaN', { ...CALIBRATION, realLengthCm: Number.NaN }],
    ['an infinite real length', { ...CALIBRATION, realLengthCm: Number.POSITIVE_INFINITY }],
    ['equal points', { ...CALIBRATION, pointB: CALIBRATION.pointA }],
    ['a point outside the photo', { ...CALIBRATION, pointB: p(1.5, 0.5) }],
    ['a point with NaN', { ...CALIBRATION, pointA: p(Number.NaN, 0.5) }],
  ])('refuses a calibration with %s, never dividing by zero', (_case, calibration) => {
    expect(estimateLengthCm([p(0.2, 0.1), p(0.6, 0.1)], PHOTO, calibration)).toStrictEqual({
      ok: false,
      error: 'invalid-calibration',
    });
  });

  it.each([
    ['no points', []],
    ['one point', [p(0.2, 0.2)]],
    ['a point outside the photo', [p(0.2, 0.2), p(0.2, -0.1)]],
    ['a coordinate that is no finite number', [p(0.2, 0.2), p(Number.POSITIVE_INFINITY, 0.2)]],
    ['a coordinate that is no number', [p(0.2, 0.2), { x: '0.3', y: 0.2 } as never]],
    ['points that are no array', 'line' as never],
  ])('refuses %s', (_case, points) => {
    expect(estimateLengthCm(points, PHOTO, CALIBRATION)).toStrictEqual({
      ok: false,
      error: 'invalid-points',
    });
  });

  it.each([
    ['a width of 0', { widthPx: 0, heightPx: 3024 }],
    ['a negative height', { widthPx: 4032, heightPx: -1 }],
    ['a width of NaN', { widthPx: Number.NaN, heightPx: 3024 }],
    ['an infinite height', { widthPx: 4032, heightPx: Number.POSITIVE_INFINITY }],
  ])('refuses a photo size with %s', (_case, size) => {
    expect(estimateLengthCm([p(0.2, 0.1), p(0.6, 0.1)], size, CALIBRATION)).toStrictEqual({
      ok: false,
      error: 'invalid-photo-size',
    });
  });

  it('checks the photo size before the calibration, and that before the points', () => {
    expect(estimateLengthCm([], { widthPx: 0, heightPx: 0 }, null)).toStrictEqual({
      ok: false,
      error: 'invalid-photo-size',
    });
    expect(estimateLengthCm([], PHOTO, null)).toStrictEqual({
      ok: false,
      error: 'no-calibration',
    });
  });
});
