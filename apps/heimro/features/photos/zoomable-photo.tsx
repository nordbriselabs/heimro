/**
 * One photo of the full view (#140) with its gestures: pinch and double tap zoom, a one-finger
 * move pans a zoomed photo, and on an unzoomed photo a swipe pages to the previous or next one.
 *
 * Built on what the app already has: React Native's `Animated` for the transform and the gesture
 * hooks of `react-native-gesture-handler`. The callbacks run on the JS thread (`runOnJS`) and set
 * the animated values directly, so a move renders no React tree. The arithmetic lives in
 * `photo-zoom.ts`. The file is only read; a file that fails to load is reported with `onError`.
 */
import { useMemo, useRef } from 'react';
import { Animated, StyleSheet, View, type LayoutChangeEvent } from 'react-native';
import {
  GestureDetector,
  usePanGesture,
  usePinchGesture,
  useSimultaneousGestures,
  useTapGesture,
} from 'react-native-gesture-handler';

import {
  clampOffset,
  clampScale,
  MIN_SCALE,
  swipeDirection,
  toggledScale,
  type SwipeDirection,
} from './photo-zoom';

/** The test IDs of the gestures, for `getByGestureTestId` in the tests. */
export const PHOTO_GESTURE_IDS = {
  pinch: 'photo-pinch',
  pan: 'photo-pan',
  doubleTap: 'photo-double-tap',
} as const;

/** The test ID of the image itself. */
export const PHOTO_IMAGE_TEST_ID = 'photo-image';

/** Zoom and offset of the photo. */
interface Transform {
  readonly scale: number;
  readonly x: number;
  readonly y: number;
}

const UNZOOMED: Transform = { scale: MIN_SCALE, x: 0, y: 0 };

export interface ZoomablePhotoProps {
  readonly uri: string;
  readonly accessibilityLabel: string;
  readonly accessibilityHint: string;
  /**
   * A swipe on the unzoomed photo asked for another photo. Left out for a photo without neighbours,
   * which then stays in place under a swipe.
   */
  readonly onSwipe?: (direction: SwipeDirection) => void;
  /** The file could not be loaded (missing, unreadable, no image). */
  readonly onError: () => void;
}

/**
 * The photo, fitted into the view, with its gestures. Give it a `key` per photo, so another photo
 * starts unzoomed.
 */
export function ZoomablePhoto({
  uri,
  accessibilityLabel,
  accessibilityHint,
  onSwipe,
  onError,
}: ZoomablePhotoProps) {
  const scale = useRef(new Animated.Value(MIN_SCALE)).current;
  const translateX = useRef(new Animated.Value(0)).current;
  const translateY = useRef(new Animated.Value(0)).current;
  // What is shown and what was shown when the current gesture started.
  const shown = useRef<Transform>(UNZOOMED);
  const atStart = useRef<Transform>(UNZOOMED);
  const size = useRef({ width: 0, height: 0 });

  const show = (next: Transform): void => {
    shown.current = next;
    scale.setValue(next.scale);
    translateX.setValue(next.x);
    translateY.setValue(next.y);
  };

  /** The offset `x`/`y` limited for `nextScale`, so no edge comes off the screen. */
  const clamped = (nextScale: number, x: number, y: number): Transform => ({
    scale: nextScale,
    x: clampOffset(x, nextScale, size.current.width),
    y: clampOffset(y, nextScale, size.current.height),
  });

  const startGesture = (): void => {
    atStart.current = shown.current;
  };

  const pinch = usePinchGesture({
    testID: PHOTO_GESTURE_IDS.pinch,
    runOnJS: true,
    disableReanimated: true,
    onActivate: startGesture,
    onUpdate: (event) => {
      const start = atStart.current;
      show(clamped(clampScale(start.scale * event.scale), start.x, start.y));
    },
  });

  const pan = usePanGesture({
    testID: PHOTO_GESTURE_IDS.pan,
    runOnJS: true,
    disableReanimated: true,
    // Two fingers pinch; a pan with them would fight the pinch over the offset.
    maxPointers: 1,
    onActivate: startGesture,
    onUpdate: (event) => {
      const start = atStart.current;
      if (start.scale > MIN_SCALE) {
        show(clamped(start.scale, start.x + event.translationX, start.y + event.translationY));
      } else if (onSwipe !== undefined) {
        // Unzoomed, the photo follows the finger sideways as a hint that it pages.
        show({ scale: MIN_SCALE, x: event.translationX, y: 0 });
      }
    },
    onDeactivate: (event) => {
      if (onSwipe === undefined || atStart.current.scale > MIN_SCALE) return;
      show(UNZOOMED);
      const direction = swipeDirection({
        translationX: event.translationX,
        velocityX: event.velocityX,
        width: size.current.width,
        scale: atStart.current.scale,
      });
      if (direction !== null) onSwipe(direction);
    },
  });

  const doubleTap = useTapGesture({
    testID: PHOTO_GESTURE_IDS.doubleTap,
    runOnJS: true,
    disableReanimated: true,
    numberOfTaps: 2,
    onActivate: () => {
      show({ scale: toggledScale(shown.current.scale), x: 0, y: 0 });
    },
  });

  const gestures = useSimultaneousGestures(pinch, pan, doubleTap);

  const onLayout = (event: LayoutChangeEvent): void => {
    const { width, height } = event.nativeEvent.layout;
    size.current = { width, height };
    // A rotation changes the limits: keep the photo inside the new ones.
    show(clamped(shown.current.scale, shown.current.x, shown.current.y));
  };

  const transform = useMemo(
    () => [{ translateX }, { translateY }, { scale }],
    [translateX, translateY, scale],
  );

  return (
    <GestureDetector gesture={gestures}>
      <View style={styles.frame} onLayout={onLayout}>
        <Animated.Image
          testID={PHOTO_IMAGE_TEST_ID}
          source={{ uri }}
          resizeMode="contain"
          onError={onError}
          accessible
          accessibilityRole="image"
          accessibilityLabel={accessibilityLabel}
          accessibilityHint={accessibilityHint}
          style={[styles.image, { transform }]}
        />
      </View>
    </GestureDetector>
  );
}

const styles = StyleSheet.create({
  frame: { flex: 1, overflow: 'hidden' },
  image: { flex: 1, width: '100%' },
});
