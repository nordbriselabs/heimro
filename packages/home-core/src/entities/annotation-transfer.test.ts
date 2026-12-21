/**
 * `transferAnnotationPoints` (#251, ADR-0043 §7): the points of an overlay marking mapped onto the
 * base photo, rounded and checked as ADR-0041 §1 says, or a fixed code. Synthetic values only.
 */
import { describe, expect, it } from 'vitest';
import type { AlignmentTransform } from './alignment-geometry';
import { transferAnnotationPoints } from './annotation-transfer';
import type { NormalizedPoint } from './drawing-format';
import type { PhotoSize } from './length-estimate';

const BASE: PhotoSize = { widthPx: 4000, heightPx: 3000 };
const OVERLAY: PhotoSize = { widthPx: 2000, heightPx: 1500 };

/** The overlay at half the base's pixels, scaled by 2 and moved by a tenth: easy to check by hand. */
const SHIFT: AlignmentTransform = { tx: 0.1, ty: 0.05, scale: 2, rotation: 0 };

const p = (x: number, y: number): NormalizedPoint => ({ x, y });

describe('transferAnnotationPoints', () => {
  it('maps every point onto the base photo and writes the ADR-0041 text', () => {
    const result = transferAnnotationPoints(
      'line',
      [p(0.2, 0.4), p(0.6, 0.4)],
      SHIFT,
      OVERLAY,
      BASE,
    );

    expect(result).toEqual({
      ok: true,
      value: '{"v":1,"points":[{"x":0.3,"y":0.45},{"x":0.7,"y":0.45}]}',
    });
  });

  it('rounds every mapped coordinate to 6 decimal places', () => {
    const turned: AlignmentTransform = { tx: 0.5, ty: 0.5, scale: 1, rotation: 30 };

    const result = transferAnnotationPoints('point', [p(0.1, 0.1)], turned, BASE, BASE);

    if (!result.ok) throw new Error('expected success');
    const theta = Math.PI / 6;
    const px = 0.1 * BASE.widthPx;
    const py = 0.1 * BASE.heightPx;
    const x = (Math.cos(theta) * px - Math.sin(theta) * py) / BASE.widthPx + 0.5;
    const y = (Math.sin(theta) * px + Math.cos(theta) * py) / BASE.heightPx + 0.5;
    const round = (value: number) => Math.round(value * 1e6) / 1e6;
    expect(JSON.parse(result.value)).toEqual({ v: 1, points: [{ x: round(x), y: round(y) }] });
    expect(round(x)).not.toBe(x);
  });

  it('keeps a point that lands exactly on the edge of the base photo', () => {
    const identity: AlignmentTransform = { tx: 0, ty: 0, scale: 1, rotation: 0 };

    expect(transferAnnotationPoints('line', [p(0, 0), p(1, 1)], identity, BASE, BASE)).toEqual({
      ok: true,
      value: '{"v":1,"points":[{"x":0,"y":0},{"x":1,"y":1}]}',
    });
  });

  it.each([
    ['left', p(0, 0.5), { ...SHIFT, tx: -0.01 }],
    ['top', p(0.5, 0), { ...SHIFT, ty: -0.01 }],
    ['right', p(0.5, 0.5), { ...SHIFT, tx: 0.51 }],
  ])(
    'refuses a marking with a point beyond the %s edge, never clamping it',
    (_e, point, transform) => {
      expect(
        transferAnnotationPoints('polyline', [p(0.25, 0.25), point], transform, OVERLAY, BASE),
      ).toEqual({ ok: false, error: 'outside-photo' });
    },
  );

  it.each([Number.NaN, Number.POSITIVE_INFINITY])(
    'refuses a point with a coordinate of %s, never transferring it',
    (value) => {
      expect(
        transferAnnotationPoints('line', [p(0.2, 0.2), p(value, 0.2)], SHIFT, OVERLAY, BASE),
      ).toEqual({ ok: false, error: 'outside-photo' });
    },
  );

  it('refuses points whose number does not fit the kind', () => {
    expect(
      transferAnnotationPoints('point', [p(0.2, 0.2), p(0.3, 0.3)], SHIFT, OVERLAY, BASE),
    ).toEqual({ ok: false, error: 'outside-photo' });
  });

  it.each([
    ['a width of 0', { widthPx: 0, heightPx: 1500 }],
    ['a negative width', { widthPx: -1, heightPx: 1500 }],
    ['an infinite height', { widthPx: 2000, heightPx: Number.POSITIVE_INFINITY }],
    ['a NaN height', { widthPx: 2000, heightPx: Number.NaN }],
  ])('refuses %s of either photo as invalid-photo-size before mapping', (_c, size) => {
    const point = [p(0.2, 0.2)];

    expect(transferAnnotationPoints('point', point, SHIFT, size, BASE)).toEqual({
      ok: false,
      error: 'invalid-photo-size',
    });
    expect(transferAnnotationPoints('point', point, SHIFT, OVERLAY, size)).toEqual({
      ok: false,
      error: 'invalid-photo-size',
    });
  });
});
