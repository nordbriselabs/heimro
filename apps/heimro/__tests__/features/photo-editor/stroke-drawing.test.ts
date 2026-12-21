// The rules of drawing a stroke (#220): a line ends with its second point, a polyline takes up to
// 200 points and ends with "Fertig", and switching the shape keeps every point the new shape can
// take. Synthetic points only.
import { describe, expect, it } from '@jest/globals';

import {
  addStrokePoint,
  canFinishStroke,
  canSwitchStrokeKind,
  POLYLINE_MAX_POINTS,
  STROKE_KINDS,
  strokeInput,
} from '../../../features/photo-editor/stroke-drawing';

const A = { x: 0.1, y: 0.2 };
const B = { x: 0.3, y: 0.4 };
const C = { x: 0.5, y: 0.6 };

/** `count` distinct points along the top edge. */
function pointsAlongTop(count: number) {
  return Array.from({ length: count }, (_, index) => ({ x: index / count, y: 0 }));
}

describe('STROKE_KINDS', () => {
  it('offers a line and a polyline, in that order', () => {
    expect(STROKE_KINDS).toEqual(['line', 'polyline']);
    expect(Object.isFrozen(STROKE_KINDS)).toBe(true);
  });
});

describe('addStrokePoint', () => {
  it('ends a line with its second point', () => {
    const first = addStrokePoint('line', [], A);
    expect(first).toEqual({ points: [A], finished: false });

    expect(addStrokePoint('line', first.points, B)).toEqual({ points: [A, B], finished: true });
  });

  it('keeps a polyline open for every point up to the cap', () => {
    expect(addStrokePoint('polyline', [A, B], C)).toEqual({ points: [A, B, C], finished: false });
    const almostFull = pointsAlongTop(POLYLINE_MAX_POINTS - 1);
    const full = addStrokePoint('polyline', almostFull, C);
    expect(full.points).toHaveLength(POLYLINE_MAX_POINTS);
    expect(full.finished).toBe(false);
  });

  it('takes no point beyond the cap of a polyline (ADR-0041 §2)', () => {
    const full = pointsAlongTop(POLYLINE_MAX_POINTS);
    const next = addStrokePoint('polyline', full, C);
    expect(next.points).toBe(full);
    expect(next.finished).toBe(false);
  });

  it('accepts the same point twice, as ADR-0041 §2 allows', () => {
    expect(addStrokePoint('line', [A], A)).toEqual({ points: [A, A], finished: true });
  });
});

describe('canFinishStroke', () => {
  it('finishes a polyline from its second point on, a line never by hand', () => {
    expect(canFinishStroke('polyline', [])).toBe(false);
    expect(canFinishStroke('polyline', [A])).toBe(false);
    expect(canFinishStroke('polyline', [A, B])).toBe(true);
    expect(canFinishStroke('line', [A])).toBe(false);
  });
});

describe('canSwitchStrokeKind', () => {
  it('switches to a polyline at any time and to a line while at most one point is set', () => {
    expect(canSwitchStrokeKind('polyline', [A])).toBe(true);
    expect(canSwitchStrokeKind('polyline', [A, B, C])).toBe(true);
    expect(canSwitchStrokeKind('line', [])).toBe(true);
    expect(canSwitchStrokeKind('line', [A])).toBe(true);
    expect(canSwitchStrokeKind('line', [A, B])).toBe(false);
  });
});

describe('strokeInput', () => {
  it('builds the input of the repository from the finished stroke', () => {
    expect(
      strokeInput('01900000-0000-7000-8000-0000000000a1', {
        kind: 'polyline',
        utility: 'heating',
        points: [A, B, C],
      }),
    ).toEqual({
      photoId: '01900000-0000-7000-8000-0000000000a1',
      kind: 'polyline',
      utilityType: 'heating',
      points: [A, B, C],
    });
  });
});
