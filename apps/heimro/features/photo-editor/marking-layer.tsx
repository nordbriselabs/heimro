/**
 * The drawing layer of the photo editor (#219, ADR-0042): every valid marking of a photo, drawn
 * in the colour of its utility over exactly the box the photo is shown in. The `viewBox` is the
 * photo file in pixels, so each stored point is converted once per render (`toPhotoPixels`);
 * zoom and pan move this layer together with the photo through their shared transform. Stroke
 * widths and radii are given in screen points and converted with `sizeInViewBox`, so they look
 * the same at every zoom once the gesture ends.
 *
 * The selected marking (#222) gets a wide white outline instead of the dark one, so the choice
 * shows by its shape and not by a colour alone.
 *
 * The distances of a marking (#224) are written next to it, above its highest point, as one line
 * of text the editor builds from stored numbers (`labels`), white with a dark outline.
 *
 * Only elements ADR-0042 allows (`Svg`, `G`, `Line`, `Polyline`, `Circle`, `Text`); no text the
 * user typed reaches the layer. It takes no touches and is hidden from screen readers: the legend
 * and the distances below the photo name what is drawn.
 */
import type { Annotation, NormalizedPoint } from '@nordbrise/home-core';
import { Circle, G, Line, Polyline, Svg, Text } from 'react-native-svg';

import {
  labelPlacement,
  photoViewBox,
  polylinePoints,
  sizeInViewBox,
  toPhotoPixels,
  type Box,
  type PhotoPixelSize,
} from './marking-geometry';
import { UTILITY_COLORS, type UtilityType } from './utility-colors';

/** The test ID of the drawing layer. */
export const MARKING_LAYER_TEST_ID = 'photo-editor-markings';

/** The width of a line on screen, in points. */
export const LINE_WIDTH_PT = 3;

/** The radius of a point on screen, in points. */
export const POINT_RADIUS_PT = 7;

/** The radius of a point of the stroke being drawn, on screen, in points (#220). */
export const DRAFT_CORNER_RADIUS_PT = 4;

/** The test ID of the stroke being drawn. */
export const DRAFT_TEST_ID = 'photo-editor-draft';

/** The dark outline around every line and point, in points on each side. */
export const OUTLINE_PT = 1.5;

/** The outline's colour: dark, half transparent, so a light line shows on a light wall. */
const OUTLINE_COLOR = 'rgba(0, 0, 0, 0.6)';

/** The outline of the selected marking (#222), in points on each side; wider than `OUTLINE_PT`. */
export const SELECTED_OUTLINE_PT = 4;

/** The selected marking's outline colour: white, so the choice shows by more than its colour. */
export const SELECTED_OUTLINE_COLOR = '#ffffff';

/** The font size of a marking's distances on screen, in points (#224). */
export const LABEL_FONT_PT = 14;

/** The space between a marking's highest point and its distances, on screen, in points. */
export const LABEL_GAP_PT = POINT_RADIUS_PT + 4;

/** The colour of a marking's distances; the dark outline keeps it readable on a light wall. */
export const LABEL_COLOR = '#ffffff';

/** The test ID of the distances written next to the marking `id`. */
export function labelTestId(id: string): string {
  return `photo-editor-label-${id}`;
}

/** Props of `MarkingLayer`. */
export interface MarkingLayerProps {
  /** The valid markings of the photo, in drawing order (a later one lies above). */
  readonly markings: readonly Annotation[];
  readonly photo: PhotoPixelSize;
  /** The box the whole photo is shown in at zoom 1 (`fittedPhotoBox`). */
  readonly box: Box;
  /** The zoom the sizes are converted for. */
  readonly zoom: number;
  /** The stroke being drawn and not yet saved (#220), above every marking; null for none. */
  readonly draft?: DraftStroke | null;
  /** The selected marking (#222), drawn with a wide white outline; null for none. */
  readonly selectedId?: string | null;
  /** The text written next to each marking, by its ID: its distances (#224). */
  readonly labels?: ReadonlyMap<string, string>;
  /**
   * The points of the reference measure (#223), one or two, drawn above everything as a white
   * dashed line with a dot on each end, so it never looks like a utility; null for none.
   */
  readonly reference?: readonly NormalizedPoint[] | null;
  /**
   * The control points of an alignment (#254), drawn above everything as numbered rings that leave
   * the spot below them visible, in the order set; null for none.
   */
  readonly controlPoints?: readonly NormalizedPoint[] | null;
}

/** The radius of a control point's ring on screen, in points (#254). */
const CONTROL_RING_PT = 12;

/** The radius of the dot in the middle of a control point, on screen, in points. */
const CONTROL_DOT_PT = 2;

/** The test ID of the control point at `index`. */
export function controlPointTestId(index: number): string {
  return `photo-editor-control-point-${String(index)}`;
}

/** The test ID of the reference measure. */
export const REFERENCE_TEST_ID = 'photo-editor-reference';

/** The reference measure's colour: white, dashed, unlike every utility colour. */
const REFERENCE_COLOR = '#ffffff';

/** The length of a dash and of a gap of the reference measure, on screen, in points. */
export const REFERENCE_DASH_PT = 8;

/** A stroke being drawn: its utility and the points set so far, in drawing order. */
export interface DraftStroke {
  readonly utility: UtilityType;
  readonly points: readonly NormalizedPoint[];
}

/** The markings over the photo's box, and the stroke being drawn above them. */
export function MarkingLayer({
  markings,
  photo,
  box,
  zoom,
  draft = null,
  selectedId = null,
  labels = NO_LABELS,
  reference = null,
  controlPoints = null,
}: MarkingLayerProps) {
  const toViewBox = (sizePt: number): number => sizeInViewBox(sizePt, photo, box.width, zoom);
  const sizes: MarkingSizes = {
    line: toViewBox(LINE_WIDTH_PT),
    outline: toViewBox(LINE_WIDTH_PT + 2 * OUTLINE_PT),
    outlineColor: OUTLINE_COLOR,
    radius: toViewBox(POINT_RADIUS_PT),
    pointOutline: toViewBox(OUTLINE_PT),
    corner: toViewBox(DRAFT_CORNER_RADIUS_PT),
  };
  const selectedSizes: MarkingSizes = {
    ...sizes,
    outline: toViewBox(LINE_WIDTH_PT + 2 * SELECTED_OUTLINE_PT),
    outlineColor: SELECTED_OUTLINE_COLOR,
    pointOutline: toViewBox(SELECTED_OUTLINE_PT),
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
          <Marking
            marking={marking}
            photo={photo}
            sizes={marking.id === selectedId ? selectedSizes : sizes}
          />
        </G>
      ))}
      {markings.map((marking) => {
        const text = labels.get(marking.id);
        if (text === undefined) return null;
        return (
          <Label
            key={marking.id}
            id={marking.id}
            text={text}
            points={marking.points}
            photo={photo}
            toViewBox={toViewBox}
          />
        );
      })}
      {draft === null || draft.points.length === 0 ? null : (
        <G testID={DRAFT_TEST_ID}>
          <Draft draft={draft} photo={photo} sizes={sizes} />
        </G>
      )}
      {reference === null || reference.length === 0 ? null : (
        <G testID={REFERENCE_TEST_ID}>
          <Reference
            points={reference}
            photo={photo}
            sizes={sizes}
            dash={toViewBox(REFERENCE_DASH_PT)}
          />
        </G>
      )}
      {controlPoints?.map((point, index) => (
        // At most two points, in a fixed order: the position names each one.
        <G key={index} testID={controlPointTestId(index)}>
          <ControlPoint
            point={point}
            number={index + 1}
            photo={photo}
            sizes={sizes}
            toViewBox={toViewBox}
          />
        </G>
      ))}
    </Svg>
  );
}

/** No text next to any marking. Module level, so the default stays the same object. */
const NO_LABELS: ReadonlyMap<string, string> = new Map();

/** The text next to one marking, above every marking so no line covers it. */
function Label({ id, ...text }: { readonly id: string } & PlacedTextProps) {
  return (
    <G testID={labelTestId(id)}>
      <PlacedText {...text} />
    </G>
  );
}

/**
 * One control point (#254): a white ring over a dark one, a dot on the exact spot, and its number,
 * which tells the user which points of the two photos belong together.
 */
function ControlPoint({
  point,
  number,
  photo,
  sizes,
  toViewBox,
}: {
  readonly point: NormalizedPoint;
  readonly number: number;
  readonly photo: PhotoPixelSize;
  readonly sizes: MarkingSizes;
  readonly toViewBox: (sizePt: number) => number;
}) {
  const { x, y } = toPhotoPixels(point, photo);
  const ring = { cx: x, cy: y, r: toViewBox(CONTROL_RING_PT), fill: 'none' } as const;
  return (
    <>
      <Circle {...ring} stroke={OUTLINE_COLOR} strokeWidth={sizes.outline} />
      <Circle {...ring} stroke={LABEL_COLOR} strokeWidth={sizes.line} />
      <Circle
        cx={x}
        cy={y}
        r={toViewBox(CONTROL_DOT_PT)}
        fill={LABEL_COLOR}
        stroke={OUTLINE_COLOR}
        strokeWidth={sizes.pointOutline}
      />
      <PlacedText
        text={String(number)}
        points={[point]}
        photo={photo}
        toViewBox={toViewBox}
        gapPt={CONTROL_RING_PT + 4}
      />
    </>
  );
}

/** Props of `PlacedText`. */
interface PlacedTextProps {
  readonly text: string;
  /** The points the text belongs to; it is written next to the highest one. */
  readonly points: readonly NormalizedPoint[];
  readonly photo: PhotoPixelSize;
  readonly toViewBox: (sizePt: number) => number;
  /** The space between that point and the text, on screen, in points. */
  readonly gapPt?: number;
}

/** A text next to `points` (`labelPlacement`): a dark outline below, the white text above. */
function PlacedText({ text, points, photo, toViewBox, gapPt = LABEL_GAP_PT }: PlacedTextProps) {
  const fontSize = toViewBox(LABEL_FONT_PT);
  const place = labelPlacement(points, photo, toViewBox(gapPt), fontSize);
  if (place === null) return null;
  const shared = {
    x: place.x,
    y: place.y,
    fontSize,
    fontWeight: 'bold',
    textAnchor: place.anchor,
  } as const;
  return (
    <>
      <Text
        {...shared}
        fill={OUTLINE_COLOR}
        stroke={OUTLINE_COLOR}
        strokeWidth={toViewBox(2 * OUTLINE_PT)}
        strokeLinejoin="round"
      >
        {text}
      </Text>
      <Text {...shared} fill={LABEL_COLOR}>
        {text}
      </Text>
    </>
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
  /** The colour of the outline: dark, or white for the selected marking. */
  readonly outlineColor: string;
  readonly radius: number;
  readonly pointOutline: number;
  /** The radius of a point of the stroke being drawn. */
  readonly corner: number;
}

/**
 * The stroke being drawn: its path so far, drawn like a polyline, and a small dot on each point
 * set, so the first tap already shows where the stroke starts.
 */
function Draft({
  draft,
  photo,
  sizes,
}: {
  readonly draft: DraftStroke;
  readonly photo: PhotoPixelSize;
  readonly sizes: MarkingSizes;
}) {
  const color = UTILITY_COLORS[draft.utility];
  const path = polylinePoints(draft.points, photo);
  return (
    <>
      {draft.points.length < 2 ? null : (
        <>
          <Polyline
            points={path}
            fill="none"
            stroke={sizes.outlineColor}
            strokeWidth={sizes.outline}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <Polyline
            points={path}
            fill="none"
            stroke={color}
            strokeWidth={sizes.line}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </>
      )}
      {draft.points.map((point, index) => {
        const centre = toPhotoPixels(point, photo);
        return (
          <Circle
            // The points of a stroke only grow at its end, so the position names each one.
            key={index}
            cx={centre.x}
            cy={centre.y}
            r={sizes.corner}
            fill={color}
            stroke={sizes.outlineColor}
            strokeWidth={sizes.pointOutline}
          />
        );
      })}
    </>
  );
}

/** The reference measure: a white dashed line over a dark outline, a dot on each point. */
function Reference({
  points,
  photo,
  sizes,
  dash,
}: {
  readonly points: readonly NormalizedPoint[];
  readonly photo: PhotoPixelSize;
  readonly sizes: MarkingSizes;
  readonly dash: number;
}) {
  const [start, end] = points.map((point) => toPhotoPixels(point, photo));
  return (
    <>
      {start === undefined || end === undefined ? null : (
        <>
          <Line
            x1={start.x}
            y1={start.y}
            x2={end.x}
            y2={end.y}
            stroke={OUTLINE_COLOR}
            strokeWidth={sizes.outline}
            strokeLinecap="round"
          />
          <Line
            x1={start.x}
            y1={start.y}
            x2={end.x}
            y2={end.y}
            stroke={REFERENCE_COLOR}
            strokeWidth={sizes.line}
            strokeDasharray={[dash, dash]}
          />
        </>
      )}
      {[start, end].map((centre, index) =>
        centre === undefined ? null : (
          <Circle
            // At most two points, in a fixed order: the position names each one.
            key={index}
            cx={centre.x}
            cy={centre.y}
            r={sizes.corner}
            fill={REFERENCE_COLOR}
            stroke={OUTLINE_COLOR}
            strokeWidth={sizes.pointOutline}
          />
        ),
      )}
    </>
  );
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
          stroke={sizes.outlineColor}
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
            stroke={sizes.outlineColor}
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
            stroke={sizes.outlineColor}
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
