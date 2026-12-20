/**
 * The drawing layer of the photo editor (#219, ADR-0042): every valid marking of a photo, drawn
 * in the colour of its utility over exactly the box the photo is shown in. The `viewBox` is the
 * photo file in pixels, so each stored point is converted once per render (`toPhotoPixels`);
 * zoom and pan move this layer together with the photo through their shared transform. Stroke
 * widths and radii are given in screen points and converted with `sizeInViewBox`, so they look
 * the same at every zoom once the gesture ends.
 *
 * Only the shape elements ADR-0042 allows (`Svg`, `G`, `Line`, `Polyline`, `Circle`); no user
 * text reaches the layer. It takes no touches and is hidden from screen readers: the legend below
 * the photo names what is drawn.
 */
import type { Annotation } from '@nordbrise/home-core';
import { Circle, G, Line, Polyline, Svg } from 'react-native-svg';

import {
  photoViewBox,
  polylinePoints,
  sizeInViewBox,
  toPhotoPixels,
  type Box,
  type PhotoPixelSize,
} from './marking-geometry';
import { UTILITY_COLORS } from './utility-colors';

/** The test ID of the drawing layer. */
export const MARKING_LAYER_TEST_ID = 'photo-editor-markings';

/** The width of a line on screen, in points. */
export const LINE_WIDTH_PT = 3;

/** The radius of a point on screen, in points. */
export const POINT_RADIUS_PT = 7;

/** The dark outline around every line and point, in points on each side. */
export const OUTLINE_PT = 1.5;

/** The outline's colour: dark, half transparent, so a light line shows on a light wall. */
const OUTLINE_COLOR = 'rgba(0, 0, 0, 0.6)';

/** Props of `MarkingLayer`. */
export interface MarkingLayerProps {
  /** The valid markings of the photo, in drawing order (a later one lies above). */
  readonly markings: readonly Annotation[];
  readonly photo: PhotoPixelSize;
  /** The box the whole photo is shown in at zoom 1 (`fittedPhotoBox`). */
  readonly box: Box;
  /** The zoom the sizes are converted for. */
  readonly zoom: number;
}

/** The markings over the photo's box. */
export function MarkingLayer({ markings, photo, box, zoom }: MarkingLayerProps) {
  const toViewBox = (sizePt: number): number => sizeInViewBox(sizePt, photo, box.width, zoom);
  const sizes: MarkingSizes = {
    line: toViewBox(LINE_WIDTH_PT),
    outline: toViewBox(LINE_WIDTH_PT + 2 * OUTLINE_PT),
    radius: toViewBox(POINT_RADIUS_PT),
    pointOutline: toViewBox(OUTLINE_PT),
  };
  return (
    <Svg
      testID={MARKING_LAYER_TEST_ID}
      width={box.width}
      height={box.height}
      viewBox={photoViewBox(photo)}
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{ position: 'absolute', left: box.x, top: box.y }}
    >
      {markings.map((marking) => (
        <G key={marking.id} testID={markingTestId(marking.id)}>
          <Marking marking={marking} photo={photo} sizes={sizes} />
        </G>
      ))}
    </Svg>
  );
}

/** The test ID of one marking's group. */
export function markingTestId(id: string): string {
  return `photo-editor-marking-${id}`;
}

/** The sizes of one render, in `viewBox` units. */
interface MarkingSizes {
  readonly line: number;
  readonly outline: number;
  readonly radius: number;
  readonly pointOutline: number;
}

/** One marking: its outline below, its colour above. */
function Marking({
  marking,
  photo,
  sizes,
}: {
  readonly marking: Annotation;
  readonly photo: PhotoPixelSize;
  readonly sizes: MarkingSizes;
}) {
  const color = UTILITY_COLORS[marking.utilityType];
  switch (marking.kind) {
    case 'point': {
      const [only] = marking.points;
      if (only === undefined) return null;
      const centre = toPhotoPixels(only, photo);
      return (
        <Circle
          cx={centre.x}
          cy={centre.y}
          r={sizes.radius}
          fill={color}
          stroke={OUTLINE_COLOR}
          strokeWidth={sizes.pointOutline}
        />
      );
    }
    case 'line': {
      const [start, end] = marking.points;
      if (start === undefined || end === undefined) return null;
      const from = toPhotoPixels(start, photo);
      const to = toPhotoPixels(end, photo);
      return (
        <>
          <Line
            x1={from.x}
            y1={from.y}
            x2={to.x}
            y2={to.y}
            stroke={OUTLINE_COLOR}
            strokeWidth={sizes.outline}
            strokeLinecap="round"
          />
          <Line
            x1={from.x}
            y1={from.y}
            x2={to.x}
            y2={to.y}
            stroke={color}
            strokeWidth={sizes.line}
            strokeLinecap="round"
          />
        </>
      );
    }
    case 'polyline': {
      const points = polylinePoints(marking.points, photo);
      return (
        <>
          <Polyline
            points={points}
            fill="none"
            stroke={OUTLINE_COLOR}
            strokeWidth={sizes.outline}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <Polyline
            points={points}
            fill="none"
            stroke={color}
            strokeWidth={sizes.line}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </>
      );
    }
  }
}
