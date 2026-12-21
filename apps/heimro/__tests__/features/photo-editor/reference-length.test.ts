// The pure rules of the reference measure (#223): reading the typed length, rounding an estimated
// length for "ca. X cm", and which marking gets one. Synthetic data only.
import { describe, expect, it } from '@jest/globals';
import type { Calibration } from '@nordbrise/home-core';

import {
  markingLengthCm,
  parseReferenceLength,
  roundedLengthCm,
} from '../../../features/photo-editor/reference-length';
import { syntheticAnnotation, syntheticPhoto } from '../../../test-support/fake-read-access';

// 1600 × 1200 px.
const PHOTO = syntheticPhoto('01900000-0000-7000-8000-0000000000a1', null);

/** 100 cm over 800 px: 0.125 cm per pixel. */
const CALIBRATION: Pick<Calibration, 'pointA' | 'pointB' | 'realLengthCm'> = {
  pointA: { x: 0.25, y: 0.5 },
  pointB: { x: 0.75, y: 0.5 },
  realLengthCm: 100,
};

describe('parseReferenceLength', () => {
  it.each([
    ['100', 100],
    ['12,5', 12.5],
    ['12.5', 12.5],
    ['  80 ', 80],
    [',5', 0.5],
    ['7,', 7],
    ['0100', 100],
  ])('reads %p as %p', (text, value) => {
    expect(parseReferenceLength(text)).toEqual({ ok: true, value });
  });

  it.each(['', '   '])('refuses the empty input %p as required', (text) => {
    expect(parseReferenceLength(text)).toEqual({ ok: false, issue: 'required' });
  });

  it.each(['0', '0,0', '-5', '-0,5', ' -12 '])('refuses %p as not above zero', (text) => {
    expect(parseReferenceLength(text)).toEqual({ ok: false, issue: 'notPositive' });
  });

  it.each(['abc', '1.234,5', '1,2,3', '12 cm', '1e3', ',', '-', '+5', 'Infinity'])(
    'refuses %p as no number',
    (text) => {
      expect(parseReferenceLength(text)).toEqual({ ok: false, issue: 'invalid' });
    },
  );
});

describe('roundedLengthCm', () => {
  it('rounds to whole centimetres from 10 cm on', () => {
    expect(roundedLengthCm(123.4)).toBe(123);
    expect(roundedLengthCm(123.5)).toBe(124);
    expect(roundedLengthCm(10)).toBe(10);
  });

  it('keeps one decimal below 10 cm', () => {
    expect(roundedLengthCm(9.94)).toBe(9.9);
    expect(roundedLengthCm(0.04)).toBe(0);
  });
});

describe('markingLengthCm', () => {
  it('estimates a line from the calibration, in pixels of the photo', () => {
    // 400 px across and 300 px down: 500 px, 62.5 cm.
    const line = syntheticAnnotation('01900000-0000-7000-8000-0000000000b1', PHOTO.id, {
      kind: 'line',
      points: [
        { x: 0.25, y: 0.25 },
        { x: 0.5, y: 0.5 },
      ],
    });
    expect(markingLengthCm(line, PHOTO, CALIBRATION)).toBeCloseTo(62.5);
  });

  it('adds up the segments of a polyline', () => {
    const polyline = syntheticAnnotation('01900000-0000-7000-8000-0000000000b2', PHOTO.id, {
      kind: 'polyline',
      points: [
        { x: 0, y: 0 },
        { x: 0.5, y: 0 },
        { x: 0.5, y: 1 },
      ],
    });
    // 800 px + 1200 px = 2000 px: 250 cm.
    expect(markingLengthCm(polyline, PHOTO, CALIBRATION)).toBeCloseTo(250);
  });

  it('gives no length without a calibration', () => {
    const line = syntheticAnnotation('01900000-0000-7000-8000-0000000000b1', PHOTO.id);
    expect(markingLengthCm(line, PHOTO, null)).toBeNull();
  });

  it('gives no length for a point', () => {
    const point = syntheticAnnotation('01900000-0000-7000-8000-0000000000b3', PHOTO.id, {
      kind: 'point',
      points: [{ x: 0.5, y: 0.5 }],
      label: 'Steckdose',
    });
    expect(markingLengthCm(point, PHOTO, CALIBRATION)).toBeNull();
  });

  it('gives no length for a calibration with both points on one pixel', () => {
    const line = syntheticAnnotation('01900000-0000-7000-8000-0000000000b1', PHOTO.id);
    const flat = { ...CALIBRATION, pointB: CALIBRATION.pointA };
    expect(markingLengthCm(line, PHOTO, flat)).toBeNull();
  });
});
