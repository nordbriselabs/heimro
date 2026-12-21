// The arithmetic of the photo editor (#219): the photo's box, stored points in photo pixels,
// sizes that stay the same on screen, and markings that stay on their photo pixel at every zoom
// and offset. Synthetic sizes only.
import { describe, expect, it } from '@jest/globals';

import {
  EDITOR_MAX_SCALE,
  fittedPhotoBox,
  labelPlacement,
  photoViewBox,
  polylinePoints,
  sizeInViewBox,
  toPhotoPixels,
  toPhotoPoint,
  toScreenPoint,
  type Box,
  type PhotoPixelSize,
  type Size,
  type ViewTransform,
} from '../../../features/photo-editor/marking-geometry';

const LANDSCAPE: PhotoPixelSize = { widthPx: 1600, heightPx: 1200 };
const PORTRAIT: PhotoPixelSize = { widthPx: 1200, heightPx: 1600 };
const PHONE: Size = { width: 400, height: 800 };

describe('fittedPhotoBox', () => {
  it('fits a landscape photo to the width of a portrait frame, centred vertically', () => {
    expect(fittedPhotoBox(PHONE, LANDSCAPE)).toEqual({ x: 0, y: 250, width: 400, height: 300 });
  });

  it('fits a portrait photo to the height of a landscape frame, centred horizontally', () => {
    expect(fittedPhotoBox({ width: 800, height: 400 }, PORTRAIT)).toEqual({
      x: 250,
      y: 0,
      width: 300,
      height: 400,
    });
  });

  it('keeps the aspect ratio of the photo', () => {
    const box = fittedPhotoBox({ width: 375, height: 667 }, { widthPx: 2048, heightPx: 1536 });

    expect(box).not.toBeNull();
    expect((box?.width ?? 0) / (box?.height ?? 1)).toBeCloseTo(2048 / 1536, 10);
  });

  it.each<[string, Size, PhotoPixelSize]>([
    ['a frame not laid out yet', { width: 0, height: 0 }, LANDSCAPE],
    ['a frame without height', { width: 400, height: 0 }, LANDSCAPE],
    ['a frame size that is no number', { width: Number.NaN, height: 800 }, LANDSCAPE],
    ['a photo without width', PHONE, { widthPx: 0, heightPx: 1200 }],
    ['a photo without height', PHONE, { widthPx: 1600, heightPx: -1 }],
  ])('has no box for %s', (_case, frame, photo) => {
    expect(fittedPhotoBox(frame, photo)).toBeNull();
  });
});

describe('photoViewBox', () => {
  it('spans the photo file in pixels', () => {
    expect(photoViewBox(LANDSCAPE)).toBe('0 0 1600 1200');
  });
});

describe('toPhotoPixels', () => {
  it('scales x by the width and y by the height', () => {
    expect(toPhotoPixels({ x: 0.25, y: 0.5 }, LANDSCAPE)).toEqual({ x: 400, y: 600 });
    expect(toPhotoPixels({ x: 0.25, y: 0.5 }, PORTRAIT)).toEqual({ x: 300, y: 800 });
  });

  it('maps the corners of the photo to the corners of the file', () => {
    expect(toPhotoPixels({ x: 0, y: 0 }, LANDSCAPE)).toEqual({ x: 0, y: 0 });
    expect(toPhotoPixels({ x: 1, y: 1 }, LANDSCAPE)).toEqual({ x: 1600, y: 1200 });
  });
});

describe('polylinePoints', () => {
  it('lists the points as x,y pairs in photo pixels, in drawing order', () => {
    expect(
      polylinePoints(
        [
          { x: 0, y: 0.5 },
          { x: 0.5, y: 0.5 },
          { x: 0.5, y: 1 },
        ],
        LANDSCAPE,
      ),
    ).toBe('0,600 800,600 800,1200');
  });
});

describe('sizeInViewBox', () => {
  it('scales a size in screen points by the photo file per displayed point', () => {
    // A 1600 px photo shown 400 pt wide: 4 px per point.
    expect(sizeInViewBox(3, LANDSCAPE, 400, 1)).toBe(12);
  });

  it('divides by the zoom, so the size stays the same on screen', () => {
    for (const zoom of [1, 2, 2.5, 4, EDITOR_MAX_SCALE]) {
      const inViewBox = sizeInViewBox(3, LANDSCAPE, 400, zoom);
      // Back on screen: viewBox units → displayed points (÷ 4), then the zoom.
      expect((inViewBox / 4) * zoom).toBeCloseTo(3, 10);
    }
  });

  it.each([0.5, Number.NaN, Number.POSITIVE_INFINITY])(
    'counts the zoom %p as the whole photo',
    (zoom) => {
      expect(sizeInViewBox(3, LANDSCAPE, 400, zoom)).toBe(12);
    },
  );
});

/**
 * Where the photo pixel `pixel` is on the screen, worked out as the image is drawn: the photo
 * fills `box`, the view holding it is moved by the offsets and zoomed around its centre.
 */
function photoPixelOnScreen(
  pixel: { x: number; y: number },
  photo: PhotoPixelSize,
  box: Box,
  frame: Size,
  transform: ViewTransform,
) {
  const local = {
    x: box.x + (pixel.x / photo.widthPx) * box.width,
    y: box.y + (pixel.y / photo.heightPx) * box.height,
  };
  return {
    x: frame.width / 2 + transform.x + transform.scale * (local.x - frame.width / 2),
    y: frame.height / 2 + transform.y + transform.scale * (local.y - frame.height / 2),
  };
}

describe('toScreenPoint', () => {
  it('puts a point on its photo pixel when the photo is not zoomed', () => {
    expect(toScreenPoint({ x: 0.5, y: 0.5 }, LANDSCAPE, PHONE, { scale: 1, x: 0, y: 0 })).toEqual({
      x: 200,
      y: 400,
    });
    expect(toScreenPoint({ x: 0, y: 0 }, LANDSCAPE, PHONE, { scale: 1, x: 0, y: 0 })).toEqual({
      x: 0,
      y: 250,
    });
  });

  it('keeps every point on its photo pixel at every zoom from 1× to 5× and every offset', () => {
    const points = [
      { x: 0, y: 0 },
      { x: 1, y: 1 },
      { x: 0.123456, y: 0.654321 },
      { x: 0.9, y: 0.05 },
    ];
    for (const photo of [LANDSCAPE, PORTRAIT]) {
      const box = fittedPhotoBox(PHONE, photo);
      if (box === null) throw new Error('expected a box');
      for (const scale of [1, 1.5, 2.5, 4, EDITOR_MAX_SCALE]) {
        for (const offset of [-300, 0, 120]) {
          const transform = { scale, x: offset, y: -offset / 2 };
          for (const point of points) {
            const pixel = toPhotoPixels(point, photo);
            const expected = photoPixelOnScreen(pixel, photo, box, PHONE, transform);
            const shown = toScreenPoint(point, photo, PHONE, transform);
            expect(shown?.x).toBeCloseTo(expected.x, 9);
            expect(shown?.y).toBeCloseTo(expected.y, 9);
          }
        }
      }
    }
  });

  it('zooms around the centre of the frame', () => {
    // The centre stays, a point 100 pt right of it moves 500 pt right at 5×.
    expect(toScreenPoint({ x: 0.5, y: 0.5 }, LANDSCAPE, PHONE, { scale: 5, x: 0, y: 0 })).toEqual({
      x: 200,
      y: 400,
    });
    expect(toScreenPoint({ x: 0.75, y: 0.5 }, LANDSCAPE, PHONE, { scale: 5, x: 0, y: 0 })).toEqual({
      x: 700,
      y: 400,
    });
  });

  it('has no screen point before the frame is laid out', () => {
    expect(
      toScreenPoint(
        { x: 0.5, y: 0.5 },
        LANDSCAPE,
        { width: 0, height: 0 },
        { scale: 1, x: 0, y: 0 },
      ),
    ).toBeNull();
  });
});

describe('toPhotoPoint', () => {
  it('finds the stored point under a tap when the photo is not zoomed', () => {
    const unzoomed = { scale: 1, x: 0, y: 0 };
    expect(toPhotoPoint({ x: 200, y: 400 }, LANDSCAPE, PHONE, unzoomed)).toEqual({
      x: 0.5,
      y: 0.5,
    });
    expect(toPhotoPoint({ x: 0, y: 250 }, LANDSCAPE, PHONE, unzoomed)).toEqual({ x: 0, y: 0 });
    expect(toPhotoPoint({ x: 400, y: 550 }, LANDSCAPE, PHONE, unzoomed)).toEqual({ x: 1, y: 1 });
  });

  it('undoes toScreenPoint at every zoom from 1× to 5× and every offset', () => {
    const points = [
      { x: 0, y: 0 },
      { x: 1, y: 1 },
      { x: 0.123456, y: 0.654321 },
      { x: 0.9, y: 0.05 },
    ];
    for (const photo of [LANDSCAPE, PORTRAIT]) {
      for (const scale of [1, 1.5, 2.5, 4, EDITOR_MAX_SCALE]) {
        for (const offset of [-300, 0, 120]) {
          const transform = { scale, x: offset, y: -offset / 2 };
          for (const point of points) {
            const shown = toScreenPoint(point, photo, PHONE, transform);
            if (shown === null) throw new Error('expected a screen point');
            const found = toPhotoPoint(shown, photo, PHONE, transform);
            expect(found?.x).toBeCloseTo(point.x, 9);
            expect(found?.y).toBeCloseTo(point.y, 9);
          }
        }
      }
    }
  });

  it('finds no point for a tap beside the photo', () => {
    const unzoomed = { scale: 1, x: 0, y: 0 };
    // Above and below the photo's box (250 to 550 pt).
    expect(toPhotoPoint({ x: 200, y: 100 }, LANDSCAPE, PHONE, unzoomed)).toBeNull();
    expect(toPhotoPoint({ x: 200, y: 551 }, LANDSCAPE, PHONE, unzoomed)).toBeNull();
    // Left and right of a portrait photo in a landscape frame (250 to 550 pt).
    const wide = { width: 800, height: 400 };
    expect(toPhotoPoint({ x: 249, y: 200 }, PORTRAIT, wide, unzoomed)).toBeNull();
    expect(toPhotoPoint({ x: 551, y: 200 }, PORTRAIT, wide, unzoomed)).toBeNull();
  });

  it('finds no point before the frame is laid out or for a transform without a zoom', () => {
    expect(
      toPhotoPoint({ x: 1, y: 1 }, LANDSCAPE, { width: 0, height: 0 }, { scale: 1, x: 0, y: 0 }),
    ).toBeNull();
    expect(toPhotoPoint({ x: 200, y: 400 }, LANDSCAPE, PHONE, { scale: 0, x: 0, y: 0 })).toBeNull();
    expect(
      toPhotoPoint({ x: 200, y: 400 }, LANDSCAPE, PHONE, { scale: Number.NaN, x: 0, y: 0 }),
    ).toBeNull();
  });
});

describe('labelPlacement', () => {
  it('writes above the highest point, running right on the left half', () => {
    const points = [
      { x: 0.25, y: 0.5 },
      { x: 0.25, y: 0.25 },
      { x: 0.5, y: 0.75 },
    ];

    expect(labelPlacement(points, LANDSCAPE, 10, 40)).toEqual({ x: 400, y: 290, anchor: 'start' });
  });

  it('runs left on the right half', () => {
    expect(labelPlacement([{ x: 0.75, y: 0.5 }], LANDSCAPE, 10, 40)).toEqual({
      x: 1200,
      y: 590,
      anchor: 'end',
    });
  });

  it('writes below a point too close to the top edge', () => {
    expect(labelPlacement([{ x: 0.5, y: 0.02 }], LANDSCAPE, 10, 40)).toEqual({
      x: 800,
      y: 24 + 10 + 40,
      anchor: 'start',
    });
  });

  it('has no place for a marking without points', () => {
    expect(labelPlacement([], LANDSCAPE, 10, 40)).toBeNull();
  });
});
