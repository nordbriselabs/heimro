// The drawing layer of the photo editor (#219) on the real `react-native-svg` (ADR-0042): it
// renders every kind of marking, and a marking with too few points (which home-core never returns)
// draws nothing instead of crashing. Synthetic data only.
import { describe, expect, it } from '@jest/globals';
import type { Annotation } from '@nordbrise/home-core';
import { render, screen } from '@testing-library/react-native';

import {
  MARKING_LAYER_TEST_ID,
  MarkingLayer,
  markingTestId,
} from '../../../features/photo-editor/marking-layer';
import { syntheticAnnotation } from '../../../test-support/fake-read-access';

const PHOTO_ID = '01900000-0000-7000-8000-0000000000a1';
const PHOTO = { widthPx: 1600, heightPx: 1200 };
const BOX = { x: 0, y: 250, width: 400, height: 300 };
const HIDDEN = { includeHiddenElements: true } as const;

const LINE = syntheticAnnotation('01900000-0000-7000-8000-0000000000b1', PHOTO_ID);
const POLYLINE = syntheticAnnotation('01900000-0000-7000-8000-0000000000b2', PHOTO_ID, {
  kind: 'polyline',
  utilityType: 'water_cold',
  points: [
    { x: 0, y: 0 },
    { x: 0.5, y: 0.5 },
    { x: 1, y: 0 },
  ],
});
const POINT = syntheticAnnotation('01900000-0000-7000-8000-0000000000b3', PHOTO_ID, {
  kind: 'point',
  utilityType: 'gas',
  points: [{ x: 0.5, y: 0.5 }],
});

/** The number of shapes drawn for the marking `id`. */
function shapeCount(id: string): number {
  return screen.getByTestId(markingTestId(id), HIDDEN).children.length;
}

async function renderLayer(markings: readonly Annotation[]) {
  await render(<MarkingLayer markings={markings} photo={PHOTO} box={BOX} zoom={1} />);
}

describe('MarkingLayer', () => {
  it('draws a line and a polyline with an outline each, and a point as one circle', async () => {
    await renderLayer([LINE, POLYLINE, POINT]);

    expect(screen.getByTestId(MARKING_LAYER_TEST_ID, HIDDEN)).toBeOnTheScreen();
    expect(shapeCount(LINE.id)).toBe(2);
    expect(shapeCount(POLYLINE.id)).toBe(2);
    expect(shapeCount(POINT.id)).toBe(1);
  });

  it('is hidden from screen readers and takes no touches', async () => {
    await renderLayer([LINE]);

    expect(screen.queryByTestId(MARKING_LAYER_TEST_ID)).toBeNull();
  });

  it('draws nothing for a marking with too few points for its kind', async () => {
    const pointWithout = { ...POINT, points: [] };
    const lineWithOne = { ...LINE, points: [{ x: 0.5, y: 0.5 }] };

    await renderLayer([pointWithout, lineWithOne]);

    expect(shapeCount(POINT.id)).toBe(0);
    expect(shapeCount(LINE.id)).toBe(0);
  });
});
