// Which marking a tap selects and where a dragged marking lands (#222): distances on the screen,
// a hit zone of fixed size at every zoom, and moves that keep the marking whole on the photo.
// Synthetic sizes only.
import { describe, expect, it } from '@jest/globals';

import {
  distanceToSegment,
  HIT_RADIUS_PT,
  movedPoints,
  nearestMarking,
  screenDistance,
  toPhotoDelta,
  type PhotoPixelSize,
  type Size,
  type ViewTransform,
} from '../../../features/photo-editor/marking-geometry';

// 1600 × 1200 px on a 400 × 800 frame: the photo fills the width, 300 pt high, 250 pt from the top.
const LANDSCAPE: PhotoPixelSize = { widthPx: 1600, heightPx: 1200 };
const PHONE: Size = { width: 400, height: 800 };
const UNZOOMED: ViewTransform = { scale: 1, x: 0, y: 0 };
const ZOOMED: ViewTransform = { scale: 2, x: 0, y: 0 };
const NOT_LAID_OUT: Size = { width: 0, height: 0 };

// A line across the middle of the photo: y = 400 pt on the screen at every zoom around the centre.
const LINE = {
  id: 'line',
  points: [
    { x: 0, y: 0.5 },
    { x: 1, y: 0.5 },
  ],
};
// A point at (200, 325) pt unzoomed, at (200, 250) pt at zoom 2.
const POINT = { id: 'point', points: [{ x: 0.5, y: 0.25 }] };

describe('distanceToSegment', () => {
  it('measures to the nearest point of the segment, its ends included', () => {
    const from = { x: 0, y: 0 };
    const to = { x: 10, y: 0 };
    expect(distanceToSegment({ x: 5, y: 3 }, from, to)).toBe(3);
    expect(distanceToSegment({ x: -3, y: 4 }, from, to)).toBe(5);
    expect(distanceToSegment({ x: 13, y: 4 }, from, to)).toBe(5);
  });

  it('measures to the point itself for a segment without length', () => {
    const at = { x: 1, y: 1 };
    expect(distanceToSegment({ x: 4, y: 5 }, at, at)).toBe(5);
  });
});

describe('screenDistance', () => {
  it('measures to a point and to the nearest segment of a polyline, on the screen', () => {
    expect(screenDistance({ x: 200, y: 335 }, POINT.points, LANDSCAPE, PHONE, UNZOOMED)).toBe(10);
    const corner = [
      { x: 0, y: 0 },
      { x: 0.5, y: 0 },
      { x: 0.5, y: 1 },
    ];
    // The second segment runs down at x = 200 pt.
    expect(screenDistance({ x: 212, y: 450 }, corner, LANDSCAPE, PHONE, UNZOOMED)).toBe(12);
  });

  it('is infinite for no points and before the frame is laid out', () => {
    expect(screenDistance({ x: 0, y: 0 }, [], LANDSCAPE, PHONE, UNZOOMED)).toBe(
      Number.POSITIVE_INFINITY,
    );
    expect(screenDistance({ x: 0, y: 0 }, POINT.points, LANDSCAPE, NOT_LAID_OUT, UNZOOMED)).toBe(
      Number.POSITIVE_INFINITY,
    );
  });
});

describe('nearestMarking', () => {
  it('selects a marking within the hit zone and none beside it', () => {
    expect(nearestMarking({ x: 200, y: 400 + 15 }, [LINE], LANDSCAPE, PHONE, UNZOOMED)).toBe(
      'line',
    );
    expect(
      nearestMarking({ x: 200, y: 400 + HIT_RADIUS_PT }, [LINE], LANDSCAPE, PHONE, UNZOOMED),
    ).toBe('line');
    expect(
      nearestMarking({ x: 200, y: 400 + HIT_RADIUS_PT + 1 }, [LINE], LANDSCAPE, PHONE, UNZOOMED),
    ).toBeNull();
  });

  it('keeps the hit zone the same size on the screen at every zoom', () => {
    // Zoomed, the line stays at y = 400 pt: the same screen distances hit and miss.
    expect(nearestMarking({ x: 100, y: 415 }, [LINE], LANDSCAPE, PHONE, ZOOMED)).toBe('line');
    expect(nearestMarking({ x: 100, y: 425 }, [LINE], LANDSCAPE, PHONE, ZOOMED)).toBeNull();
    // The point moves to (200, 250) pt at zoom 2: a tap there hits it only zoomed.
    expect(nearestMarking({ x: 200, y: 260 }, [POINT], LANDSCAPE, PHONE, ZOOMED)).toBe('point');
    expect(nearestMarking({ x: 200, y: 260 }, [POINT], LANDSCAPE, PHONE, UNZOOMED)).toBeNull();
  });

  it('selects the nearest of several markings, and of two equally near the later one', () => {
    // 10 pt below the point, 65 pt above the line.
    expect(nearestMarking({ x: 200, y: 335 }, [POINT, LINE], LANDSCAPE, PHONE, UNZOOMED)).toBe(
      'point',
    );
    const twin = { id: 'twin', points: POINT.points };
    expect(nearestMarking({ x: 200, y: 330 }, [POINT, twin], LANDSCAPE, PHONE, UNZOOMED)).toBe(
      'twin',
    );
  });

  it('selects nothing before the frame is laid out', () => {
    expect(nearestMarking({ x: 0, y: 0 }, [LINE], LANDSCAPE, NOT_LAID_OUT, UNZOOMED)).toBeNull();
  });
});

describe('toPhotoDelta', () => {
  it('turns a move on the screen into a move on the photo, smaller when zoomed', () => {
    expect(toPhotoDelta({ x: 40, y: 30 }, LANDSCAPE, PHONE, UNZOOMED)).toEqual({ x: 0.1, y: 0.1 });
    expect(toPhotoDelta({ x: 40, y: 30 }, LANDSCAPE, PHONE, ZOOMED)).toEqual({
      x: 0.05,
      y: 0.05,
    });
  });

  it('has no move before the frame is laid out or for a transform without a zoom', () => {
    expect(toPhotoDelta({ x: 1, y: 1 }, LANDSCAPE, NOT_LAID_OUT, UNZOOMED)).toBeNull();
    expect(toPhotoDelta({ x: 1, y: 1 }, LANDSCAPE, PHONE, { scale: 0, x: 0, y: 0 })).toBeNull();
  });
});

describe('movedPoints', () => {
  it('moves every point by the same amount', () => {
    const moved = movedPoints(
      [
        { x: 0.2, y: 0.2 },
        { x: 0.4, y: 0.6 },
      ],
      { x: 0.1, y: -0.1 },
    );
    expect(moved[0]?.x).toBeCloseTo(0.3, 12);
    expect(moved[0]?.y).toBeCloseTo(0.1, 12);
    expect(moved[1]?.x).toBeCloseTo(0.5, 12);
    expect(moved[1]?.y).toBeCloseTo(0.5, 12);
  });

  it('stops at the edge of the photo and keeps the shape of the marking', () => {
    const moved = movedPoints(
      [
        { x: 0.2, y: 0.5 },
        { x: 0.8, y: 0.7 },
      ],
      { x: 0.5, y: -0.9 },
    );
    const expected = [
      { x: 0.4, y: 0 },
      { x: 1, y: 0.2 },
    ];
    expect(moved).toHaveLength(2);
    moved.forEach((point, index) => {
      expect(point.x).toBeCloseTo(expected[index]?.x ?? Number.NaN, 12);
      expect(point.y).toBeCloseTo(expected[index]?.y ?? Number.NaN, 12);
    });
    for (const point of moved) {
      expect(point.x).toBeGreaterThanOrEqual(0);
      expect(point.x).toBeLessThanOrEqual(1);
    }
  });

  it('leaves no points and a move that is no number as they are', () => {
    expect(movedPoints([], { x: 0.1, y: 0.1 })).toEqual([]);
    expect(
      movedPoints([{ x: 0.5, y: 0.5 }], { x: Number.NaN, y: Number.POSITIVE_INFINITY }),
    ).toEqual([{ x: 0.5, y: 0.5 }]);
  });
});
