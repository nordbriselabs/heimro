// The arithmetic of fine-tuning an alignment (#255): a gesture's zoom, turn and move applied to the
// stored transform about the fingers' place, within the bounds of ADR-0043 §2. Checked against
// home-core's own `applyAlignmentTransform`. Synthetic numbers only.
import { describe, expect, it } from '@jest/globals';
import {
  ALIGNMENT_SCALE_MAX,
  ALIGNMENT_SCALE_MIN,
  ALIGNMENT_TRANSLATION_LIMIT,
  applyAlignmentTransform,
  type AlignmentTransform,
  type NormalizedPoint,
} from '@nordbrise/home-core';

import {
  adjustTransform,
  pixelMove,
  toBaseMove,
  toBasePoint,
  type TransformChange,
} from '../../../features/overlay/fine-tune-geometry';

// Different sizes and shapes, so an error in normalised instead of pixel space would show.
const BASE = { widthPx: 2000, heightPx: 1000 };
const OVERLAY = { widthPx: 900, heightPx: 1200 };
const START: AlignmentTransform = { tx: 0.1, ty: -0.2, scale: 1.2, rotation: 10 };

function change(fields: Partial<TransformChange>): TransformChange {
  return { scale: 1, degrees: 0, pivot: { x: 0.5, y: 0.5 }, move: { x: 0, y: 0 }, ...fields };
}

/** Where `transform` puts the overlay point `point` on the base photo. */
function mapped(transform: AlignmentTransform, point: NormalizedPoint): NormalizedPoint {
  const result = applyAlignmentTransform(transform, point, OVERLAY, BASE);
  if (!result.ok) throw new Error(result.error);
  return result.value;
}

/** The overlay point that lies under the base point `pivot`, found by solving the mapping. */
function under(transform: AlignmentTransform, pivot: NormalizedPoint): NormalizedPoint {
  const theta = (transform.rotation * Math.PI) / 180;
  const x = ((pivot.x - transform.tx) * BASE.widthPx) / transform.scale;
  const y = ((pivot.y - transform.ty) * BASE.heightPx) / transform.scale;
  return {
    x: (Math.cos(theta) * x + Math.sin(theta) * y) / OVERLAY.widthPx,
    y: (-Math.sin(theta) * x + Math.cos(theta) * y) / OVERLAY.heightPx,
  };
}

describe('adjustTransform', () => {
  it('moves every point of the overlay by the same way', () => {
    const next = adjustTransform(START, change({ move: { x: 0.05, y: -0.1 } }), BASE);

    expect(next).toMatchObject({ scale: START.scale, rotation: START.rotation });
    expect(next.tx).toBeCloseTo(0.15);
    expect(next.ty).toBeCloseTo(-0.3);
  });

  it('keeps the point under the fingers in place while zooming and turning', () => {
    const pivot = { x: 0.3, y: 0.7 };
    const held = under(START, pivot);
    const next = adjustTransform(START, change({ scale: 1.5, degrees: 25, pivot }), BASE);

    expect(next.scale).toBeCloseTo(1.8);
    expect(next.rotation).toBeCloseTo(35);
    expect(mapped(next, held).x).toBeCloseTo(pivot.x);
    expect(mapped(next, held).y).toBeCloseTo(pivot.y);
  });

  it('turns clockwise in pixels, also on a photo that is not square', () => {
    const origin = { tx: 0, ty: 0, scale: 1, rotation: 0 };
    const next = adjustTransform(origin, change({ degrees: 90, pivot: { x: 0, y: 0 } }), BASE);
    // 900 px to the right becomes 900 px down.
    const corner = mapped(next, { x: 1, y: 0 });
    expect(corner.x).toBeCloseTo(0);
    expect(corner.y).toBeCloseTo(0.9);
  });

  it.each([
    [170, 20, -170],
    [-170, -20, 170],
    [170, 10, 180],
    [-170, -10, 180],
    [0, 725, 5],
  ])('keeps the rotation in (-180, 180]: %d and %d is %d', (rotation, degrees, expected) => {
    expect(adjustTransform({ ...START, rotation }, change({ degrees }), BASE).rotation).toBeCloseTo(
      expected,
    );
  });

  it('stops at the bounds of the scale and still holds the point under the fingers', () => {
    const pivot = { x: 0.4, y: 0.4 };
    for (const [scale, bound] of [
      [1e6, ALIGNMENT_SCALE_MAX],
      [1e-6, ALIGNMENT_SCALE_MIN],
    ] as const) {
      const next = adjustTransform(START, change({ scale, pivot }), BASE);
      expect(next.scale).toBe(bound);
      expect(mapped(next, under(START, pivot)).x).toBeCloseTo(pivot.x);
    }
  });

  it('stops at the bounds of the translation', () => {
    const next = adjustTransform(START, change({ move: { x: 1e6, y: -1e6 } }), BASE);
    expect(next.tx).toBe(ALIGNMENT_TRANSLATION_LIMIT);
    expect(next.ty).toBe(-ALIGNMENT_TRANSLATION_LIMIT);
  });

  it.each<[string, Partial<TransformChange>]>([
    ['scale', { scale: Number.NaN }],
    ['turn', { degrees: Number.POSITIVE_INFINITY }],
    ['pivot', { scale: 2, pivot: { x: Number.NaN, y: 0 } }],
    ['move', { move: { x: 0, y: Number.NaN } }],
  ])('ignores a change whose %s is no finite number', (_name, fields) => {
    expect(adjustTransform(START, change(fields), BASE)).toBe(START);
  });
});

describe('screen to base photo', () => {
  // The base photo is 400 pt wide and 200 pt high, 100 pt from the top.
  const FRAME = { width: 400, height: 400 };

  it('gives the place and the move on the fitted base photo, also beside it', () => {
    expect(toBasePoint({ x: 200, y: 150 }, FRAME, BASE)).toEqual({ x: 0.5, y: 0.25 });
    expect(toBasePoint({ x: 0, y: 0 }, FRAME, BASE)).toEqual({ x: 0, y: -0.5 });
    expect(toBaseMove({ x: 40, y: -20 }, FRAME, BASE)).toEqual({ x: 0.1, y: -0.1 });
  });

  it('gives null before the layout and without a valid photo size', () => {
    const none = { width: 0, height: 0 };
    expect(toBasePoint({ x: 1, y: 1 }, none, BASE)).toBeNull();
    expect(toBaseMove({ x: 1, y: 1 }, none, BASE)).toBeNull();
    expect(toBaseMove({ x: 1, y: 1 }, FRAME, { widthPx: 0, heightPx: 10 })).toBeNull();
  });

  it('makes a step the same number of pixels in both directions', () => {
    const { x } = pixelMove(1, 0, 0.01, BASE);
    const { y } = pixelMove(0, -1, 0.01, BASE);
    expect(x * BASE.widthPx).toBeCloseTo(20);
    expect(y * BASE.heightPx).toBeCloseTo(-20);
  });
});
