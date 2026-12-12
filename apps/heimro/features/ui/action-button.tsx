/**
 * The app's own button, used where React Native's default `Button` falls short: that one is about
 * 38 pt high on iOS and 36 dp on Android, and its white on light blue on Android misses the
 * WCAG AA contrast of 4.5:1. This one is at least 48 pt/dp high (Android's minimum touch target,
 * above Apple's 44 pt) and draws white text on a dark blue with a contrast of about 6.7:1.
 */
import { Pressable, StyleSheet, Text } from 'react-native';

/** The minimum touch target: Android's 48 dp, which also covers Apple's 44 pt. */
const MIN_TOUCH_TARGET = 48;

/** Dark blue, about 6.7:1 against the white label (WCAG AA asks for 4.5:1). */
const BUTTON_BACKGROUND = '#0B5CAD';
/** A darker shade while the finger is on the button, so the press is visible. */
const BUTTON_BACKGROUND_PRESSED = '#084682';
const LABEL_COLOR = '#FFFFFF';
/** Grey for a button that cannot be pressed now; the white label keeps about 4.8:1. */
const BUTTON_BACKGROUND_DISABLED = '#6B7280';

/** Props of `ActionButton`. */
export interface ActionButtonProps {
  /** The label, already translated: `t('…')` of a key in `i18n/de.ts`, never literal text. */
  readonly label: string;
  /**
   * What a screen reader says instead of `label`, translated as well: for a label that is the
   * same on several buttons of a screen, such as "+ Raum" per floor. Left out, it reads `label`.
   */
  readonly accessibilityLabel?: string;
  readonly onPress: () => void;
  /**
   * Shown but not pressable, and a screen reader says so – for a button that stays in place so
   * the layout and the reader's focus do not jump, such as "Nach oben" on the first floor.
   */
  readonly disabled?: boolean;
}

/** A button with a translated label, a large enough touch target and AA contrast. */
export function ActionButton({
  label,
  accessibilityLabel,
  onPress,
  disabled = false,
}: ActionButtonProps) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        pressed ? styles.pressed : null,
        disabled ? styles.disabled : null,
      ]}
    >
      <Text style={styles.label}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: {
    minHeight: MIN_TOUCH_TARGET,
    minWidth: MIN_TOUCH_TARGET,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 8,
    backgroundColor: BUTTON_BACKGROUND,
  },
  pressed: { backgroundColor: BUTTON_BACKGROUND_PRESSED },
  disabled: { backgroundColor: BUTTON_BACKGROUND_DISABLED },
  label: { color: LABEL_COLOR, fontSize: 16, fontWeight: '600', textAlign: 'center' },
});
