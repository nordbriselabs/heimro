import { describe, expect, it } from 'vitest';
import {
  alignmentErrorPx,
  applyAlignmentTransform,
  computeAlignmentTransform,
  invertAlignmentTransform,
  type AlignmentTransform,
  type ControlPointPair,
} from './alignment-geometry';
import type { NormalizedPoint } from './drawing-format';
import type { PhotoSize } from './length-estimate';

/** The base photo: landscape, not square, so a rotation in normalised space would shear. */
const BASE: PhotoSize = { widthPx: 3000, heightPx: 2000 };
/** The overlay photo: portrait and of another size than the base photo. */
const OVERLAY: PhotoSize = { widthPx: 1500, heightPx: 2250 };

const p = (x: number, y: number): NormalizedPoint => ({ x, y });

/** A synthetic ground truth in base pixels: the overlay turned 7.5° clockwise, scaled by 1.3. */
const TRUTH: AlignmentTransform = { tx: 0.12, ty: -0.05, scale: 1.3, rotation: 7.5 };

/** Ground-truth mapping written out here, independent of the code under test. */
function truthMap(point: NormalizedPoint): NormalizedPoint {
  const theta = (TRUTH.rotation * Math.PI) / 180;
  const px = point.x * OVERLAY.widthPx;
  const py = point.y * OVERLAY.heightPx;
  const bx = TRUTH.scale * (Math.cos(theta) * px - Math.sin(theta) * py) + TRUTH.tx * BASE.widthPx;
  const by = TRUTH.scale * (Math.sin(theta) * px + Math.cos(theta) * py) + TRUTH.ty * BASE.heightPx;
  return p(bx / BASE.widthPx, by / BASE.heightPx);
}

const pair = (overlay: NormalizedPoint): ControlPointPair => ({ base: truthMap(overlay), overlay });

const TRUTH_PAIRS = [pair(p(0.15, 0.2)), pair(p(0.7, 0.65))] as const;

function valueOf<T, E>(result: { ok: true; value: T } | { ok: false; error: E }): T {
  if (!result.ok) throw new Error(`expected success, got ${String(result.error)}`);
  return result.value;
}

/** Distance between two normalised base points in base pixels. */
function basePixelDistance(a: NormalizedPoint, b: NormalizedPoint): number {
  return Math.hypot((a.x - b.x) * BASE.widthPx, (a.y - b.y) * BASE.heightPx);
}

describe('computeAlignmentTransform', () => {
  it('recovers translation, rotation and scale from two point pairs', () => {
    const transform = valueOf(computeAlignmentTransform(TRUTH_PAIRS, BASE, OVERLAY));

    expect(transform.tx).toBeCloseTo(TRUTH.tx, 10);
    expect(transform.ty).toBeCloseTo(TRUTH.ty, 10);
    expect(transform.scale).toBeCloseTo(TRUTH.scale, 10);
    expect(transform.rotation).toBeCloseTo(TRUTH.rotation, 10);
  });

  it('gives the identity for the same points on photos of the same size', () => {
    const pairs = [
      { base: p(0.1, 0.2), overlay: p(0.1, 0.2) },
      { base: p(0.8, 0.9), overlay: p(0.8, 0.9) },
    ] as const;

    const transform = valueOf(computeAlignmentTransform(pairs, BASE, BASE));

    expect(transform.tx).toBeCloseTo(0, 12);
    expect(transform.ty).toBeCloseTo(0, 12);
    expect(transform.scale).toBeCloseTo(1, 12);
    expect(transform.rotation).toBeCloseTo(0, 12);
  });

  it('measures in pixels, so a non-square photo is not sheared', () => {
    // Base segment from (0,0) to (1,1) is 3000 × 2000 px: its angle is atan(2000 / 3000),
    // not the 45° a computation on normalised values would give.
    const square: PhotoSize = { widthPx: 1000, heightPx: 1000 };
    const pairs = [
      { base: p(0, 0), overlay: p(0, 0) },
      { base: p(1, 1), overlay: p(1, 0) },
    ] as const;

    const transform = valueOf(computeAlignmentTransform(pairs, BASE, square));

    expect(transform.rotation).toBeCloseTo((Math.atan2(2000, 3000) * 180) / Math.PI, 10);
    expect(transform.scale).toBeCloseTo(Math.hypot(3000, 2000) / 1000, 10);
  });

  it('turns positive clockwise on screen (y downwards)', () => {
    // Overlay segment points right; base segment points down: a quarter turn clockwise.
    const pairs = [
      { base: p(0.5, 0.25), overlay: p(0.25, 0.5) },
      { base: p(0.5, 0.75), overlay: p(0.75, 0.5) },
    ] as const;
    const square: PhotoSize = { widthPx: 1000, heightPx: 1000 };

    const transform = valueOf(computeAlignmentTransform(pairs, square, square));

    expect(transform.rotation).toBeCloseTo(90, 10);
    expect(transform.scale).toBeCloseTo(1, 10);
  });

  it('normalises the rotation to (-180, 180]', () => {
    const square: PhotoSize = { widthPx: 1000, heightPx: 1000 };
    // Base segment points left, overlay segment right: a half turn, written as 180.
    const halfTurn = valueOf(
      computeAlignmentTransform(
        [
          { base: p(0.75, 0.5), overlay: p(0.25, 0.5) },
          { base: p(0.25, 0.5), overlay: p(0.75, 0.5) },
        ],
        square,
        square,
      ),
    );
    // Overlay points down-left (135°), base points up-left (-135°): raw -270 → 90.
    const wrapped = valueOf(
      computeAlignmentTransform(
        [
          { base: p(0.6, 0.6), overlay: p(0.6, 0.4) },
          { base: p(0.4, 0.4), overlay: p(0.4, 0.6) },
        ],
        square,
        square,
      ),
    );
    // Overlay points up (-90°), base points down-left (135°): raw 225 → -135.
    const negative = valueOf(
      computeAlignmentTransform(
        [
          { base: p(0.5, 0.5), overlay: p(0.5, 0.5) },
          { base: p(0.4, 0.6), overlay: p(0.5, 0.4) },
        ],
        square,
        square,
      ),
    );

    expect(halfTurn.rotation).toBe(180);
    expect(wrapped.rotation).toBeCloseTo(90, 10);
    expect(negative.rotation).toBeCloseTo(-135, 10);
  });

  it('wraps a raw angle at or below -180 into the range', () => {
    const square: PhotoSize = { widthPx: 1000, heightPx: 1000 };
    // Overlay angle 135° (down-left), base angle -90° (up): raw -225 → 135.
    const transform = valueOf(
      computeAlignmentTransform(
        [
          { base: p(0.5, 0.5), overlay: p(0.5, 0.5) },
          { base: p(0.5, 0.4), overlay: p(0.4, 0.6) },
        ],
        square,
        square,
      ),
    );

    expect(transform.rotation).toBeCloseTo(135, 10);
  });

  it('refuses coincident points on the overlay photo without dividing by zero', () => {
    const pairs = [
      { base: p(0.1, 0.1), overlay: p(0.3, 0.3) },
      { base: p(0.9, 0.9), overlay: p(0.3, 0.3) },
    ] as const;

    expect(computeAlignmentTransform(pairs, BASE, OVERLAY)).toStrictEqual({
      ok: false,
      error: 'coincident-points',
    });
  });

  it('refuses coincident points on the base photo', () => {
    const pairs = [
      { base: p(0.4, 0.4), overlay: p(0.1, 0.1) },
      { base: p(0.4, 0.4), overlay: p(0.9, 0.9) },
    ] as const;

    expect(computeAlignmentTransform(pairs, BASE, OVERLAY)).toStrictEqual({
      ok: false,
      error: 'coincident-points',
    });
  });

  it.each([
    ['zero width', { widthPx: 0, heightPx: 100 }],
    ['negative height', { widthPx: 100, heightPx: -1 }],
    ['NaN', { widthPx: Number.NaN, heightPx: 100 }],
    ['Infinity', { widthPx: Number.POSITIVE_INFINITY, heightPx: 100 }],
    ['no object', null as unknown as PhotoSize],
  ])('refuses a photo size with %s', (_label, size) => {
    expect(computeAlignmentTransform(TRUTH_PAIRS, size, OVERLAY)).toStrictEqual({
      ok: false,
      error: 'invalid-photo-size',
    });
    expect(computeAlignmentTransform(TRUTH_PAIRS, BASE, size)).toStrictEqual({
      ok: false,
      error: 'invalid-photo-size',
    });
  });

  it.each([
    ['x above 1', p(1.01, 0.5)],
    ['y below 0', p(0.5, -0.01)],
    ['NaN', p(Number.NaN, 0.5)],
    ['a string', { x: '0.5', y: 0.5 } as unknown as NormalizedPoint],
  ])('refuses a control point with %s', (_label, bad) => {
    const good = TRUTH_PAIRS[1];
    expect(
      computeAlignmentTransform([{ base: bad, overlay: p(0.1, 0.1) }, good], BASE, OVERLAY),
    ).toStrictEqual({ ok: false, error: 'invalid-points' });
    expect(
      computeAlignmentTransform([{ base: p(0.1, 0.1), overlay: bad }, good], BASE, OVERLAY),
    ).toStrictEqual({ ok: false, error: 'invalid-points' });
  });

  it('refuses anything but exactly two pairs', () => {
    const one = [TRUTH_PAIRS[0]] as unknown as readonly [ControlPointPair, ControlPointPair];
    const three = [...TRUTH_PAIRS, TRUTH_PAIRS[0]] as unknown as readonly [
      ControlPointPair,
      ControlPointPair,
    ];
    const notArray = null as unknown as readonly [ControlPointPair, ControlPointPair];
    const nullPair = [null, TRUTH_PAIRS[1]] as unknown as readonly [
      ControlPointPair,
      ControlPointPair,
    ];

    for (const pairs of [one, three, notArray, nullPair]) {
      expect(computeAlignmentTransform(pairs, BASE, OVERLAY)).toStrictEqual({
        ok: false,
        error: 'invalid-points',
      });
    }
  });
});

describe('applyAlignmentTransform', () => {
  it('maps overlay points as the ground truth does, in pixels of both files', () => {
    for (const point of [p(0, 0), p(1, 1), p(0.3, 0.8), p(0.95, 0.05)]) {
      const mapped = valueOf(applyAlignmentTransform(TRUTH, point, OVERLAY, BASE));
      const expected = truthMap(point);
      expect(mapped.x).toBeCloseTo(expected.x, 12);
      expect(mapped.y).toBeCloseTo(expected.y, 12);
    }
  });

  it('may map a point outside 0–1; the caller decides what that means', () => {
    const shifted: AlignmentTransform = { tx: 0.9, ty: 0, scale: 1, rotation: 0 };

    expect(applyAlignmentTransform(shifted, p(0.5, 0.5), BASE, BASE)).toStrictEqual({
      ok: true,
      value: { x: expect.closeTo(1.4, 12), y: expect.closeTo(0.5, 12) },
    });
  });

  it.each([
    ['zero scale', { ...TRUTH, scale: 0 }],
    ['negative scale', { ...TRUTH, scale: -1 }],
    ['NaN tx', { ...TRUTH, tx: Number.NaN }],
    ['infinite ty', { ...TRUTH, ty: Number.POSITIVE_INFINITY }],
    ['NaN rotation', { ...TRUTH, rotation: Number.NaN }],
    ['missing scale', { tx: 0, ty: 0, rotation: 0 } as unknown as AlignmentTransform],
    ['null', null as unknown as AlignmentTransform],
  ])('refuses a transform with %s', (_label, transform) => {
    expect(applyAlignmentTransform(transform, p(0.5, 0.5), OVERLAY, BASE)).toStrictEqual({
      ok: false,
      error: 'invalid-transform',
    });
  });

  it('refuses an invalid photo size or a point that is no finite number', () => {
    expect(
      applyAlignmentTransform(TRUTH, p(0.5, 0.5), { widthPx: 0, heightPx: 1 }, BASE),
    ).toStrictEqual({ ok: false, error: 'invalid-photo-size' });
    expect(
      applyAlignmentTransform(TRUTH, p(0.5, 0.5), OVERLAY, { widthPx: 1, heightPx: 0 }),
    ).toStrictEqual({ ok: false, error: 'invalid-photo-size' });
    expect(applyAlignmentTransform(TRUTH, p(Number.NaN, 0.5), OVERLAY, BASE)).toStrictEqual({
      ok: false,
      error: 'invalid-points',
    });
    expect(
      applyAlignmentTransform(TRUTH, null as unknown as NormalizedPoint, OVERLAY, BASE),
    ).toStrictEqual({ ok: false, error: 'invalid-points' });
  });
});

describe('invertAlignmentTransform', () => {
  it('maps back to the overlay: the round trip is exact up to rounding', () => {
    const inverse = valueOf(invertAlignmentTransform(TRUTH, OVERLAY, BASE));

    for (const point of [p(0, 0), p(1, 1), p(0.3, 0.8), p(0.95, 0.05)]) {
      const there = valueOf(applyAlignmentTransform(TRUTH, point, OVERLAY, BASE));
      const back = valueOf(applyAlignmentTransform(inverse, there, BASE, OVERLAY));
      expect(back.x).toBeCloseTo(point.x, 12);
      expect(back.y).toBeCloseTo(point.y, 12);
    }
  });

  it('inverts scale and rotation, and inverting twice gives the transform back', () => {
    const inverse = valueOf(invertAlignmentTransform(TRUTH, OVERLAY, BASE));
    const again = valueOf(invertAlignmentTransform(inverse, BASE, OVERLAY));

    expect(inverse.scale).toBeCloseTo(1 / TRUTH.scale, 12);
    expect(inverse.rotation).toBeCloseTo(-TRUTH.rotation, 12);
    expect(again.tx).toBeCloseTo(TRUTH.tx, 12);
    expect(again.ty).toBeCloseTo(TRUTH.ty, 12);
    expect(again.scale).toBeCloseTo(TRUTH.scale, 12);
    expect(again.rotation).toBeCloseTo(TRUTH.rotation, 12);
  });

  it('keeps a half turn at 180 and writes no -0', () => {
    const halfTurn = valueOf(
      invertAlignmentTransform({ tx: 1, ty: 1, scale: 1, rotation: 180 }, BASE, BASE),
    );
    const minusHalfTurn = valueOf(
      invertAlignmentTransform({ tx: 1, ty: 1, scale: 1, rotation: -180 }, BASE, BASE),
    );
    const none = valueOf(
      invertAlignmentTransform({ tx: 0, ty: 0, scale: 1, rotation: 0 }, BASE, BASE),
    );

    expect(halfTurn.rotation).toBe(180);
    expect(minusHalfTurn.rotation).toBe(180);
    expect(Object.is(none.rotation, 0)).toBe(true);
    expect(Object.is(none.tx, 0)).toBe(true);
    expect(Object.is(none.ty, 0)).toBe(true);
  });

  it('refuses an invalid transform or photo size', () => {
    expect(invertAlignmentTransform({ ...TRUTH, scale: 0 }, OVERLAY, BASE)).toStrictEqual({
      ok: false,
      error: 'invalid-transform',
    });
    expect(invertAlignmentTransform(TRUTH, { widthPx: 0, heightPx: 1 }, OVERLAY)).toStrictEqual({
      ok: false,
      error: 'invalid-photo-size',
    });
  });
});

describe('alignmentErrorPx', () => {
  it('A-F7-1: two synthetic point sets deviate at the points by ≤ 2 % of the image width', () => {
    const transform = valueOf(computeAlignmentTransform(TRUTH_PAIRS, BASE, OVERLAY));
    const errorPx = valueOf(alignmentErrorPx(transform, TRUTH_PAIRS, BASE, OVERLAY));

    expect(errorPx).toBeLessThanOrEqual(0.02 * BASE.widthPx);
    expect(errorPx).toBeLessThan(1e-6);
  });

  it('A-F7-1: a second point set, with the transform rounded as a writer stores it', () => {
    // Photos at the ADR-0027 bound (3000 px long edge), the overlay smaller and turned the other way.
    const base: PhotoSize = { widthPx: 2250, heightPx: 3000 };
    const overlay: PhotoSize = { widthPx: 1200, heightPx: 900 };
    const pairs = [
      { base: p(0.21, 0.33), overlay: p(0.18, 0.27) },
      { base: p(0.79, 0.61), overlay: p(0.84, 0.72) },
    ] as const;
    const exact = valueOf(computeAlignmentTransform(pairs, base, overlay));
    const round = (value: number, places: number) =>
      Math.round(value * 10 ** places) / 10 ** places;
    const stored: AlignmentTransform = {
      tx: round(exact.tx, 6),
      ty: round(exact.ty, 6),
      scale: round(exact.scale, 6),
      rotation: round(exact.rotation, 4),
    };

    const errorPx = valueOf(alignmentErrorPx(stored, pairs, base, overlay));

    expect(errorPx).toBeLessThanOrEqual(0.02 * base.widthPx);
    expect(errorPx).toBeLessThan(1);
  });

  it('is the larger of the two control-point distances in base pixels', () => {
    // A hand shift of 30 base pixels to the right and the first point 40 px off on top.
    const exact = valueOf(computeAlignmentTransform(TRUTH_PAIRS, BASE, OVERLAY));
    const moved: AlignmentTransform = { ...exact, tx: exact.tx + 30 / BASE.widthPx };
    const shiftedFirst: readonly [ControlPointPair, ControlPointPair] = [
      {
        base: p(TRUTH_PAIRS[0].base.x, TRUTH_PAIRS[0].base.y + 40 / BASE.heightPx),
        overlay: TRUTH_PAIRS[0].overlay,
      },
      TRUTH_PAIRS[1],
    ];

    const shiftOnly = valueOf(alignmentErrorPx(moved, TRUTH_PAIRS, BASE, OVERLAY));
    const both = valueOf(alignmentErrorPx(moved, shiftedFirst, BASE, OVERLAY));

    expect(shiftOnly).toBeCloseTo(30, 8);
    expect(both).toBeCloseTo(50, 8);
  });

  it('matches the distance between mapped and base points measured independently', () => {
    const exact = valueOf(computeAlignmentTransform(TRUTH_PAIRS, BASE, OVERLAY));
    const tilted: AlignmentTransform = { ...exact, rotation: exact.rotation + 1 };
    const expected = Math.max(
      ...TRUTH_PAIRS.map(({ base, overlay }) =>
        basePixelDistance(valueOf(applyAlignmentTransform(tilted, overlay, OVERLAY, BASE)), base),
      ),
    );

    expect(valueOf(alignmentErrorPx(tilted, TRUTH_PAIRS, BASE, OVERLAY))).toBeCloseTo(expected, 9);
  });

  it('refuses invalid input with the same codes as the other functions', () => {
    expect(alignmentErrorPx({ ...TRUTH, scale: -1 }, TRUTH_PAIRS, BASE, OVERLAY)).toStrictEqual({
      ok: false,
      error: 'invalid-transform',
    });
    expect(
      alignmentErrorPx(TRUTH, TRUTH_PAIRS, { widthPx: 1, heightPx: Number.NaN }, OVERLAY),
    ).toStrictEqual({ ok: false, error: 'invalid-photo-size' });
    expect(
      alignmentErrorPx(
        TRUTH,
        [TRUTH_PAIRS[0]] as unknown as readonly [ControlPointPair, ControlPointPair],
        BASE,
        OVERLAY,
      ),
    ).toStrictEqual({ ok: false, error: 'invalid-points' });
  });
});
