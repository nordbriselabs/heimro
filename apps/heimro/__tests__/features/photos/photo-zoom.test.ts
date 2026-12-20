// The arithmetic behind pinch, double tap, moving a zoomed photo and swiping to the next one.
import { describe, expect, it } from '@jest/globals';

import {
  clampOffset,
  clampScale,
  DOUBLE_TAP_SCALE,
  MAX_SCALE,
  MIN_SCALE,
  swipeDirection,
  toggledScale,
} from '../../../features/photos/photo-zoom';

describe('clampScale', () => {
  it('keeps a scale between the minimum and the maximum', () => {
    expect(clampScale(0.4)).toBe(MIN_SCALE);
    expect(clampScale(2)).toBe(2);
    expect(clampScale(40)).toBe(MAX_SCALE);
  });

  it('treats a scale that is no finite number as the minimum', () => {
    expect(clampScale(Number.NaN)).toBe(MIN_SCALE);
  });

  it('takes another maximum where a screen allows more zoom', () => {
    expect(clampScale(40, 5)).toBe(5);
    expect(clampScale(4.5, 5)).toBe(4.5);
    expect(clampScale(0.4, 5)).toBe(MIN_SCALE);
  });
});

describe('clampOffset', () => {
  it('lets a zoomed photo move only as far as its edge reaches the edge of the screen', () => {
    // 300 wide at scale 2 is 600: 150 to each side.
    expect(clampOffset(100, 2, 300)).toBe(100);
    expect(clampOffset(400, 2, 300)).toBe(150);
    expect(clampOffset(-400, 2, 300)).toBe(-150);
  });

  it('keeps an unzoomed photo in place', () => {
    expect(clampOffset(80, 1, 300)).toBe(0);
  });
});

describe('toggledScale', () => {
  it('zooms in from the full view and back out from any zoom', () => {
    expect(toggledScale(1)).toBe(DOUBLE_TAP_SCALE);
    expect(toggledScale(1.6)).toBe(MIN_SCALE);
  });
});

describe('swipeDirection', () => {
  const width = 400;

  it('pages to the next photo after a swipe to the left over a quarter of the width', () => {
    expect(swipeDirection({ translationX: -120, velocityX: 0, width, scale: 1 })).toBe('next');
  });

  it('pages to the previous photo after a swipe to the right', () => {
    expect(swipeDirection({ translationX: 120, velocityX: 0, width, scale: 1 })).toBe('previous');
  });

  it('pages after a short but fast flick', () => {
    expect(swipeDirection({ translationX: -30, velocityX: -900, width, scale: 1 })).toBe('next');
  });

  it('stays after a short slow move or a flick against the direction of the move', () => {
    expect(swipeDirection({ translationX: -30, velocityX: -100, width, scale: 1 })).toBeNull();
    expect(swipeDirection({ translationX: -30, velocityX: 900, width, scale: 1 })).toBeNull();
  });

  it('never pages while the photo is zoomed: then a move pans the photo', () => {
    expect(swipeDirection({ translationX: -300, velocityX: -900, width, scale: 2 })).toBeNull();
  });
});
