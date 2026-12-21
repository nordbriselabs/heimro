/**
 * The photo of the photo editor (#219) with its markings, zoom and pan. Photo and drawing layer
 * sit in one view whose transform the gestures set (ADR-0042 decision 2), so the markings stay on
 * their photo pixel at every zoom from 1× to `EDITOR_MAX_SCALE` and every offset.
 *
 * Built like the full view's `ZoomablePhoto`: React Native's `Animated` for the transform and the
 * gesture hooks of `react-native-gesture-handler`; the callbacks set the animated values directly,
 * so a move renders no React tree. When a pinch or double tap ends, the zoom is handed to the
 * drawing layer once, which then draws its lines and points at their size on screen again. The
 * photo file is only read; a file that fails to load is reported with `onError`.
 *
 * A single tap reports the stored point under the finger (`toPhotoPoint`, #220), for drawing; it
 * waits until the double tap has failed, so a double tap only zooms. The stroke being drawn is
 * shown above the markings.
 *
 * Selecting (#222): without `onTapPoint`, a single tap reports the marking nearest to the finger
 * within `HIT_RADIUS_PT` screen points (`nearestMarking`), or null. A one-finger drag that starts
 * on the selected marking moves it instead of the photo; it is shown at its new place while the
 * finger moves and reported once with `onMove` when the finger lifts. A cancelled drag reports
 * nothing and shows the marking where it was.
 *
 * Aligning two photos (#254) shows its control points here (`controlPoints`); a drag that starts on
 * one moves it the same way and reports it with `onMoveControlPoint`.
 */
import type { Annotation, EntityId, NormalizedPoint } from '@nordbrise/home-core';
import { useMemo, useRef, useState } from 'react';
import { Animated, Image, StyleSheet, View, type LayoutChangeEvent } from 'react-native';
import {
  GestureDetector,
  useExclusiveGestures,
  usePanGesture,
  usePinchGesture,
  useSimultaneousGestures,
  useTapGesture,
} from 'react-native-gesture-handler';

import { clampOffset, clampScale, MIN_SCALE, toggledScale } from '../photos/photo-zoom';
import {
  EDITOR_MAX_SCALE,
  fittedPhotoBox,
  HIT_RADIUS_PT,
  movedPoints,
  nearestMarking,
  screenDistance,
  toPhotoDelta,
  toPhotoPoint,
  type PhotoPixelSize,
  type Size,
  type ViewTransform,
} from './marking-geometry';
import { MarkingLayer, type DraftStroke } from './marking-layer';
import { withMovedPoints, type MoveRequest } from './save-move';

/** The test IDs of the gestures, for `getByGestureTestId` in the tests. */
export const EDITOR_GESTURE_IDS = {
  pinch: 'photo-editor-pinch',
  pan: 'photo-editor-pan',
  doubleTap: 'photo-editor-double-tap',
  tap: 'photo-editor-tap',
} as const;

/** The test ID of the photo itself. */
export const EDITOR_IMAGE_TEST_ID = 'photo-editor-image';

/** The test ID of the view that photo and markings share. */
export const EDITOR_CONTENT_TEST_ID = 'photo-editor-content';

const UNZOOMED: ViewTransform = { scale: MIN_SCALE, x: 0, y: 0 };

/** Props of `PhotoEditorCanvas`. */
export interface PhotoEditorCanvasProps {
  readonly uri: string;
  readonly photo: PhotoPixelSize;
  /** The valid markings of the photo, in drawing order. */
  readonly markings: readonly Annotation[];
  readonly accessibilityLabel: string;
  readonly accessibilityHint: string;
  /** The file could not be loaded (missing, unreadable, no image). */
  readonly onError: () => void;
  /** The stroke being drawn (#220), above the markings; null for none. */
  readonly draft?: DraftStroke | null;
  /**
   * A single tap on the photo, with the stored point under the finger (#220). Left out, single
   * taps do nothing. A tap beside the photo is not reported, and a double tap still zooms.
   */
  readonly onTapPoint?: (point: NormalizedPoint) => void;
  /** The selected marking (#222), outlined; null for none. */
  readonly selectedId?: EntityId | null;
  /**
   * A single tap while `onTapPoint` is left out (#222): the marking nearest to the finger within
   * the hit zone, or null for a tap beside every marking. Left out, such taps do nothing.
   */
  readonly onSelect?: (id: EntityId | null) => void;
  /**
   * The selected marking was dragged to new points and the finger lifted (#222). Left out, a drag
   * on it pans the photo as everywhere else.
   */
  readonly onMove?: (request: MoveRequest) => void;
  /** The text written next to each marking, by its ID: its distances (#224). */
  readonly labels?: ReadonlyMap<EntityId, string>;
  /** The points of the reference measure to show (#223), above the markings; null for none. */
  readonly reference?: readonly NormalizedPoint[] | null;
  /** The control points of an alignment (#254), above the markings; null for none. */
  readonly controlPoints?: readonly NormalizedPoint[] | null;
  /**
   * The control point `index` was dragged to `point` and the finger lifted (#254). Left out, a
   * drag on it pans the photo as everywhere else.
   */
  readonly onMoveControlPoint?: (index: number, point: NormalizedPoint) => void;
}

/** What a drag moves: the selected marking, or a control point by its position (#254). */
type DragTarget =
  | { readonly kind: 'marking'; readonly markingId: EntityId }
  | { readonly kind: 'control-point'; readonly index: number };

/** What is being dragged: its points when the drag started and where it is now. */
interface Drag {
  readonly target: DragTarget;
  readonly from: readonly NormalizedPoint[];
  points: readonly NormalizedPoint[];
}

/** The photo with its markings, fitted into the view. Give it a `key` per load attempt. */
export function PhotoEditorCanvas({
  uri,
  photo,
  markings,
  accessibilityLabel,
  accessibilityHint,
  onError,
  draft = null,
  onTapPoint,
  selectedId = null,
  onSelect,
  onMove,
  labels,
  reference = null,
  controlPoints = null,
  onMoveControlPoint,
}: PhotoEditorCanvasProps) {
  const scale = useRef(new Animated.Value(MIN_SCALE)).current;
  const translateX = useRef(new Animated.Value(0)).current;
  const translateY = useRef(new Animated.Value(0)).current;
  // What is shown and what was shown when the current gesture started.
  const shown = useRef<ViewTransform>(UNZOOMED);
  const atStart = useRef<ViewTransform>(UNZOOMED);
  const [frame, setFrame] = useState<Size>({ width: 0, height: 0 });
  const frameRef = useRef<Size>(frame);
  // The zoom the drawing layer sizes its lines for; set when a gesture ends, not per frame.
  const [layerZoom, setLayerZoom] = useState(MIN_SCALE);
  // What is being dragged (#222, #254), and its points as shown while the finger moves.
  const drag = useRef<Drag | null>(null);
  const [dragged, setDragged] = useState<Pick<Drag, 'target' | 'points'> | null>(null);

  /** Starts a drag of the control point nearest to `start`; false if none is under the finger. */
  const startControlPointDrag = (start: { x: number; y: number }): boolean => {
    if (onMoveControlPoint === undefined || controlPoints === null) return false;
    const targets = controlPoints.map((point, index) => ({ id: String(index), points: [point] }));
    const id = nearestMarking(start, targets, photo, frameRef.current, shown.current);
    const index = targets.findIndex((target) => target.id === id);
    const point = controlPoints[index];
    if (point === undefined) return false;
    drag.current = { target: { kind: 'control-point', index }, from: [point], points: [point] };
    return true;
  };

  /**
   * Starts a drag of a control point or of the selected marking if `start` (where the finger went
   * down) is on it.
   */
  const startDrag = (start: { x: number; y: number }): void => {
    drag.current = null;
    if (startControlPointDrag(start)) return;
    if (onMove === undefined || selectedId === null) return;
    const marking = markings.find((candidate) => candidate.id === selectedId);
    if (marking === undefined) return;
    const distance = screenDistance(start, marking.points, photo, frameRef.current, shown.current);
    if (distance > HIT_RADIUS_PT) return;
    drag.current = {
      target: { kind: 'marking', markingId: marking.id },
      from: marking.points,
      points: marking.points,
    };
  };

  /** Ends the drag: reports the new points unless it was cancelled or moved nothing. */
  const endDrag = (canceled: boolean): void => {
    const ended = drag.current;
    drag.current = null;
    setDragged(null);
    if (ended === null || canceled || samePoints(ended.points, ended.from)) return;
    const { target, points } = ended;
    if (target.kind === 'marking') {
      onMove?.({ markingId: target.markingId, points });
      return;
    }
    const [point] = points;
    if (point !== undefined) onMoveControlPoint?.(target.index, point);
  };

  const show = (next: ViewTransform): void => {
    shown.current = next;
    scale.setValue(next.scale);
    translateX.setValue(next.x);
    translateY.setValue(next.y);
  };

  /** The offset `x`/`y` limited for `nextScale`, so no edge comes off the screen. */
  const clamped = (nextScale: number, x: number, y: number): ViewTransform => ({
    scale: nextScale,
    x: clampOffset(x, nextScale, frameRef.current.width),
    y: clampOffset(y, nextScale, frameRef.current.height),
  });

  const startGesture = (): void => {
    atStart.current = shown.current;
  };

  const settleZoom = (): void => {
    setLayerZoom(shown.current.scale);
  };

  const pinch = usePinchGesture({
    testID: EDITOR_GESTURE_IDS.pinch,
    runOnJS: true,
    disableReanimated: true,
    onActivate: startGesture,
    onUpdate: (event) => {
      const start = atStart.current;
      show(clamped(clampScale(start.scale * event.scale, EDITOR_MAX_SCALE), start.x, start.y));
    },
    onDeactivate: settleZoom,
  });

  const pan = usePanGesture({
    testID: EDITOR_GESTURE_IDS.pan,
    runOnJS: true,
    disableReanimated: true,
    // Two fingers pinch; a pan with them would fight the pinch over the offset.
    maxPointers: 1,
    onActivate: (event) => {
      startGesture();
      startDrag({ x: event.x - event.translationX, y: event.y - event.translationY });
    },
    onUpdate: (event) => {
      const moving = drag.current;
      if (moving !== null) {
        const delta = toPhotoDelta(
          { x: event.translationX, y: event.translationY },
          photo,
          frameRef.current,
          shown.current,
        );
        if (delta === null) return;
        moving.points = movedPoints(moving.from, delta);
        setDragged({ target: moving.target, points: moving.points });
        return;
      }
      const start = atStart.current;
      show(clamped(start.scale, start.x + event.translationX, start.y + event.translationY));
    },
    onDeactivate: (event) => {
      endDrag(event.canceled);
    },
  });

  const doubleTap = useTapGesture({
    testID: EDITOR_GESTURE_IDS.doubleTap,
    runOnJS: true,
    disableReanimated: true,
    numberOfTaps: 2,
    onActivate: () => {
      show({ scale: toggledScale(shown.current.scale), x: 0, y: 0 });
      settleZoom();
    },
  });

  // A single tap sets a point; it waits until the double tap has failed, so zooming by double tap
  // never sets one.
  const tap = useTapGesture({
    testID: EDITOR_GESTURE_IDS.tap,
    runOnJS: true,
    disableReanimated: true,
    enabled: onTapPoint !== undefined || onSelect !== undefined,
    onActivate: (event) => {
      if (onTapPoint === undefined) {
        onSelect?.(nearestMarking(event, markings, photo, frameRef.current, shown.current));
        return;
      }
      const point = toPhotoPoint(event, photo, frameRef.current, shown.current);
      if (point !== null) onTapPoint(point);
    },
  });

  const taps = useExclusiveGestures(doubleTap, tap);
  const gestures = useSimultaneousGestures(pinch, pan, taps);

  const onLayout = (event: LayoutChangeEvent): void => {
    const { width, height } = event.nativeEvent.layout;
    frameRef.current = { width, height };
    setFrame(frameRef.current);
    // A rotation changes the limits: keep the photo inside the new ones.
    show(clamped(shown.current.scale, shown.current.x, shown.current.y));
  };

  const transform = useMemo(
    () => [{ translateX }, { translateY }, { scale }],
    [translateX, translateY, scale],
  );
  const box = fittedPhotoBox(frame, photo);
  const draggedMarking: MoveRequest | null =
    dragged?.target.kind === 'marking'
      ? { markingId: dragged.target.markingId, points: dragged.points }
      : null;
  const draggedIndex = dragged?.target.kind === 'control-point' ? dragged.target.index : null;
  const shownControlPoints = controlPoints?.map((point, index) =>
    index === draggedIndex ? (dragged?.points[0] ?? point) : point,
  );

  return (
    <GestureDetector gesture={gestures}>
      <View style={styles.frame} onLayout={onLayout}>
        <Animated.View
          testID={EDITOR_CONTENT_TEST_ID}
          style={[StyleSheet.absoluteFill, { transform }]}
        >
          {box === null ? null : (
            <>
              <Image
                testID={EDITOR_IMAGE_TEST_ID}
                source={{ uri }}
                resizeMode="contain"
                onError={onError}
                accessible
                accessibilityRole="image"
                accessibilityLabel={accessibilityLabel}
                accessibilityHint={accessibilityHint}
                style={[
                  styles.image,
                  { left: box.x, top: box.y, width: box.width, height: box.height },
                ]}
              />
              <MarkingLayer
                markings={withMovedPoints(markings, draggedMarking)}
                photo={photo}
                box={box}
                zoom={layerZoom}
                draft={draft}
                selectedId={selectedId}
                labels={labels}
                reference={reference}
                controlPoints={shownControlPoints}
              />
            </>
          )}
        </Animated.View>
      </View>
    </GestureDetector>
  );
}

/** Whether `a` and `b` hold the same points in the same order: a drag that ended where it began. */
function samePoints(a: readonly NormalizedPoint[], b: readonly NormalizedPoint[]): boolean {
  return (
    a.length === b.length &&
    a.every((point, index) => point.x === b[index]?.x && point.y === b[index]?.y)
  );
}

const styles = StyleSheet.create({
  frame: { flex: 1, overflow: 'hidden' },
  image: { position: 'absolute' },
});
