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
 */
import type { Annotation, NormalizedPoint } from '@nordbrise/home-core';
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
  toPhotoPoint,
  type PhotoPixelSize,
  type Size,
  type ViewTransform,
} from './marking-geometry';
import { MarkingLayer, type DraftStroke } from './marking-layer';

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
    onActivate: startGesture,
    onUpdate: (event) => {
      const start = atStart.current;
      show(clamped(start.scale, start.x + event.translationX, start.y + event.translationY));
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
    enabled: onTapPoint !== undefined,
    onActivate: (event) => {
      const point = toPhotoPoint(event, photo, frameRef.current, shown.current);
      if (point !== null) onTapPoint?.(point);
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
                markings={markings}
                photo={photo}
                box={box}
                zoom={layerZoom}
                draft={draft}
              />
            </>
          )}
        </Animated.View>
      </View>
    </GestureDetector>
  );
}

const styles = StyleSheet.create({
  frame: { flex: 1, overflow: 'hidden' },
  image: { position: 'absolute' },
});
