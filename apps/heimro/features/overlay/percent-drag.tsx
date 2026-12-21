/**
 * A value from 0 to 100 percent set by the finger's horizontal place in a view (#253): the base of
 * the opacity slider and of the divider in the swipe comparison. React Native has no slider, and
 * this needs no new dependency: a pan and a tap of `react-native-gesture-handler`, as in the photo
 * editor. The pan takes only sideways moves, so a vertical move that starts here scrolls the
 * screen. A screen reader gets one adjustable control that steps by `STEP`.
 */
import { useRef, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import {
  View,
  type AccessibilityActionEvent,
  type LayoutChangeEvent,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import {
  GestureDetector,
  usePanGesture,
  useSimultaneousGestures,
  useTapGesture,
} from 'react-native-gesture-handler';

import { format } from '../../i18n/format';
import { percentAt } from './overlay-placement';

/** How far one step of a screen reader goes, in percent. */
const STEP = 10;

/** A sideways move this long (in points) drags; a vertical one this long scrolls instead. */
const DRAG_START_PT = 5;
const SCROLL_START_PT = 12;

/** Props of `PercentDrag`. */
export interface PercentDragProps {
  /** The test ID of the view; its gestures are `<testID>-pan` and `<testID>-tap`. */
  readonly testID: string;
  /** The whole percentage shown now. */
  readonly percent: number;
  readonly onChange: (percent: number) => void;
  /** What the value is, translated, for a screen reader. */
  readonly accessibilityLabel: string;
  /** How far inside the view's left and right edge 0 and 100 percent lie. */
  readonly inset?: number;
  readonly style?: StyleProp<ViewStyle>;
  readonly children: ReactNode;
}

/** A view whose value follows the finger sideways. */
export function PercentDrag({
  testID,
  percent,
  onChange,
  accessibilityLabel,
  inset = 0,
  style,
  children,
}: PercentDragProps) {
  const { t } = useTranslation();
  const width = useRef(0);

  const moveTo = (event: { readonly x: number }): void => {
    const next = percentAt(event.x, width.current, inset);
    if (next !== null) onChange(next);
  };

  const pan = usePanGesture({
    testID: `${testID}-pan`,
    runOnJS: true,
    disableReanimated: true,
    maxPointers: 1,
    activeOffsetX: [-DRAG_START_PT, DRAG_START_PT],
    failOffsetY: [-SCROLL_START_PT, SCROLL_START_PT],
    onActivate: moveTo,
    onUpdate: moveTo,
  });
  const tap = useTapGesture({
    testID: `${testID}-tap`,
    runOnJS: true,
    disableReanimated: true,
    onActivate: moveTo,
  });
  const gestures = useSimultaneousGestures(pan, tap);

  const step = (event: AccessibilityActionEvent): void => {
    const by = event.nativeEvent.actionName === 'increment' ? STEP : -STEP;
    onChange(Math.min(100, Math.max(0, percent + by)));
  };

  return (
    <GestureDetector gesture={gestures}>
      <View
        testID={testID}
        style={style}
        onLayout={(event: LayoutChangeEvent) => {
          width.current = event.nativeEvent.layout.width;
        }}
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel={accessibilityLabel}
        accessibilityValue={{
          min: 0,
          max: 100,
          now: percent,
          text: t('overlay.percent', { percent: format.number(percent) }),
        }}
        accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
        onAccessibilityAction={step}
      >
        {children}
      </View>
    </GestureDetector>
  );
}
