// Where base and overlay photo lie in the comparison (#253): the stored transform (ADR-0043 §1)
// puts every overlay point on the base point `applyAlignmentTransform` names, also with photos of
// another size and shape; without an alignment both photos are fitted, unturned; a photo without a
// valid size makes the alignment unusable. Synthetic numbers only.
import { describe, expect, it } from '@jest/globals';
import {
  applyAlignmentTransform,
  computeAlignmentTransform,
  type AlignmentTransform,
  type NormalizedPoint,
  type PhotoAlignment,
} from '@nordbrise/home-core';

import {
  frameAspectRatio,
  percentAt,
  placeOverlay,
  shownAlignment,
  type PlacedPhoto,
} from '../../../features/overlay/overlay-placement';

const FRAME = { width: 400, height: 300 };
const BASE = { widthPx: 1600, heightPx: 1200 };
/** Another size and shape than the base photo. */
const PORTRAIT = { widthPx: 900, heightPx: 1500 };

const TRANSFORM: AlignmentTransform = { tx: 0.1, ty: -0.05, scale: 0.8, rotation: 12 };

/** Where `point` of a placed photo is drawn: the box, turned clockwise about its centre. */
function drawnAt(placed: PlacedPhoto, point: NormalizedPoint) {
  const theta = (placed.rotation * Math.PI) / 180;
  const dx = (point.x - 0.5) * placed.width;
  const dy = (point.y - 0.5) * placed.height;
  return {
    x: placed.x + placed.width / 2 + dx * Math.cos(theta) - dy * Math.sin(theta),
    y: placed.y + placed.height / 2 + dx * Math.sin(theta) + dy * Math.cos(theta),
  };
}

function alignmentWith(transform: AlignmentTransform): PhotoAlignment {
  return {
    id: '01900000-0000-7000-8000-0000000000e1',
    basePhotoId: '01900000-0000-7000-8000-0000000000a1',
    overlayPhotoId: '01900000-0000-7000-8000-0000000000a2',
    transform,
    controlPoints: [
      { base: { x: 0.2, y: 0.3 }, overlay: { x: 0.2, y: 0.3 } },
      { base: { x: 0.8, y: 0.7 }, overlay: { x: 0.8, y: 0.7 } },
    ],
    errorPx: 0,
    createdAt: 1,
    updatedAt: 1,
    deletedAt: null,
  };
}

describe('placeOverlay', () => {
  it('draws every overlay point on the base point of the stored transform', () => {
    const placement = placeOverlay(FRAME, BASE, PORTRAIT, TRANSFORM);
    if (placement === null) throw new Error('expected a placement');

    for (const point of [
      { x: 0, y: 0 },
      { x: 1, y: 0 },
      { x: 0.3, y: 0.9 },
    ]) {
      const mapped = applyAlignmentTransform(TRANSFORM, point, PORTRAIT, BASE);
      if (!mapped.ok) throw new Error('expected a mapped point');
      const drawn = drawnAt(placement.overlay, point);
      expect(drawn.x).toBeCloseTo(placement.base.x + mapped.value.x * placement.base.width, 6);
      expect(drawn.y).toBeCloseTo(placement.base.y + mapped.value.y * placement.base.height, 6);
    }
  });

  it('lays the control points of both photos on each other', () => {
    const pairs = [
      { base: { x: 0.2, y: 0.3 }, overlay: { x: 0.25, y: 0.2 } },
      { base: { x: 0.8, y: 0.6 }, overlay: { x: 0.9, y: 0.35 } },
    ] as const;
    const transform = computeAlignmentTransform(pairs, BASE, PORTRAIT);
    if (!transform.ok) throw new Error('expected a transform');
    // A frame of another shape than the base photo, so the base photo has bars beside it.
    const placement = placeOverlay({ width: 500, height: 300 }, BASE, PORTRAIT, transform.value);
    if (placement === null) throw new Error('expected a placement');

    expect(placement.base).toEqual({ x: 50, y: 0, width: 400, height: 300, rotation: 0 });
    for (const { base, overlay } of pairs) {
      const drawn = drawnAt(placement.overlay, overlay);
      const target = drawnAt(placement.base, base);
      expect(drawn.x).toBeCloseTo(target.x, 6);
      expect(drawn.y).toBeCloseTo(target.y, 6);
    }
  });

  it('fits both photos unturned without an alignment', () => {
    expect(placeOverlay(FRAME, BASE, PORTRAIT, null)).toEqual({
      base: { x: 0, y: 0, width: 400, height: 300, rotation: 0 },
      overlay: { x: 110, y: 0, width: 180, height: 300, rotation: 0 },
    });
  });

  it('gives a photo without a valid size the whole frame and never uses the transform', () => {
    const whole = { x: 0, y: 0, width: 400, height: 300, rotation: 0 };
    for (const widthPx of [0, -1, Number.POSITIVE_INFINITY, Number.NaN]) {
      const broken = { widthPx, heightPx: 1200 };
      expect(placeOverlay(FRAME, broken, BASE, TRANSFORM)).toEqual({ base: whole, overlay: whole });
      expect(placeOverlay(FRAME, BASE, broken, TRANSFORM)).toEqual({ base: whole, overlay: whole });
    }
  });

  it('places nothing before the first layout', () => {
    expect(placeOverlay({ width: 0, height: 0 }, BASE, PORTRAIT, null)).toBeNull();
    expect(placeOverlay({ width: 400, height: 0 }, BASE, PORTRAIT, TRANSFORM)).toBeNull();
  });
});

describe('shownAlignment', () => {
  it('keeps a usable alignment and every other outcome as it is', () => {
    const stored = { kind: 'stored', alignment: alignmentWith(TRANSFORM) } as const;
    expect(shownAlignment(stored, BASE, PORTRAIT)).toBe(stored);
    const none = { kind: 'none' } as const;
    expect(shownAlignment(none, { widthPx: 0, heightPx: 0 }, PORTRAIT)).toBe(none);
  });

  it('refuses a stored alignment when a photo has no valid size', () => {
    const stored = { kind: 'stored', alignment: alignmentWith(TRANSFORM) } as const;
    const broken = { widthPx: 0, heightPx: 1200 };
    expect(shownAlignment(stored, broken, PORTRAIT)).toEqual({ kind: 'invalid-photo-size' });
    expect(shownAlignment(stored, BASE, broken)).toEqual({ kind: 'invalid-photo-size' });
  });
});

describe('frameAspectRatio', () => {
  it('has the shape of the base photo, within limits', () => {
    expect(frameAspectRatio(BASE)).toBeCloseTo(4 / 3);
    expect(frameAspectRatio({ widthPx: 100, heightPx: 1000 })).toBe(0.75);
    expect(frameAspectRatio({ widthPx: 1000, heightPx: 100 })).toBe(3);
    expect(frameAspectRatio({ widthPx: 0, heightPx: 100 })).toBeCloseTo(4 / 3);
  });
});

describe('percentAt', () => {
  it('turns a place along the control into 0 to 100 percent', () => {
    expect(percentAt(100, 400)).toBe(25);
    expect(percentAt(-20, 400)).toBe(0);
    expect(percentAt(500, 400)).toBe(100);
    expect(percentAt(133, 400)).toBe(33);
  });

  it('leaves out the inset at both ends', () => {
    expect(percentAt(10, 220, 10)).toBe(0);
    expect(percentAt(110, 220, 10)).toBe(50);
    expect(percentAt(210, 220, 10)).toBe(100);
  });

  it('gives nothing without a width or for a place that is no number', () => {
    expect(percentAt(10, 0)).toBeNull();
    expect(percentAt(10, 20, 10)).toBeNull();
    expect(percentAt(Number.NaN, 400)).toBeNull();
  });
});
